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
  renewCookieIfNeeded,
} from './cursor-api.js';
import {
  getMemberInternal,
  getMemberSession,
  listMemberSessions,
  saveMemberSession,
  updateMember,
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

/** @param {any} member */
export async function ensureConsoleSession(member) {
  if (!member?.id || !member.cookieValue) return null;
  const rows = await listMemberSessions(member.id);
  const existing = rows.find((r) => r.role === 'console');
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
  const out = [];
  for (const m of members || []) out.push(await enrichMemberSessions(m));
  return out;
}

async function releaseStaleReservations(memberId, nowMs = Date.now()) {
  const rows = await listMemberSessions(memberId);
  for (const row of rows) {
    if (row.status !== 'reserved') continue;
    const until = Date.parse(row.reservedUntil || '');
    if (Number.isFinite(until) && until > nowMs) continue;
    await saveMemberSession({
      ...row,
      status: 'idle',
      reservedUntil: null,
      ticketId: null,
      occupiedHostname: null,
      occupiedUsername: null,
      updatedAt: new Date().toISOString(),
    });
  }
}

/**
 * 给切换预留一路：本机已占用则复用；否则领空闲且未过期、探活通过的路。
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
  const mine = host
    ? rows.find(
        (r) =>
          r.role === 'seat' &&
          (r.status === 'occupied' || r.status === 'reserved') &&
          String(r.occupiedHostname || '').toLowerCase() === host,
      )
    : null;
  const candidates = mine ? [mine] : rows.filter((r) => r.role === 'seat' && r.status === 'idle');
  if (!candidates.length) {
    const err = new Error(
      rows.some((r) => r.role === 'seat') ? '没有空闲可切换路' : '没有可切换路，请先添加票据',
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

/** @param {string} sessionId */
export async function releaseSeatReservation(sessionId) {
  const seat = await getMemberSession(sessionId);
  if (!seat || seat.status !== 'reserved') return seat;
  return saveMemberSession({
    ...seat,
    status: 'idle',
    reservedUntil: null,
    ticketId: null,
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

/** 控制台票续签后写回 console 路。 */
export async function syncConsoleSessionFromMember(memberId) {
  const member = await getMemberInternal(memberId);
  if (!member) return null;
  return ensureConsoleSession(member);
}

/** 强制续签该账号全部长票路（控制台 + 切换路）。 */
export async function renewMemberSessions(memberId, trigger) {
  const member = await getMemberInternal(memberId);
  if (!member) return { ok: 0, failed: 0 };
  await ensureConsoleSession(member);
  const rows = await listMemberSessions(memberId);
  let ok = 0;
  let failed = 0;
  for (const row of rows) {
    if (isDeviceBoundRefreshToken(row.refreshToken)) {
      failed += 1;
      continue;
    }
    try {
      const verified = await verifySessionTicket(row.cookieValue, { refreshToken: row.refreshToken });
      if (!verified.ok) {
        failed += 1;
        await saveMemberSession({
          ...row,
          status: row.role === 'seat' ? 'dead' : row.status,
          lastError: verified.reason,
          tokenExpiresAt: verified.expiresAt || row.tokenExpiresAt,
          updatedAt: new Date().toISOString(),
        });
        continue;
      }
      const renewed = await renewCookieIfNeeded(verified.cookieValue, {
        force: true,
        refreshToken: verified.refreshToken,
      });
      const cookieValue = renewed?.cookieValue || verified.cookieValue;
      const refreshToken = renewed?.refreshToken || verified.refreshToken;
      const expiresAt = tokenExpiresAtIso(cookieValue);
      if (!expiresAt || Date.parse(expiresAt) <= Date.now()) {
        failed += 1;
        continue;
      }
      await saveMemberSession({
        ...row,
        cookieValue,
        refreshToken,
        tokenExpiresAt: expiresAt,
        lastError: null,
        status: row.status === 'dead' ? 'idle' : row.status,
        updatedAt: new Date().toISOString(),
      });
      if (row.role === 'console') {
        await updateMember(memberId, { sessionToken: cookieValue, refreshToken });
      }
      ok += 1;
    } catch {
      failed += 1;
    }
  }
  return { ok, failed, trigger };
}

export function sessionLineageOf(cookieValue) {
  const jwt = jwtFromCookie(cookieValue);
  const payload = jwt ? decodeJwtPayload(jwt) : null;
  return payload?.sessionLineage ? String(payload.sessionLineage) : null;
}
