/**
 * 一号多路会话：1 路留给控制台拉用量，其余路独占切换。
 * 下发、回收前都要校验 JWT 有效期，并探活确认 Cursor 未吊销。
 */

import { randomUUID } from 'node:crypto';
import {
  decodeJwtPayload,
  jwtFromCookie,
  sessionDisplayKey,
  sessionFromCookie,
  tokenExpiresAtIso,
} from './auth.js';
import {
  fetchMe,
  isCursorAuthFailure,
  isDeviceBoundRefreshToken,
  logoutCursorSession,
  renewCookieIfNeeded,
} from './cursor-api.js';
import { noSeatTicketReason } from '../public/shared.js';
import {
  deleteMemberSession,
  getAllMembersInternal,
  getMemberInternal,
  getMemberSession,
  listMemberSessions,
  saveMemberSession,
} from './store.js';

/** 切换预留超过此时长仍未占用，放回空闲。 */
const RESERVE_TTL_MS = 5 * 60 * 1000;

/**
 * @typedef {{
 *   id: string,
 *   memberId: string,
 *   role: 'console' | 'seat',
 *   cookieValue: string,
 *   refreshToken?: string | null,
 *   tokenExpiresAt?: string | null,
 *   status: string,
 *   lastError?: string | null,
 *   occupiedHostname?: string | null,
 *   occupiedUsername?: string | null,
 *   reservedUntil?: string | null,
 *   ticketId?: string | null,
 *   createdAt: string,
 *   updatedAt: string,
 * }} MemberSession
 */

/** @param {string} cookieValue @param {number} [nowMs] */
export function localSessionExpiryState(cookieValue, nowMs = Date.now()) {
  const expiresAt = tokenExpiresAtIso(cookieValue);
  if (!expiresAt) return { ok: false, reason: '票据无法解析有效期', expiresAt: null };
  const expMs = Date.parse(expiresAt);
  if (!Number.isFinite(expMs) || expMs <= nowMs) {
    return { ok: false, reason: '票据已过期', expiresAt };
  }
  return { ok: true, expiresAt };
}

/**
 * JWT 有效期 + Cursor 探活。网络失败不当成吊销。
 * @param {string} cookieValue
 * @param {{ refreshToken?: string | null, nowMs?: number }} [opts]
 */
export async function verifySessionTicket(cookieValue, opts = {}) {
  const nowMs = opts.nowMs ?? Date.now();
  if (isDeviceBoundRefreshToken(opts.refreshToken) || isDeviceBoundRefreshToken(jwtFromCookie(cookieValue))) {
    return { ok: false, reason: '设备绑定票据不能下发或回收', expiresAt: tokenExpiresAtIso(cookieValue) };
  }
  let cookie = cookieValue;
  let refreshToken = opts.refreshToken ?? null;
  let local = localSessionExpiryState(cookie, nowMs);
  if (!local.ok) {
    try {
      const renewed = await renewCookieIfNeeded(cookie, { force: true, refreshToken });
      if (renewed?.cookieValue) {
        cookie = renewed.cookieValue;
        refreshToken = renewed.refreshToken;
        local = localSessionExpiryState(cookie, nowMs);
      }
    } catch (e) {
      return {
        ok: false,
        reason: e?.message || '票据已过期且续签失败',
        expiresAt: local.expiresAt,
        cookieValue: cookie,
        refreshToken,
      };
    }
  }
  if (!local.ok) {
    return { ok: false, reason: local.reason, expiresAt: local.expiresAt, cookieValue: cookie, refreshToken };
  }
  try {
    const me = await fetchMe({ cookieValue: cookie });
    if (!me?.email) {
      return { ok: false, reason: '会话已失效，需重新登录', expiresAt: local.expiresAt, cookieValue: cookie, refreshToken };
    }
    return { ok: true, expiresAt: local.expiresAt, cookieValue: cookie, refreshToken, email: me.email };
  } catch (e) {
    if (isCursorAuthFailure(e) || Number(e?.status) === 204) {
      return { ok: false, reason: '会话已失效，需重新登录', expiresAt: local.expiresAt, cookieValue: cookie, refreshToken };
    }
    const err = new Error(`暂时无法验证票据：${e?.message || e}`);
    err.status = 503;
    throw err;
  }
}

/**
 * @param {any} member
 * @param {MemberSession[]} [rows] 列表批量补全时传入已查出的会话，避免按账号再查一遍
 */
