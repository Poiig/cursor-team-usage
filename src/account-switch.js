/**
 * 一键切换 Cursor 账号：网页发起 → 一次性票据 → 扩展领取并写入本机登录态。
 * 票据只活在内存里（含会话 Token），审计轨迹落库 account_switch_logs。
 */

import { randomUUID } from 'node:crypto';
import {
  busySeatTicketReason,
  combineUseBlockReasons,
  computeUsagePace,
  noSeatTicketReason,
} from '../public/shared.js';
import {
  getBlockSpeedingSwitch,
  getExpiringWithinDaysForSnapshot,
} from './config.js';
import { decodeJwtPayload, jwtFromCookie, sessionFromCookie } from './auth.js';
import { getMemberCapacity } from './account-presence.js';
import {
  occupySeat,
  recycleSeatsForHostname,
  releaseSeatReservation,
  releaseSeatReservationByTicketId,
  reserveSeatForSwitch,
} from './member-sessions.js';
import { getPublicUser } from './users.js';
import {
  assigneeBlockReason,
  findUsableApproval,
  markApprovalUsed,
  needsSwitchApproval,
} from './switch-approval.js';
import { memberLogLabel, writeAppLog } from './app-log.js';
import {
  countSwitchLogs,
  findNextSwitchLog,
  getAllMembersInternal,
  getMemberInternal,
  getSwitchLog,
  insertSwitchLog,
  listSwitchLogs,
  updateSwitchLog,
} from './store.js';

/** 剩余额度低于此比例（%）时不推荐切换。 */
export const RECOMMEND_MIN_REMAINING_PERCENT = 5;

/** 票据有效期：2 分钟，够打开 Grok Build 并领取。 */
const TICKET_TTL_MS = 2 * 60 * 1000;
/** 领取后插件确认框最多等 2 分钟，再留余量；超过仍无回报多半是 Cursor 卡住或被关掉。 */
export const CLAIMED_STALE_MS = 5 * 60 * 1000;
/** 票据只在内存，服务重启后未领取的日志会永远停在 pending。 */
export const PENDING_STALE_MS = 10 * 60 * 1000;

/**
 * @typedef {{
 *   id: string,
 *   logId: string,
 *   memberId: string,
 *   operatorUsername: string,
 *   cookieValue: string,
 *   refreshToken?: string | null,
 *   email?: string | null,
 *   displayName?: string | null,
 *   sessionId?: string | null,
 *   reusedOccupied?: boolean,
 *   approvalId?: string | null,
 *   createdAt: number,
 *   expiresAt: number,
 *   claimed: boolean,
 * }} SwitchTicket
 */

/** @type {Map<string, SwitchTicket>} */
const tickets = new Map();

/**
 * 判断一条切换日志是否已卡住太久，返回要写入的失效原因；仍在正常窗口内返回 null。
 * 标 expired 而非 failed：插件若之后补报结果，finishAccountSwitch 仍可覆盖。
 * @param {{ status?: string, createdAt?: string, claimedAt?: string | null }} log
 * @param {number} [nowMs]
 */
export function staleSwitchReason(log, nowMs = Date.now()) {
  if (log?.status === 'claimed') {
    const at = Date.parse(log.claimedAt || log.createdAt || '');
    if (Number.isFinite(at) && nowMs - at > CLAIMED_STALE_MS) {
      return '本机已领取但 5 分钟内未回报结果（疑似 Grok Build 卡住或被关闭）';
    }
  }
  if (log?.status === 'pending') {
    const at = Date.parse(log.createdAt || '');
    if (Number.isFinite(at) && nowMs - at > PENDING_STALE_MS) {
      return '切换票据已失效（未领取，或服务重启后票据丢失）';
    }
  }
  return null;
}

