/**
 * 名册行上与 Token / 拉取用量相关的列值抽取，供 sqlite / pg / file 共用。
 */

import { tokenExpiresAtIso } from './auth.js';

const SAFE_STORAGE_PREFIX = 'cursor-safe-storage:';

/** 看板 OAuth 入池的账号。 */
export const MEMBER_SOURCE_MANUAL = 'manual';
/** 旧版插件上报建的号；现在上报既不建号也不换票，只留作历史数据的来源标记。 */
export const MEMBER_SOURCE_REPORT = 'report';

/**
 * 归一化来源；缺省按「上报」——兼容旧数据，避免误锁导致无法续 Token。
 * @param {unknown} raw
 * @returns {'manual' | 'report'}
 */
export function normalizeMemberSource(raw) {
  return String(raw || '').trim() === MEMBER_SOURCE_MANUAL
    ? MEMBER_SOURCE_MANUAL
    : MEMBER_SOURCE_REPORT;
}

/**
 * 人工录入账号：插件上报不得覆盖其会话 Token。
 * @param {unknown} source
 */
export function isManualMemberSource(source) {
  return normalizeMemberSource(source) === MEMBER_SOURCE_MANUAL;
}

/** @param {unknown} n @returns {number | null} */
function numOrNull(n) {
  const v = Number(n);
  return Number.isFinite(v) ? v : null;
}

/**
 * 从 cookie 解析 Token 过期时间，写入 token_expires_at 列。
 * @param {string} cookieValue
 * @returns {string | null}
 */
export function tokenExpiresAtFromCookie(cookieValue) {
  return tokenExpiresAtIso(cookieValue);
}

/**
 * 上报或换票带来的 refresh；空串和未解开的密文丢掉，避免写进号池。
 * @param {unknown} raw
 * @returns {string | null}
 */
export function normalizeRefreshToken(raw) {
  const v = String(raw || '').trim();
  if (!v || v.startsWith(SAFE_STORAGE_PREFIX)) return null;
  return v;
}

/**
 * 新 refresh 有值就覆盖；换了 access 却没带 refresh（旧插件）则清空，避免旧 refresh 配新票。
 * 同票续报且没带 refresh 时保留库里那份。
 * @param {unknown} incoming
 * @param {{ cookieChanged: boolean, previous?: string | null }} ctx
 * @returns {string | null}
 */
export function resolveStoredRefreshToken(incoming, ctx) {
  const next = normalizeRefreshToken(incoming);
  if (next) return next;
  if (ctx.cookieChanged) return null;
  return normalizeRefreshToken(ctx.previous);
}

/**
 * 指定使用人列存 JSON 文本；坏数据当未指定，免得把账号锁死。
 * @param {unknown} raw
 * @returns {string[]}
 */
export function parseAssignedUsers(raw) {
  if (!raw) return [];
  try {
    const list = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Array.isArray(list) ? list.map((u) => String(u).trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

/**
 * 从用量快照抽出可独立落列的摘要，避免只靠 JSON 才能查配额/花费。
 * @param {any} snapshot
 */
export function pulledColumnsFromSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') {
    return {
      email: null,
      planName: null,
      membershipType: null,
      totalPercentUsed: null,
      spendToday: null,
      spendYesterday: null,
      spendLast30: null,
      hardLimit: null,
    };
  }
  const spend = snapshot.spend || {};
  return {
    email: snapshot.email ? String(snapshot.email) : null,
    planName: snapshot.plan?.planName != null ? String(snapshot.plan.planName) : null,
    membershipType:
      snapshot.plan?.membershipType != null ? String(snapshot.plan.membershipType) : null,
    totalPercentUsed: numOrNull(
      snapshot.meters?.totalPercentUsed ?? snapshot.meters?.primaryPercent,
    ),
    spendToday: numOrNull(spend.today?.dollars),
    spendYesterday: numOrNull(spend.yesterday?.dollars),
    spendLast30: numOrNull(spend.last30?.dollars),
    hardLimit: numOrNull(snapshot.hardLimit),
  };
}
