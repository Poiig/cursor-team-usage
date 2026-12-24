/**
 * 通知推送：目前仅企业微信群机器人 webhook。
 * 配置 NOTIFY_CHANNEL + NOTIFY_BOT_ID；定时推送临期且额度充足、可使用的账号。
 * 使用审批发起 / 批准 / 拒绝时，用同一通道 @ 对应的人（看板用户名即企微英文名）。
 */

import { computeUsagePace, isSessionRejected, needsReauth, TOKEN_EXPIRY_WARN_DAYS } from '../public/shared.js';
import { enrichMembersWithPresence } from './account-presence.js';
import { isExpiringMember, switchBlockReason, usageTotalPercentOf } from './account-switch.js';
import { writeAppLog } from './app-log.js';
import { getNotifyConfig, isWeeklyUsageSnapshot } from './config.js';
import { enrichMembersSessions } from './member-sessions.js';
import { listMembers } from './store.js';
import { approverOf } from './switch-approval.js';
import { listPublicUsers } from './users.js';

/** 没有账单窗口、算不出节奏时的兜底：已用超过此比例不算充足。 */
export const SUFFICIENT_USED_MAX = 80;

/**
 * 推送用的订阅族：周额度窗 = XAI 统一订阅，其余按 Cursor 老订阅。
 * @param {any} member
 */
export function notifySubscriptionLabel(member) {
  return isWeeklyUsageSnapshot(member?.lastSnapshot) ? 'XAI统一订阅' : 'Grok Build订阅';
}

const WECOM_WEBHOOK_BASE = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send';

/** @type {ReturnType<typeof setTimeout> | null} */
let scheduleTimer = null;
/** @type {ReturnType<typeof setInterval> | null} */
let scheduleInterval = null;

/**
 * 距下次本地 HH:MM 的毫秒数（已过则推到明天）。
 * @param {number} hour
 * @param {number} minute
 * @param {number} [nowMs]
 */
export function msUntilNextLocalTime(hour, minute, nowMs = Date.now()) {
  const next = new Date(nowMs);
  next.setHours(hour, minute, 0, 0);
  if (next.getTime() <= nowMs) next.setDate(next.getDate() + 1);
  return Math.max(1000, next.getTime() - nowMs);
}

/**
 * @param {unknown} iso
 * @param {number} [nowMs]
 * @returns {number | null}
 */
export function daysUntilReset(iso, nowMs = Date.now()) {
  if (!iso) return null;
  const t = new Date(String(iso)).getTime();
  if (Number.isNaN(t)) return null;
  const ms = t - nowMs;
  if (ms <= 0) return 0;
  return Math.max(1, Math.ceil(ms / 86400000));
}

/**
 * 推送用重置倒计时：精确到天+小时（如「1 天 5 小时后重置」）。
 * @param {unknown} iso
 * @param {number} [nowMs]
 */
export function formatResetCountdown(iso, nowMs = Date.now()) {
  if (!iso) return '重置日未知';
  const t = new Date(String(iso)).getTime();
  if (Number.isNaN(t)) return '重置日未知';
  const ms = t - nowMs;
  if (ms <= 0) return '今日重置';
  const dayMs = 86400000;
  const hourMs = 3600000;
  const days = Math.floor(ms / dayMs);
  const hours = Math.floor((ms % dayMs) / hourMs);
  if (days > 0 && hours > 0) return `${days} 天 ${hours} 小时后重置`;
  if (days > 0) return `${days} 天后重置`;
  if (hours > 0) return `${hours} 小时后重置`;
  return '不足 1 小时后重置';
}

/**
 * 机器人 id：支持纯 key，或完整 webhook URL。
 * @param {string} botId
 * @returns {string | null}
 */