/** 清掉过期票据，并把卡在 pending / claimed 的日志收尾为 expired。 */
export async function sweepExpiredTickets() {
  const now = Date.now();
  for (const [id, t] of tickets) {
    if (t.expiresAt > now) continue;
    tickets.delete(id);
    if (t.sessionId && !t.reusedOccupied) {
      releaseSeatReservation(t.sessionId, t.id).catch(() => {});
    }
    if (t.claimed) continue;
    try {
      const log = await getSwitchLog(t.logId);
      if (log && log.status === 'pending') {
        await updateSwitchLog(t.logId, {
          status: 'expired',
          error: '切换票据已过期（未在本机 Grok Build 领取）',
          finishedAt: new Date().toISOString(),
        });
      }
    } catch {
      /* 忽略过期清理失败 */
    }
  }
  try {
    for (const log of await listSwitchLogs({ limit: 200 })) {
      const reason = staleSwitchReason(log, now);
      if (!reason) continue;
      await updateSwitchLog(log.id, {
        status: 'expired',
        error: reason,
        finishedAt: new Date().toISOString(),
      });
      // 服务重启后内存票据没了，上面循环释放不到席位，只能靠 ticketId 扫尾
      if (log.ticketId) {
        await releaseSeatReservationByTicketId(log.ticketId).catch(() => {});
      }
    }
  } catch {
    /* 忽略收尾失败，不影响发起 / 领取 */
  }
}

/**
 * 从成员 cookie 抽出扩展写入本机 state.vscdb 所需字段。
 * @param {string} cookieValue
 * @param {{ email?: string | null, refreshToken?: string | null }} [extra]
 */
export function buildLocalAuthPayload(cookieValue, extra = {}) {
  const session = sessionFromCookie(cookieValue);
  if (!session) throw new Error('会话 Token 无效，无法切换');
  const jwt = jwtFromCookie(session.cookieValue);
  if (!jwt) throw new Error('会话 Token 中缺少 JWT');
  const payload = decodeJwtPayload(jwt);
  if (!payload?.sub) throw new Error('会话 Token JWT 缺少 sub');
  const email = String(extra.email || '').trim() || null;
  const sub = String(payload.sub);
  const provider = sub.includes('|') ? sub.split('|')[0] : '';
  const storedRefresh = String(extra.refreshToken || '').trim();
  return {
    accessToken: jwt,
    // 短票的 refresh 与 access 不是同一张；没有库存时才退回旧的「JWT 兼 refresh」
    refreshToken: storedRefresh || jwt,
    cachedEmail: email,
    stripeMembershipAuthId: sub,
    cachedSignUpType: provider || null,
    userId: session.userId,
  };
}

/**
 * 按成员表首次上报写入的 hostname 认本机原账号；同机多条时取最早创建。
 * hostname 只在入库时写一次、续报不改，适合作为「本机号」锚点。
 * @param {Array<{ hostname?: string | null, createdAt?: string | null }>} members
 * @param {string} hostname
 */
export function pickHomeMemberByHostname(members, hostname) {
  const host = String(hostname || '')
    .trim()
    .toLowerCase();
  if (!host) return null;
  const matches = (members || []).filter(
    (m) =>
      String(m?.hostname || '')
        .trim()
        .toLowerCase() === host,
  );
  if (!matches.length) return null;
  matches.sort((a, b) =>
    String(a.createdAt || '').localeCompare(String(b.createdAt || '')),
  );
  return matches[0];
}

/**
 * 本机账号查询必须对上该使用人已登记的插件主机；席位若已记别人则拒绝。
 * @param {string} operatorUsername
 * @param {string} hostname
 * @param {{ pluginHostname?: string | null, presenceUsername?: string | null }} [ctx]
 */
export function canOperatorQueryHomeAccount(operatorUsername, hostname, ctx = {}) {
  const operator = String(operatorUsername || '')
    .trim()
    .toLowerCase();
  const host = String(hostname || '')
    .trim()
    .toLowerCase();
  if (!operator || !host) return false;
  const pluginHost = String(ctx.pluginHostname || '')
    .trim()
    .toLowerCase();
  if (!pluginHost || pluginHost !== host) return false;
  const presenceUser = String(ctx.presenceUsername || '')
    .trim()
    .toLowerCase();
  return !presenceUser || presenceUser === operator;
}