export async function ensureConsoleSession(member, rows) {
  if (!member?.id || !member.cookieValue) return null;
  const list = rows || (await listMemberSessions(member.id));
  const existing = list.find((r) => r.role === 'console');
  const now = new Date().toISOString();
  if (existing) {
    if (existing.cookieValue !== member.cookieValue) {
      return saveMemberSession({
        ...existing,
        cookieValue: member.cookieValue,
        refreshToken: member.refreshToken ?? existing.refreshToken,
        tokenExpiresAt: tokenExpiresAtIso(member.cookieValue),
        status: 'idle',
        lastError: null,
        updatedAt: now,
      });
    }
    return existing;
  }
  return saveMemberSession({
    id: randomUUID(),
    memberId: member.id,
    role: 'console',
    cookieValue: member.cookieValue,
    refreshToken: member.refreshToken ?? null,
    tokenExpiresAt: tokenExpiresAtIso(member.cookieValue),
    status: 'idle',
    lastError: null,
    occupiedHostname: null,
    occupiedUsername: null,
    reservedUntil: null,
    ticketId: null,
    createdAt: now,
    updatedAt: now,
  });
}

/**
 * @param {string} memberId
 * @param {{ cookieValue: string, refreshToken?: string | null }} token
 * @param {{ replaceDead?: boolean }} [opts]
 */
export async function addSeatSession(memberId, token, opts = {}) {
  const session = sessionFromCookie(token.cookieValue);
  if (!session) throw new Error('会话 Token 无效');
  const member = await getMemberInternal(memberId);
  if (!member) throw new Error('成员不存在');
  if (session.userId !== member.userId) throw new Error('添加票据时登录的不是当前账号');
  const verified = await verifySessionTicket(session.cookieValue, { refreshToken: token.refreshToken });
  if (!verified.ok) throw new Error(verified.reason || '票据无效');
  const now = new Date().toISOString();
  const rows = await listMemberSessions(memberId);
  if (opts.replaceDead) {
    const dead = rows.find((r) => r.role === 'seat' && r.status === 'dead');
    if (dead) {
      return saveMemberSession({
        ...dead,
        cookieValue: verified.cookieValue,
        refreshToken: verified.refreshToken,
        tokenExpiresAt: verified.expiresAt,
        status: 'idle',
        lastError: null,
        occupiedHostname: null,
        occupiedUsername: null,
        reservedUntil: null,
        ticketId: null,
        updatedAt: now,
      });
    }
  }
  const dup = rows.find((r) => r.cookieValue === verified.cookieValue);
  if (dup) return dup;
  return saveMemberSession({
    id: randomUUID(),
    memberId,
    role: 'seat',
    cookieValue: verified.cookieValue,
    refreshToken: verified.refreshToken,
    tokenExpiresAt: verified.expiresAt,
    status: 'idle',
    lastError: null,
    occupiedHostname: null,
    occupiedUsername: null,
    reservedUntil: null,
    ticketId: null,
    createdAt: now,
    updatedAt: now,
  });
}

/** @param {MemberSession[]} rows @param {number} [nowMs] */
export function summarizeSessions(rows, nowMs = Date.now()) {
  const seats = (rows || []).filter((r) => r.role === 'seat');
  const live = [];
  for (const s of seats) {
    const expired = !localSessionExpiryState(s.cookieValue, nowMs).ok;
    live.push({ ...s, expired });
  }
  const idle = live.filter((s) => s.status === 'idle' && !s.expired && s.status !== 'dead').length;
  const occupied = live.filter((s) => s.status === 'occupied' || s.status === 'reserved').length;
  const dead = live.filter((s) => s.status === 'dead' || s.expired).length;
  return {
    switchableTotal: seats.length,
    switchableIdle: idle,
    switchableOccupied: occupied,
    switchableDead: dead,
    sessions: live.map((s) => ({
      id: s.id,
      status: s.expired && s.status !== 'dead' ? 'dead' : s.status,
      tokenKey: sessionDisplayKey(s.cookieValue),
      tokenExpiresAt: s.tokenExpiresAt || tokenExpiresAtIso(s.cookieValue),
      occupiedHostname: s.occupiedHostname || null,
      occupiedUsername: s.occupiedUsername || null,
      lastError: s.expired ? '票据已过期' : s.lastError || null,
    })),
  };
}