export function resolveWecomWebhookUrl(botId) {
  const raw = String(botId || '').trim();
  if (!raw) return null;
  if (/^https?:\/\//i.test(raw)) return raw;
  return `${WECOM_WEBHOOK_BASE}?key=${encodeURIComponent(raw)}`;
}

/**
 * 临期 + 可使用 + 看板「充足」。
 * 按工作日节奏判断，不用固定已用 80%：临期号常常已用过八成，但剩余额度仍撑得到重置日。
 * @param {any} member
 * @param {number} [nowMs]
 */
export function isExpiringSwitchableMember(member, nowMs = Date.now()) {
  if (!member || member.archived || switchBlockReason(member)) return false;
  const used = usageTotalPercentOf(member);
  if (used == null || used >= 100) return false;
  const pace = computeUsagePace(member, nowMs);
  if (pace) {
    if (pace.status !== 'ok') return false;
  } else if (used > SUFFICIENT_USED_MAX) {
    return false;
  }
  return isExpiringMember(member, nowMs);
}

/**
 * @param {any[]} members
 * @param {number} [nowMs]
 */
export function listExpiringSwitchableMembers(members, nowMs = Date.now()) {
  return [...(members || [])]
    .filter((m) => isExpiringSwitchableMember(m, nowMs))
    .sort((a, b) => {
      const aReset = Date.parse(a?.lastSnapshot?.window?.resetIso || '') || Infinity;
      const bReset = Date.parse(b?.lastSnapshot?.window?.resetIso || '') || Infinity;
      if (aReset !== bReset) return aReset - bReset;
      return (usageTotalPercentOf(a) || 0) - (usageTotalPercentOf(b) || 0);
    });
}

/** 企微 markdown 只认 info / comment / warning 三色。 */
function wecomFont(color, text) {
  return `<font color="${color}">${text}</font>`;
}

/** 显示名进 markdown，去掉尖括号避免拆掉 font 标签。 */
function wecomPlain(text) {
  return String(text ?? '').replace(/[<>]/g, '');
}

/** 看板用户名即企微英文名。正文必须写 <@userid>，写成 @userid 只是普通文字，提醒不到人。 */
function wecomUserId(username) {
  return String(username || '')
    .trim()
    .replace(/[^a-zA-Z0-9_\u4e00-\u9fff.-]/g, '');
}

/** @param {unknown} username */
function wecomMention(username) {
  const id = wecomUserId(username);
  return id ? `<@${id}>` : '';
}

/** 审批推送用邮箱认账号；显示名经常就是录入人中文名，写成「申请使用 高山」会看不懂。 */
function approvalAccountLabel(member) {
  return wecomPlain(member?.email || member?.lastSnapshot?.email || member?.displayName || '未知');
}

/** @param {unknown} name */
const lowerName = (name) => String(name || '').trim().toLowerCase();

/**
 * 库里的用户名可能大小写与 addedBy 不一致，@ 时用落库的原名。
 * @param {Array<{ username: string }>} users
 * @param {unknown} username
 */
function storedUsername(users, username) {
  const u = users.find((x) => lowerName(x.username) === lowerName(username));
  return u?.username || String(username || '').trim();
}

/** @param {Array<{ username: string, alias?: string }>} users @param {unknown} username */
function userAlias(users, username) {
  const u = users.find((x) => lowerName(x.username) === lowerName(username));
  return wecomPlain(u?.alias || u?.username || username || '');
}

/**
 * 审批企微正文：申请人用别名，@ 必须写成 <@userid> 才会在句子里生效。
 * @param {{
 *   kind: 'request' | 'approved' | 'rejected',
 *   mentions?: string[],
 *   requester?: string,
 *   requesterLabel?: string,
 *   owner?: string,
 *   account?: string,
 *   panelUrl?: string | null,
 * }} input
 */
export function buildSwitchApprovalNotifyText(input) {
  const account = wecomPlain(input.account || '未知');
  const requesterLabel = wecomPlain(input.requesterLabel || input.requester || '');
  const ownerAt = wecomMention(input.owner);
  const added = ownerAt ? `${ownerAt} 添加的 ${account} 账号` : `管理员维护的 ${account} 账号`;
  const panelUrl = String(input.panelUrl || '')
    .trim()
    .replace(/\/+$/, '');
  const mentionLine =
    input.kind === 'request'
      ? ownerAt || (input.mentions || []).map(wecomMention).filter(Boolean).join(' ')
      : wecomMention(input.requester);
  const lines = ['# 账号使用申请', ''];
  if (mentionLine) lines.push(mentionLine, '');
  if (input.kind === 'request') {
    lines.push(`> ${requesterLabel} 申请使用 ${added}`);
    lines.push('> 请到看板批准或拒绝。申请 24 小时内有效。');
  } else if (input.kind === 'approved') {
    lines.push(`> 你申请使用 ${added}已通过`);
    lines.push('> 24 小时内可在看板使用一次。');
  } else {
    lines.push(`> 你申请使用 ${added}未通过`);
  }
  if (panelUrl) lines.push('', `[打开看板](${panelUrl})`);
  return lines.join('\n');
}

/**
 * 发起时 @ 审批人；录入人不可用则 @ 全部可用管理员。批准 / 拒绝只 @ 申请人。
 * @param {'request' | 'approved' | 'rejected'} kind
 * @param {{ member?: any, requester?: string }} input
 * @param {Array<{ username: string, role?: string, disabled?: boolean, pending?: boolean }>} users
 */
export function switchApprovalNotifyMentions(kind, input, users) {
  if (kind !== 'request') return [storedUsername(users, input.requester)].filter(Boolean);
  const approver = approverOf(input.member, users);
  if (approver) return [storedUsername(users, approver)];
  return users.filter((u) => u.role === 'admin' && !u.disabled && !u.pending).map((u) => u.username);
}

/**
 * 审批状态变了就推企微。未配置通道时跳过；失败只记日志，不挡审批本身。
 * @param {{
 *   kind: 'request' | 'approved' | 'rejected',
 *   row: { requester: string },
 *   member: any,
 *   actor?: string,
 * }} input
 */
export async function pushSwitchApprovalNotice(input) {
  const cfg = getNotifyConfig();
  if (!cfg.enabled) return;
  try {
    const users = await listPublicUsers();
    const panelUrl = String(process.env.PUBLIC_BASE_URL || '')
      .trim()
      .replace(/\/+$/, '');
    const mentions = switchApprovalNotifyMentions(
      input.kind,
      { member: input.member, requester: input.row.requester },
      users,
    );
    const approver = approverOf(input.member, users);
    const owner = approver ? storedUsername(users, approver) : '';
    const account = approvalAccountLabel(input.member);
    const text = buildSwitchApprovalNotifyText({
      kind: input.kind,
      mentions,
      requester: storedUsername(users, input.row.requester),
      requesterLabel: userAlias(users, input.row.requester),
      owner,
      account,
      panelUrl,
    });
    const webhookUrl = resolveWecomWebhookUrl(cfg.botId);
    if (!webhookUrl) throw new Error('未配置 NOTIFY_BOT_ID（企微机器人 key）');
    await sendWecomMarkdown({ webhookUrl, text });
    await writeAppLog('使用审批推送', {
      步骤: '完成',
      结果: '成功',
      类型: input.kind,
      申请人: input.row.requester,
      账号: account,
      提醒: mentions.join(',') || undefined,
    });
  } catch (e) {
    console.error('使用审批推送失败:', e?.message || e);
    await writeAppLog('使用审批推送', {
      步骤: '失败',
      类型: input.kind,
      申请人: input.row?.requester,
      错误: e?.message || String(e),
    }).catch(() => {});
  }
}

/**
 * 组装企微 markdown 正文（标题、引用、info/comment/warning 三色）。
 * @param {{ members: any[], panelUrl?: string|null, nowMs?: number }} input
 */
export function buildExpiringNotifyText(input) {
  const nowMs = input.nowMs ?? Date.now();
  const candidates = listExpiringSwitchableMembers(input.members, nowMs);
  const panelUrl = String(input.panelUrl || '').trim().replace(/\/+$/, '');
  const lines = [
    '# Grok Build Team Usage',
    '检查到有账号即将临期且额度充足，推荐使用超速的用户暂时切换使用。',
    '',
  ];
  if (!candidates.length) {
    lines.push('## 可使用账号');
    lines.push(wecomFont('comment', '当前暂无符合条件的可使用账号。'));
  } else {
    lines.push(`## 可使用账号 ${wecomFont('info', String(candidates.length))}`);
    // 不展示账号名，避免群里泄露个人标识
    for (const m of candidates.slice(0, 15)) {
      const used = usageTotalPercentOf(m);
      const left = used == null ? '—' : `${Math.max(0, Math.round((100 - used) * 10) / 10)}%`;
      const resetLabel = formatResetCountdown(m.lastSnapshot?.window?.resetIso, nowMs);
      lines.push(
        `> **${notifySubscriptionLabel(m)}** · 剩余 ${wecomFont('info', left)} · ${wecomFont('comment', resetLabel)}`,
      );
    }
    if (candidates.length > 15) {
      lines.push(wecomFont('comment', `…另有 ${candidates.length - 15} 个账号，详见看板`));
    }
  }
  // 白名单账号约定禁推送，票据提醒同样跳过；这里点名账号，方便对应的人直接去换票据
  const tokenMembers = (input.members || []).filter(
    (m) => !m?.skipExpiring && !m?.archived && needsReauth(m, nowMs),
  );
  const tokenCount = tokenMembers.length;
  if (tokenCount) {
    lines.push('');
    lines.push(`## 需要换票据 ${wecomFont('warning', String(tokenCount))}`);
    lines.push(
      wecomFont('comment', `票据 ${TOKEN_EXPIRY_WARN_DAYS} 天内过期、已过期或被吊销`),
    );
    for (const m of tokenMembers.slice(0, 15)) {
      const name = wecomPlain(m.displayName || m.email || m.lastSnapshot?.email || m.id);
      const expired = isSessionRejected(m) || Date.parse(m.tokenExpiresAt || '') <= nowMs;
      lines.push(`> ${name} · ${wecomFont('warning', expired ? '已过期' : '即将过期')}`);
    }
    if (tokenCount > 15) {
      lines.push(wecomFont('comment', `…另有 ${tokenCount - 15} 个账号，详见看板`));
    }
    lines.push('请在看板账号卡片点「更新票据」重新 OAuth 登录。');
  }
  lines.push('');
  lines.push(panelUrl ? `[打开看板](${panelUrl})` : wecomFont('warning', '看板：未配置 PUBLIC_BASE_URL'));
  lines.push(wecomFont('comment', '切换后按需使用额度和模型。'));
  return { text: lines.join('\n'), count: candidates.length, tokenCount, members: candidates };
}

/**
 * 向企业微信机器人发送 markdown。
 * @param {{ webhookUrl: string, text: string }} input
 */
export async function sendWecomMarkdown(input) {
  const webhookUrl = String(input.webhookUrl || '').trim();
  const text = String(input.text || '');
  if (!webhookUrl) throw new Error('未配置企微机器人地址');
  if (!text) throw new Error('推送内容为空');
  const res = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      msgtype: 'markdown',
      markdown: { content: text },
    }),
  });
  const body = await res.json().catch(() => ({}));
  // 企微成功 errcode=0
  if (!res.ok || (body && body.errcode != null && Number(body.errcode) !== 0)) {
    const msg = body?.errmsg || `HTTP ${res.status}`;
    throw new Error(`企微推送失败：${msg}`);
  }
  return body;
}

