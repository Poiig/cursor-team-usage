/**
 * 通知推送：目前仅企业微信群机器人 webhook。
 * 配置 NOTIFY_CHANNEL + NOTIFY_BOT_ID；定时推送临期且额度充足、可使用的账号。
 */

import { computeUsagePace, isSessionRejected, needsReauth, TOKEN_EXPIRY_WARN_DAYS } from '../public/shared.js';
import { enrichMembersWithPresence } from './account-presence.js';
import { isExpiringMember, switchBlockReason, usageTotalPercentOf } from './account-switch.js';
import { getNotifyConfig, isWeeklyUsageSnapshot } from './config.js';
import { enrichMembersSessions } from './member-sessions.js';
import { listMembers } from './store.js';
import { writeAppLog } from './app-log.js';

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
  if (!member || switchBlockReason(member)) return false;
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
    (m) => !m?.skipExpiring && needsReauth(m, nowMs),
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