/** @param {any} member */
export async function enrichMemberSessions(member) {
  if (!member?.id) return member;
  const internal = member.cookieValue ? member : await getMemberInternal(member.id);
  if (internal) await ensureConsoleSession(internal);
  // 预留超时后若无人再发起切换，看板仍会一直显示「切换中」
  await releaseStaleReservations(member.id);
  const rows = await listMemberSessions(member.id);
  const consoleCookie = internal?.cookieValue || member.cookieValue;
  return {
    ...member,
    ...summarizeSessions(rows),
    consoleTokenKey: consoleCookie ? sessionDisplayKey(consoleCookie) : member.consoleTokenKey || null,
  };
}

/** @param {any[]} members */
export async function enrichMembersSessions(members) {
  const list = members || [];
  if (!list.length) return [];
  const internals = new Map((await getAllMembersInternal()).map((m) => [m.id, m]));
  // 一次读出全部席位，收回过期预留后按账号分组，避免列表按人串行查库
  const allRows = await listMemberSessions();
  await releaseStaleReservationRows(allRows, Date.now());
  const grouped = new Map();
  for (const row of allRows) {
    const arr = grouped.get(row.memberId) || [];
    arr.push(row);
    grouped.set(row.memberId, arr);
  }
  const out = [];
  for (const member of list) {
    const internal = internals.get(member.id);
    const rows = grouped.get(member.id) || [];
    if (internal) await ensureConsoleSession(internal, rows);
    const consoleCookie = internal?.cookieValue || member.cookieValue;
    out.push({
      ...member,
      ...summarizeSessions(rows),
      consoleTokenKey: consoleCookie ? sessionDisplayKey(consoleCookie) : member.consoleTokenKey || null,
    });
  }
  return out;
}

async function releaseStaleReservations(memberId, nowMs = Date.now()) {
  await releaseStaleReservationRows(await listMemberSessions(memberId), nowMs);
}

/** 无人打开看板时，也要把过了 reservedUntil 的席位收回空闲。 */
export async function releaseAllStaleReservations(nowMs = Date.now()) {
  await releaseStaleReservationRows(await listMemberSessions(), nowMs);
}

/** @param {MemberSession[]} rows @param {number} nowMs */
async function releaseStaleReservationRows(rows, nowMs) {
  for (const row of rows) {
    if (row.status !== 'reserved') continue;
    const until = Date.parse(row.reservedUntil || '');
    if (Number.isFinite(until) && until > nowMs) continue;
    const saved = await saveMemberSession({
      ...row,
      status: 'idle',
      reservedUntil: null,
      ticketId: null,
      occupiedHostname: null,
      occupiedUsername: null,
      updatedAt: new Date().toISOString(),
    });
    Object.assign(row, saved);
  }
}

/** 内存切换票据丢失后，按 ticketId 把仍卡在 reserved 的席位放回空闲。 */
export async function releaseSeatReservationByTicketId(ticketId) {
  const id = String(ticketId || '').trim();
  if (!id) return null;
  const seat = (await listMemberSessions()).find(
    (r) => r.role === 'seat' && r.status === 'reserved' && r.ticketId === id,
  );
  if (!seat) return null;
  return releaseSeatReservation(seat.id);
}

/**
 * 给切换预留一路：本机或同一使用人已占用/预留则复用；否则领空闲且未过期、探活通过的路。
 * @param {string} memberId
 * @param {{ hostname?: string | null, username?: string | null, ticketId?: string | null }} [who]
 */