/**
 * 按通道发送；目前仅 wecom。
 * @param {{ channel: string, botId: string, text: string }} input
 */
export async function sendNotify(input) {
  const channel = String(input.channel || '')
    .trim()
    .toLowerCase();
  if (channel !== 'wecom' && channel !== 'wechat_work' && channel !== 'qywx') {
    throw new Error(`暂不支持的通知通道：${channel || '（空）'}（目前仅 wecom）`);
  }
  const webhookUrl = resolveWecomWebhookUrl(input.botId);
  if (!webhookUrl) throw new Error('未配置 NOTIFY_BOT_ID（企微机器人 key）');
  return sendWecomMarkdown({ webhookUrl, text: input.text });
}

/**
 * 拉取名册并推送临期可使用摘要。
 * @param {{ force?: boolean }} [opts] force=true 时无候选也推送（测试按钮）
 */
export async function runExpiringNotify(opts = {}) {
  const cfg = getNotifyConfig();
  if (!cfg.enabled) {
    const err = new Error('未启用通知：请配置 NOTIFY_CHANNEL=wecom 与 NOTIFY_BOT_ID');
    err.status = 503;
    throw err;
  }
  const members = await enrichMembersSessions(await enrichMembersWithPresence(await listMembers()));
  const panelUrl = String(process.env.PUBLIC_BASE_URL || '')
    .trim()
    .replace(/\/+$/, '');
  const built = buildExpiringNotifyText({ members, panelUrl });
  if (!opts.force && built.count === 0 && built.tokenCount === 0) {
    await writeAppLog('企微推送', { 步骤: '完成', 结果: '跳过', 原因: '无临期可使用账号且票据正常' });
    return { ok: true, skipped: true, count: 0, tokenCount: 0, text: built.text };
  }
  await writeAppLog('企微推送', {
    步骤: '发送',
    账号数: built.count,
    票据临期: built.tokenCount || undefined,
    强制: Boolean(opts.force) || undefined,
  });
  await sendNotify({ channel: cfg.channel, botId: cfg.botId, text: built.text });
  await writeAppLog('企微推送', {
    步骤: '完成',
    结果: '成功',
    账号数: built.count,
    票据临期: built.tokenCount || undefined,
    强制: Boolean(opts.force) || undefined,
  });
  return { ok: true, skipped: false, count: built.count, tokenCount: built.tokenCount, text: built.text };
}