/**
 * 无本地 home 备份时：用主机名在号池里找回本机原注册账号的可写入会话。
 * @param {string} hostname
 * @returns {Promise<null | { memberId: string, displayName: string, email: string | null, auth: ReturnType<typeof buildLocalAuthPayload> }>}
 */
export async function resolveHomeAccountForHostname(hostname) {
  const member = pickHomeMemberByHostname(await getAllMembersInternal(), hostname);
  if (!member?.cookieValue) return null;
  const auth = buildLocalAuthPayload(member.cookieValue, {
    email: member.email,
    refreshToken: member.refreshToken,
  });
  return {
    memberId: member.id,
    displayName: member.displayName || member.email || member.id,
    email: member.email || null,
    auth,
  };
}

/**
 * 从成员快照取 Total usage 百分比，写入切换日志做审计快照。
 * @param {{ lastSnapshot?: any, totalPercentUsed?: number | null } | null | undefined} member
 * @returns {number | null}
 */
export function usageTotalPercentOf(member) {
  if (!member) return null;
  const snap = member.lastSnapshot;
  const raw =
    snap?.meters?.totalPercentUsed ??
    snap?.meters?.primaryPercent ??
    member.totalPercentUsed ??
    null;
  if (raw == null || Number.isNaN(Number(raw))) return null;
  return Math.round(Number(raw) * 10) / 10;
}

/**
 * Free 没有可切换的套餐额度。已用 0% 会被误当成「剩余 100%」。
 * @param {any} member
 */
export function isFreePlanMember(member) {
  const plan = String(
    member?.planName ||
      member?.membershipType ||
      member?.lastSnapshot?.plan?.planName ||
      member?.lastSnapshot?.plan?.membershipType ||
      '',
  )
    .trim()
    .toLowerCase();
  return plan === 'free' || /\bfree\b/.test(plan);
}

/** 距额度重置日的天数（含到期日）；无有效 resetIso 返回 null。 */
function daysUntilReset(iso, nowMs = Date.now()) {
  if (!iso) return null;
  const t = new Date(String(iso)).getTime();
  if (Number.isNaN(t)) return null;
  const ms = t - nowMs;
  if (ms <= 0) return 0;
  return Math.max(1, Math.ceil(ms / 86400000));
}

/**
 * 非异常且额度周期在临期阈值内重置（含已到期）→ 临期。
 * 与看板 / 席位第二档同口径（周订用独立阈值）。
 * @param {any} member
 * @param {number} [nowMs]
 */
export function isExpiringMember(member, nowMs = Date.now()) {
  if (!member || member.archived || member.skipExpiring || member.lastError || isFreePlanMember(member)) {
    return false;
  }
  const used = usageTotalPercentOf(member);
  if (used != null && used >= 100) return false;
  const days = daysUntilReset(member.lastSnapshot?.window?.resetIso, nowMs);
  return days != null && days <= getExpiringWithinDaysForSnapshot(member.lastSnapshot);
}

/** 超速：工作日节奏预计撑不到期末（与看板徽章同口径）。 */
function isSpeedingMember(member, nowMs = Date.now()) {
  if (!member || member.lastError || isFreePlanMember(member)) return false;
  const used = usageTotalPercentOf(member);
  if (used != null && used >= 100) return false;
  return computeUsagePace(member, nowMs)?.status === 'danger';
}

/**
 * 切换前的统一可用性检查。额度已用完、尚无额度数据、同步异常或 Free 都不能切换。
 * 开启 BLOCK_SPEEDING_SWITCH 时，非临期的超速账号不可切换；
 * 临期账号即使超速仍可切换，避免重置前浪费剩余额度。
 * 没有空闲可使用票据时管理员也不能切；其余策略管理员不受限。
 * @param {any} member
 * @param {{ isAdmin?: boolean, nowMs?: number, username?: string }} [opts]
 * @returns {string | null}
 */