export async function reserveSeatForSwitch(memberId, who = {}) {
  const member = await getMemberInternal(memberId);
  if (!member) throw new Error('成员不存在');
  await ensureConsoleSession(member);
  await releaseStaleReservations(memberId);
  const rows = await listMemberSessions(memberId);
  const host = String(who.hostname || '').trim().toLowerCase();
  const user = String(who.username || '').trim().toLowerCase();
  // 网页发起拿不到 hostname，同人已占或未完成预留时必须复用，否则会再占一路空闲票
  const mine = rows.find((r) => {
    if (r.role !== 'seat' || (r.status !== 'occupied' && r.status !== 'reserved')) return false;
    if (host && String(r.occupiedHostname || '').toLowerCase() === host) return true;
    return !host && user && String(r.occupiedUsername || '').toLowerCase() === user;
  }) || null;
  const candidates = mine ? [mine] : rows.filter((r) => r.role === 'seat' && r.status === 'idle');
  if (!candidates.length) {
    const err = new Error(
      rows.some((r) => r.role === 'seat')
        ? '当前没有空闲可使用票据，请稍后再试，或联系管理员'
        : noSeatTicketReason(member),
    );
    err.status = 400;
    throw err;
  }
  let lastReason = '没有可用的未过期票据';
  for (const seat of candidates) {
    const verified = await verifySessionTicket(seat.cookieValue, { refreshToken: seat.refreshToken });
    if (!verified.ok) {
      lastReason = verified.reason || lastReason;
      await saveMemberSession({
        ...seat,
        status: 'dead',
        lastError: lastReason,
        cookieValue: verified.cookieValue || seat.cookieValue,
        refreshToken: verified.refreshToken ?? seat.refreshToken,
        tokenExpiresAt: verified.expiresAt || seat.tokenExpiresAt,
        updatedAt: new Date().toISOString(),
      });
      continue;
    }
    const reservedUntil = new Date(Date.now() + RESERVE_TTL_MS).toISOString();
    const saved = await saveMemberSession({
      ...seat,
      cookieValue: verified.cookieValue,
      refreshToken: verified.refreshToken,
      tokenExpiresAt: verified.expiresAt,
      status: seat.status === 'occupied' ? 'occupied' : 'reserved',
      lastError: null,
      reservedUntil: seat.status === 'occupied' ? null : reservedUntil,
      ticketId: who.ticketId || seat.ticketId,
      occupiedHostname: seat.occupiedHostname,
      occupiedUsername: who.username || seat.occupiedUsername,
      updatedAt: new Date().toISOString(),
    });
    return saved;
  }
  const err = new Error(lastReason);
  err.status = 400;
  throw err;
}

/** @param {string} sessionId @param {{ hostname?: string | null, username?: string | null }} who */
export async function occupySeat(sessionId, who = {}) {
  const seat = await getMemberSession(sessionId);
  if (!seat) throw new Error('切换路不存在');
  return saveMemberSession({
    ...seat,
    status: 'occupied',
    reservedUntil: null,
    occupiedHostname: who.hostname ? String(who.hostname).trim() : seat.occupiedHostname,
    occupiedUsername: who.username ? String(who.username).trim() : seat.occupiedUsername,
    updatedAt: new Date().toISOString(),
  });
}

/**
 * @param {string} sessionId
 * @param {string | null} [ticketId] 传入时只释放仍挂着这张票的预留，避免旧票过期误放新切换
 */
export async function releaseSeatReservation(sessionId, ticketId = null) {
  const seat = await getMemberSession(sessionId);
  if (!seat || seat.status !== 'reserved') return seat;
  const expect = String(ticketId || '').trim();
  if (expect && seat.ticketId && seat.ticketId !== expect) return seat;
  return saveMemberSession({
    ...seat,
    status: 'idle',
    reservedUntil: null,
    ticketId: null,
    occupiedHostname: null,
    occupiedUsername: null,
    updatedAt: new Date().toISOString(),
  });
}

/**
 * 回收某主机占用的切换路：先校验有效期和探活，活着才放回空闲。
 * @param {string} hostname
 * @param {{ exceptMemberId?: string | null }} [opts]
 */
export async function recycleSeatsForHostname(hostname, opts = {}) {
  const host = String(hostname || '').trim().toLowerCase();
  if (!host) return [];
  const rows = await listMemberSessions();
  const hits = rows.filter(
    (r) =>
      r.role === 'seat' &&
      (r.status === 'occupied' || r.status === 'reserved') &&
      String(r.occupiedHostname || '').toLowerCase() === host &&
      r.memberId !== opts.exceptMemberId,
  );
  const out = [];
  for (const seat of hits) {
    out.push(await recycleSeat(seat));
  }
  return out;
}

/** @param {string} memberId @param {string} hostname */
export async function recycleSeatForMemberHost(memberId, hostname) {
  const host = String(hostname || '').trim().toLowerCase();
  const rows = await listMemberSessions(memberId);
  const seat = rows.find(
    (r) =>
      r.role === 'seat' &&
      (r.status === 'occupied' || r.status === 'reserved') &&
      String(r.occupiedHostname || '').toLowerCase() === host,
  );
  if (!seat) return null;
  return recycleSeat(seat);
}