/** 启动每日定时推送（默认本地 09:30）。 */
export function setupExpiringNotifySchedule() {
  if (scheduleTimer) {
    clearTimeout(scheduleTimer);
    scheduleTimer = null;
  }
  if (scheduleInterval) {
    clearInterval(scheduleInterval);
    scheduleInterval = null;
  }
  const cfg = getNotifyConfig();
  if (!cfg.enabled) {
    console.log('企微推送：未配置（需 NOTIFY_CHANNEL + NOTIFY_BOT_ID）');
    return;
  }
  const delay = msUntilNextLocalTime(cfg.hour, cfg.minute);
  console.log(
    `企微推送：已启用通道=${cfg.channel}，下次 ${String(cfg.hour).padStart(2, '0')}:${String(cfg.minute).padStart(2, '0')}（约 ${Math.round(delay / 60000)} 分钟后）`,
  );
  scheduleTimer = setTimeout(() => {
    runExpiringNotify({ force: false }).catch((e) => {
      console.error('企微定时推送失败:', e?.message || e);
      writeAppLog('企微推送', { 步骤: '失败', 错误: e?.message || String(e) }).catch(() => {});
    });
    scheduleInterval = setInterval(
      () => {
        runExpiringNotify({ force: false }).catch((e) => {
          console.error('企微定时推送失败:', e?.message || e);
          writeAppLog('企微推送', { 步骤: '失败', 错误: e?.message || String(e) }).catch(() => {});
        });
      },
      24 * 3600 * 1000,
    );
  }, delay);
}