export function switchBlockReason(member, opts = {}) {
  if (!member) return '成员不存在';
  if (member.archived) return '该账号已归档，禁止切换';
  // 没有空闲且未过期的切换路时，管理员也不能把控制台票发出去
  const ticketBlocked =
    member.switchableTotal != null && !member.switchableIdle
      ? member.switchableTotal
        ? busySeatTicketReason(member)
        : noSeatTicketReason(member)
      : '';
  if (opts.isAdmin) return ticketBlocked || null;
  const assigneeBlocked = assigneeBlockReason(member, { username: opts.username || '' });
  if (ticketBlocked || assigneeBlocked) return combineUseBlockReasons(ticketBlocked, assigneeBlocked);
  // 与临期/推送同一白名单：入名单即不可切
  if (member.skipExpiring) return '该账号在白名单中，禁止切换';
  if (isFreePlanMember(member)) return 'Free 套餐不可用，请换号';
  if (member.lastError) return '该账号同步异常，请先更新 Token 后再切换';
  const used = usageTotalPercentOf(member);
  if (used == null) return '该账号尚无额度数据，请先刷新后再切换';
  if (used >= 100) return '该账号额度已用完，不能切换';
  const alreadyHere = (member.activeUsers || []).some(
    (user) =>
      String(user?.username || '').toLowerCase() === String(opts.username || '').toLowerCase() &&
      Boolean(opts.username),
  );
  // 人还挂在席位上时不算新人，满员也要能切回来，否则自己占着的坑会把自己挡住
  if (
    !alreadyHere &&
    member.maxUsers != null &&
    Number(member.activeUserCount || 0) >= Number(member.maxUsers)
  ) {
    return `当前使用人数已满（${member.activeUserCount}/${member.maxUsers}）`;
  }
  if (getBlockSpeedingSwitch()) {
    const nowMs = opts.nowMs ?? Date.now();
    // 临期优先：重置在即，超速拦切会空耗额度；席位第二档也鼓励临期号多用
    if (
      isSpeedingMember(member, nowMs) &&
      !isExpiringMember(member, nowMs)
    ) {
      return '该账号超速，暂不可切换';
    }
  }
  return null;
}

/**
 * 按当前消耗速度估「还能撑多久」：剩余% ÷ 日均%，无消耗时用剩余% 放大表示很充裕。
 * @param {any} member
 * @param {number} [nowMs]
 * @returns {{ runway: number, remaining: number, paceRank: number } | null}
 */
export function recommendSwitchScore(member, nowMs = Date.now()) {
  const used = usageTotalPercentOf(member);
  if (used == null) return null;
  const remaining = Math.max(0, Math.round((100 - used) * 10) / 10);
  if (remaining < RECOMMEND_MIN_REMAINING_PERCENT) return null;

  const pace = computeUsagePace(member, nowMs);
  let runway = remaining;
  if (pace) {
    if (pace.daysAffordable != null && Number.isFinite(pace.daysAffordable)) {
      runway = pace.daysAffordable;
    } else if ((pace.dailyPercent || 0) <= 0) {
      // 几乎没消耗：剩余越多越好，给高分避免被低剩余但有日均的号挤掉
      runway = remaining * 100;
    }
  }
  const paceRank = pace?.status === 'ok' ? 2 : pace?.status === 'warn' ? 1 : pace ? 0 : 1;
  return { runway, remaining, paceRank };
}

/**
 * 推荐「按当前速度剩余最多」的账号：优先可撑工作日，再比剩余%；所剩无几的不进候选。
 * @param {any[]} members
 * @param {number} [nowMs]
 */
export function recommendSwitchMember(members, nowMs = Date.now()) {
  return (
    [...(members || [])]
      .filter((member) => !switchBlockReason(member))
      .map((member) => ({ member, score: recommendSwitchScore(member, nowMs) }))
      .filter((row) => row.score)
      .sort((a, b) => {
        if (a.score.runway !== b.score.runway) return b.score.runway - a.score.runway;
        if (a.score.remaining !== b.score.remaining) return b.score.remaining - a.score.remaining;
        if (a.score.paceRank !== b.score.paceRank) return b.score.paceRank - a.score.paceRank;
        return 0;
      })[0]?.member || null
  );
}