/** @param {MemberSession} seat */
async function recycleSeat(seat) {
  let verified;
  try {
    verified = await verifySessionTicket(seat.cookieValue, { refreshToken: seat.refreshToken });
  } catch (e) {
    return saveMemberSession({
      ...seat,
      lastError: e?.message || String(e),
      updatedAt: new Date().toISOString(),
    });
  }
  const now = new Date().toISOString();
  if (!verified.ok) {
    return saveMemberSession({
      ...seat,
      cookieValue: verified.cookieValue || seat.cookieValue,
      refreshToken: verified.refreshToken ?? seat.refreshToken,
      tokenExpiresAt: verified.expiresAt || seat.tokenExpiresAt,
      status: 'dead',
      lastError: verified.reason || '票据已失效',
      occupiedHostname: null,
      occupiedUsername: null,
      reservedUntil: null,
      ticketId: null,
      updatedAt: now,
    });
  }
  return saveMemberSession({
    ...seat,
    cookieValue: verified.cookieValue,
    refreshToken: verified.refreshToken,
    tokenExpiresAt: verified.expiresAt,
    status: 'idle',
    lastError: null,
    occupiedHostname: null,
    occupiedUsername: null,
    reservedUntil: null,
    ticketId: null,
    updatedAt: now,
  });
}

/**
 * 手动回收一路可使用票据：先向 Cursor 注销该会话，再从号池删掉。
 * 切换中的预留不能动，避免把正在领取的票抽走。
 * @param {string} memberId
 * @param {string} sessionId
 */
export async function recycleSeatTicket(memberId, sessionId) {
  const seat = await getMemberSession(String(sessionId || '').trim());
  if (!seat || seat.memberId !== memberId || seat.role !== 'seat') {
    const err = new Error('票据不存在');
    err.status = 404;
    throw err;
  }
  if (seat.status === 'reserved') {
    const err = new Error('该票据正在切换中，请稍后再回收');
    err.status = 400;
    throw err;
  }
  await logoutCursorSession(seat.cookieValue, { refreshToken: seat.refreshToken });
  await deleteMemberSession(seat.id);
  return seat;
}

/** 控制台票续签后写回 console 路。 */
export async function syncConsoleSessionFromMember(memberId) {
  const member = await getMemberInternal(memberId);
  if (!member) return null;
  return ensureConsoleSession(member);
}

/** 后台探活只打席位路：控制台路由用量刷新覆盖，已待补的不再反复打 Cursor。 */
export function seatsNeedingProbe(rows) {
  return (rows || []).filter((r) => r.role === 'seat' && r.status !== 'dead');
}

/**
 * 按账号探活席位票。JWT 过期会先尝试续签；网络失败不标死。
 * 吊销则标待补，占用信息留下，方便看是谁手里那张死了。
 * @param {string} memberId
 */
export async function probeMemberSeatTickets(memberId) {
  if (!memberId) return { probed: 0, dead: 0 };
  const rows = seatsNeedingProbe(await listMemberSessions(memberId));
  let probed = 0;
  let dead = 0;
  for (const row of rows) {
    probed += 1;
    let verified;
    try {
      verified = await verifySessionTicket(row.cookieValue, { refreshToken: row.refreshToken });
    } catch {
      continue;
    }
    const now = new Date().toISOString();
    if (!verified.ok) {
      dead += 1;
      await saveMemberSession({
        ...row,
        cookieValue: verified.cookieValue || row.cookieValue,
        refreshToken: verified.refreshToken ?? row.refreshToken,
        tokenExpiresAt: verified.expiresAt || row.tokenExpiresAt,
        status: 'dead',
        lastError: verified.reason || '票据已失效',
        updatedAt: now,
      });
      continue;
    }
    if (
      verified.cookieValue !== row.cookieValue ||
      verified.refreshToken !== row.refreshToken ||
      verified.expiresAt !== row.tokenExpiresAt
    ) {
      await saveMemberSession({
        ...row,
        cookieValue: verified.cookieValue,
        refreshToken: verified.refreshToken,
        tokenExpiresAt: verified.expiresAt,
        lastError: null,
        updatedAt: now,
      });
    }
  }
  return { probed, dead };
}

export function sessionLineageOf(cookieValue) {
  const jwt = jwtFromCookie(cookieValue);
  const payload = jwt ? decodeJwtPayload(jwt) : null;
  return payload?.sessionLineage ? String(payload.sessionLineage) : null;
}