/**
 * 按操作者汇总切换报表（次数、用过几个号、IP、主机名）。
 * @param {import('./store-sqlite.js').SwitchLogRow[] | object[]} logs
 */
export function buildSwitchReport(logs) {
  /** @type {Map<string, { username: string, switchCount: number, successCount: number, memberIds: Set<string>, ips: Set<string>, hostnames: Set<string> }>} */
  const byUser = new Map();
  for (const log of logs || []) {
    const username = String(log.operatorUsername || '—');
    let row = byUser.get(username);
    if (!row) {
      row = {
        username,
        switchCount: 0,
        successCount: 0,
        memberIds: new Set(),
        ips: new Set(),
        hostnames: new Set(),
      };
      byUser.set(username, row);
    }
    row.switchCount += 1;
    if (log.status === 'success') row.successCount += 1;
    if (log.memberId) row.memberIds.add(String(log.memberId));
    if (log.clientIp) row.ips.add(String(log.clientIp));
    if (log.hostname) row.hostnames.add(String(log.hostname));
  }
  return [...byUser.values()]
    .map((r) => ({
      username: r.username,
      switchCount: r.switchCount,
      successCount: r.successCount,
      memberCount: r.memberIds.size,
      ips: [...r.ips].sort(),
      hostnames: [...r.hostnames].sort(),
    }))
    .sort((a, b) => b.switchCount - a.switchCount || a.username.localeCompare(b.username, 'zh'));
}

/**
 * 发起审批与真正切换共用的前置检查：没有空闲票据这类本身就会失败的情况，
 * 直接报错，不让录入人白批一次。
 * @param {string} memberId
 * @param {string} operatorUsername
 */
export async function switchPrecheck(memberId, operatorUsername) {
  const operator = await getPublicUser(operatorUsername);
  if (!operator || operator.disabled || operator.pending) {
    const err = new Error('当前账号不能切换');
    err.status = 403;
    throw err;
  }
  const member = await getMemberInternal(memberId);
  const capacity = member ? await getMemberCapacity(member) : {};
  const { enrichMemberSessions } = await import('./member-sessions.js');
  const addedByUser = member?.addedBy ? await getPublicUser(member.addedBy) : null;
  const checkedMember = member
    ? await enrichMemberSessions({
        ...member,
        ...capacity,
        addedByLabel: addedByUser?.alias || member.addedBy || null,
      })
    : null;
  const who = { username: operatorUsername, isAdmin: operator.role === 'admin' };
  const blocked = switchBlockReason(checkedMember, who);
  if (blocked) {
    const err = new Error(blocked);
    err.status = 400;
    throw err;
  }
  return { member, who };
}

/**
 * 网页侧发起切换：写 pending 日志 + 发票据，返回 cursor:// URI。
 * @param {{ memberId: string, operatorUsername: string, clientIp?: string | null }} input
 */
export async function createAccountSwitch(input) {
  await sweepExpiredTickets();
  const { member, who } = await switchPrecheck(input.memberId, input.operatorUsername);
  let approval = null;
  if (needsSwitchApproval(member, who)) {
    approval = await findUsableApproval(member.id, who.username);
    if (!approval) {
      const err = new Error('使用该账号需先经录入人审批');
      err.status = 403;
      err.code = 'APPROVAL_REQUIRED';
      throw err;
    }
  }
  await writeAppLog('切换发起', {
    步骤: '预留席位票',
    操作者: input.operatorUsername,
    账号: memberLogLabel(member),
  });
  const ticketId = randomUUID();
  // 只下发切换路，不下发控制台票；预留前会校验有效期并探活
  const seat = await reserveSeatForSwitch(member.id, {
    username: input.operatorUsername,
    ticketId,
  });
  await writeAppLog('切换发起', {
    步骤: '席位票已预留',
    操作者: input.operatorUsername,
    账号: memberLogLabel(member),
    复用占用: seat.status === 'occupied' || undefined,
  });
  buildLocalAuthPayload(seat.cookieValue, {
    email: member.email,
    refreshToken: seat.refreshToken,
  });

  const logId = randomUUID();
  const now = Date.now();
  const ticket = {
    id: ticketId,
    logId,
    memberId: member.id,
    operatorUsername: input.operatorUsername,
    cookieValue: seat.cookieValue,
    refreshToken: seat.refreshToken ?? null,
    email: member.email ?? null,
    displayName: member.displayName,
    sessionId: seat.id,
    reusedOccupied: seat.status === 'occupied',
    approvalId: approval?.id ?? null,
    createdAt: now,
    expiresAt: now + TICKET_TTL_MS,
    claimed: false,
  };
  tickets.set(ticketId, ticket);

  await insertSwitchLog({
    id: logId,
    operatorUsername: input.operatorUsername,
    memberId: member.id,
    memberDisplayName: member.displayName,
    memberEmail: member.email ?? null,
    memberUserId: member.userId,
    status: 'pending',
    ticketId,
    clientIp: input.clientIp ? String(input.clientIp).trim() || null : null,
    usageTotalPercent: usageTotalPercentOf(member),
  });

  const uri = `cursor://poiig.cursor-team-usage-reporter/switch?ticket=${encodeURIComponent(ticketId)}`;
  return {
    ticketId,
    logId,
    expiresAt: new Date(ticket.expiresAt).toISOString(),
    uri,
    member: {
      id: member.id,
      displayName: member.displayName,
      email: member.email ?? null,
    },
  };
}

/**
 * 扩展用 Access Key + 使用人签名领取票据；一次性，领取后内存票据标记 claimed。
 * @param {{ ticketId: string, hostname?: string, operatorUsername?: string }} input
 */
export async function claimAccountSwitch(input) {
  await sweepExpiredTickets();
  const ticketId = String(input.ticketId || '').trim();
  const ticket = tickets.get(ticketId);
  if (!ticket) {
    await writeAppLog('切换领取', { 步骤: '失败', 票据: ticketId, 错误: '切换票据无效或已过期' });
    const err = new Error('切换票据无效或已过期');
    err.status = 410;
    throw err;
  }
  if (ticket.claimed) {
    await writeAppLog('切换领取', { 步骤: '失败', 票据: ticketId, 错误: '切换票据已被领取' });
    const err = new Error('切换票据已被领取');
    err.status = 409;
    throw err;
  }
  if (Date.now() > ticket.expiresAt) {
    tickets.delete(ticketId);
    if (ticket.sessionId && !ticket.reusedOccupied) {
      await releaseSeatReservation(ticket.sessionId, ticket.id).catch(() => {});
    }
    await updateSwitchLog(ticket.logId, {
      status: 'expired',
      error: '切换票据已过期',
      finishedAt: new Date().toISOString(),
    });
    const err = new Error('切换票据已过期');
    err.status = 410;
    throw err;
  }
  const claimer = String(input.operatorUsername || '').trim();
  // 签名已在接口层校验；这里挡住拿别人票据来领 Token
  if (!claimer || claimer !== ticket.operatorUsername) {
    await writeAppLog('切换领取', {
      步骤: '失败',
      票据: ticketId,
      操作者: claimer || undefined,
      错误: '切换票据不属于当前使用人',
    });
    const err = new Error('切换票据不属于当前使用人');
    err.status = 403;
    throw err;
  }
  // 先占住再 await，避免并发两次都通过未领取检查
  ticket.claimed = true;
  const operator = await getPublicUser(ticket.operatorUsername);
  if (!operator || operator.disabled || operator.pending) {
    tickets.delete(ticketId);
    await updateSwitchLog(ticket.logId, {
      status: 'failed',
      error: '操作者已禁用或未审批',
      finishedAt: new Date().toISOString(),
    });
    const err = new Error('操作者已禁用或未审批');
    err.status = 403;
    throw err;
  }
  const hostname = input.hostname ? String(input.hostname).trim() : null;
  await writeAppLog('切换领取', {
    步骤: '绑定主机',
    操作者: ticket.operatorUsername,
    账号: ticket.displayName,
    主机名: hostname || undefined,
  });
  if (ticket.sessionId && hostname) {
    const { getMemberSession, saveMemberSession } = await import('./store.js');
    const seat = await getMemberSession(ticket.sessionId);
    if (seat) {
      await saveMemberSession({
        ...seat,
        occupiedHostname: hostname,
        occupiedUsername: ticket.operatorUsername,
        updatedAt: new Date().toISOString(),
      });
    }
  }
  const claimedAt = new Date().toISOString();
  await updateSwitchLog(ticket.logId, {
    status: 'claimed',
    hostname,
    claimedAt,
  });

  const auth = buildLocalAuthPayload(ticket.cookieValue, {
    email: ticket.email,
    refreshToken: ticket.refreshToken,
  });
  return {
    logId: ticket.logId,
    ticketId: ticket.id,
    memberId: ticket.memberId,
    displayName: ticket.displayName,
    operatorUsername: ticket.operatorUsername,
    auth,
  };
}

/**
 * 恢复本机账号落切换日志（无票据，一次写完）。
 * shortcut: 用说明列标「恢复本机账号」，要独立类型再加 kind 列。
 * @param {{
 *   operatorUsername: string,
 *   hostname?: string | null,
 *   email?: string | null,
 *   userId?: string | null,
 *   memberId?: string | null,
 *   ok?: boolean,
 *   error?: string,
 * }} input
 */
export async function recordHomeAccountRestore(input) {
  const operatorUsername = String(input.operatorUsername || '').trim();
  if (!operatorUsername) {
    const err = new Error('缺少操作者');
    err.status = 400;
    throw err;
  }
  const email = input.email ? String(input.email).trim() : '';
  const userId = input.userId ? String(input.userId).trim() : '';
  let member = input.memberId ? await getMemberInternal(String(input.memberId).trim()) : null;
  if (!member && (email || userId)) {
    const all = await getAllMembersInternal();
    const emailLower = email.toLowerCase();
    member =
      all.find(
        (m) =>
          (userId && String(m.userId || '') === userId) ||
          (emailLower && String(m.email || '').toLowerCase() === emailLower),
      ) || null;
  }
  if (!member && input.hostname) {
    const home = await resolveHomeAccountForHostname(String(input.hostname));
    if (home?.memberId) member = await getMemberInternal(home.memberId);
  }
  const now = new Date().toISOString();
  const ok = input.ok !== false;
  return insertSwitchLog({
    id: randomUUID(),
    operatorUsername,
    memberId: member?.id ?? null,
    memberDisplayName: member?.displayName || email || '本机账号',
    memberEmail: member?.email ?? (email || null),
    memberUserId: member?.userId ?? (userId || null),
    hostname: input.hostname ? String(input.hostname).trim() || null : null,
    status: ok ? 'success' : 'failed',
    error: ok ? '恢复本机账号' : String(input.error || '恢复失败'),
    usageTotalPercent: usageTotalPercentOf(member),
    claimedAt: now,
    finishedAt: now,
    ticketId: null,
  });
}

/**
 * 扩展回报切换结果（成功或失败）。
 * @param {{ logId: string, ok: boolean, error?: string, hostname?: string, operatorUsername?: string }} input
 */
export async function finishAccountSwitch(input) {
  const logId = String(input.logId || '').trim();
  const log = await getSwitchLog(logId);
  if (!log) throw new Error('切换记录不存在');
  const reporter = String(input.operatorUsername || '').trim();
  if (!reporter || reporter !== log.operatorUsername) {
    const err = new Error('切换记录不属于当前使用人');
    err.status = 403;
    throw err;
  }
  if (log.status === 'success' || log.status === 'failed') {
    return publicSwitchLog(log);
  }
  const finishedAt = new Date().toISOString();
  if (input.ok) {
    const hostname = input.hostname ?? log.hostname;
    const okTicket = [...tickets.values()].find((t) => t.logId === logId);
    if (okTicket?.sessionId) {
      await writeAppLog('切换结果', {
        步骤: '占用席位票',
        操作者: log.operatorUsername,
        账号: log.memberDisplayName || log.memberId,
        主机名: hostname || undefined,
      });
      await occupySeat(okTicket.sessionId, {
        hostname,
        username: log.operatorUsername,
      });
    }
    if (okTicket?.approvalId) await markApprovalUsed(okTicket.approvalId);
    if (hostname) {
      await writeAppLog('切换结果', {
        步骤: '回收其它账号席位票',
        操作者: log.operatorUsername,
        主机名: hostname,
      });
      const recycled = await recycleSeatsForHostname(hostname, { exceptMemberId: log.memberId });
      if (recycled.length) {
        await writeAppLog('切换结果', {
          步骤: '旧席位票已处理',
          操作者: log.operatorUsername,
          主机名: hostname,
          放回空闲: recycled.filter((r) => r.status === 'idle').length,
          标为待补: recycled.filter((r) => r.status === 'dead').length,
        });
      }
    }
    return publicSwitchLog(
      await updateSwitchLog(logId, {
        status: 'success',
        error: null,
        hostname,
        finishedAt,
      }),
    );
  }
  const failedTicket = [...tickets.values()].find((t) => t.logId === logId);
  if (failedTicket?.sessionId && !failedTicket.reusedOccupied) {
    await writeAppLog('切换结果', {
      步骤: '释放预留席位',
      操作者: log.operatorUsername,
      账号: log.memberDisplayName || log.memberId,
    });
    await releaseSeatReservation(failedTicket.sessionId, failedTicket.id);
  }
  return publicSwitchLog(
    await updateSwitchLog(logId, {
      status: 'failed',
      error: String(input.error || '切换失败'),
      hostname: input.hostname ?? log.hostname,
      finishedAt,
    }),
  );
}

/** 对外日志去掉一次性票据，避免旁人拿 ticketId 去领 Token。 */
export function publicSwitchLog(log) {
  if (!log || typeof log !== 'object') return log;
  const { ticketId, ...rest } = log;
  return rest;
}

/** @param {{ limit?: number, offset?: number }} [opts] */
export async function listAccountSwitchLogs(opts) {
  await sweepExpiredTickets();
  return (await listSwitchLogs(opts)).map(publicSwitchLog);
}

/** 日志页分页要切换记录总数。 @param {object} [search] */
export async function countAccountSwitchLogs(search = null) {
  await sweepExpiredTickets();
  return countSwitchLogs(search);
}

/**
 * 分页后本页没有更新的切换，给每条补上下一次切入，前端才能算「切换后新增」。
 * @param {object[]} logs
 */
export async function attachNextSwitchLogs(logs) {
  return Promise.all(
    (logs || []).map(async (log) => {
      if (!log?.memberId) return { ...log, nextSwitch: null };
      const next = await findNextSwitchLog(log.memberId, log.createdAt);
      return {
        ...log,
        nextSwitch: next
          ? { createdAt: next.createdAt, usageTotalPercent: next.usageTotalPercent }
          : null,
      };
    }),
  );
}

/**
 * 管理员报表：操作者维度汇总 + 最近明细（含 IP / 主机 / Total usage）。
 * @param {{ limit?: number }} [opts]
 */
export async function getSwitchReport(opts = {}) {
  await sweepExpiredTickets();
  const limit = Math.min(500, Math.max(1, Number(opts.limit) || 500));
  const logs = await listSwitchLogs({ limit });
  return {
    operators: buildSwitchReport(logs),
    recent: logs.slice(0, 100).map(publicSwitchLog),
    sampled: logs.length,
  };
}
