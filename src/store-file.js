/**
 * 本地 JSON 名册（遗留）：STORE_DRIVER=file 时使用；默认已改为 sqlite。
 */

import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { maskToken, sessionFromCookie, tokenExpiresAtIso } from './auth.js';
import {
  MEMBER_SOURCE_MANUAL,
  normalizeMemberSource,
  normalizeRefreshToken,
  pulledColumnsFromSnapshot,
  resolveStoredRefreshToken,
  tokenExpiresAtFromCookie,
} from './store-member-fields.js';
import { recordSyncPercents } from './usage-percent-history.js';
import { carryCycleHistory } from './billing-cycle.js';
import { createSideDataApi, fileRowMatchesSearch } from './store-side-data.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, '..', 'data');
const STORE_PATH = path.join(DATA_DIR, 'members.json');
const USERS_PATH = path.join(DATA_DIR, 'users.json');
const BILLING_CYCLES_PATH = path.join(DATA_DIR, 'member-billing-cycles.json');

/** @type {ReturnType<typeof createSideDataApi> | null} */
let side = null;

/**
 * @typedef {{
 *   id: string,
 *   displayName: string,
 *   cookieValue: string,
 *   refreshToken?: string | null,
 *   userId: string,
 *   email?: string,
 *   hostname?: string | null,
 *   source?: 'manual' | 'report',
 *   skipExpiring?: boolean,
 *   archived?: boolean,
 *   tokenExpiresAt?: string | null,
 *   planName?: string | null,
 *   membershipType?: string | null,
 *   totalPercentUsed?: number | null,
 *   spendToday?: number | null,
 *   spendYesterday?: number | null,
 *   spendLast30?: number | null,
 *   hardLimit?: number | null,
 *   createdAt: string,
 *   updatedAt: string,
 *   lastSnapshot?: object | null,
 *   lastError?: string | null,
 *   lastSyncedAt?: string | null,
 *   usagePercentHistory?: Array<{ date: string, total?: number | null, auto?: number | null, api?: number | null }>,
 * }} Member
 */

/** 文件存储：侧数据仍走 JSON，API 与 sqlite/pg 对齐。 */
export async function init() {
  side = createSideDataApi({ kind: 'file', dataDir: DATA_DIR });
  await side.initSide();
}

function sideApi() {
  if (!side) throw new Error('侧数据未初始化');
  return side;
}

/** @param {string} [memberId] */
export async function listMemberSessions(memberId) {
  return sideApi().listMemberSessions(memberId);
}
/** @param {string} id */
export async function getMemberSession(id) {
  return sideApi().getMemberSession(id);
}
/** @param {any} row */
export async function saveMemberSession(row) {
  return sideApi().saveMemberSession(row);
}
/** @param {string} memberId */
export async function deleteMemberSessions(memberId) {
  return sideApi().deleteMemberSessions(memberId);
}
/** @param {string} id */
export async function deleteMemberSession(id) {
  return sideApi().deleteMemberSession(id);
}

export async function loadPluginClientsMap() {
  return sideApi().loadPluginClientsMap();
}
/** @param {string} username @param {any} row */
export async function savePluginClient(username, row) {
  return sideApi().savePluginClient(username, row);
}
/** @param {string} username */
export async function deletePluginClient(username) {
  return sideApi().deletePluginClient(username);
}
/** @param {any} row */
export async function insertLoginEvent(row) {
  return sideApi().insertLoginEvent(row);
}
/** @param {number} limit @param {number} [offset] @param {object} [search] */
export async function listLoginEvents(limit, offset, search) {
  return sideApi().listLoginEvents(limit, offset, search);
}
/** 日志页分页要登录记录总数。 @param {object} [search] */
export async function countLoginEvents(search) {
  return sideApi().countLoginEvents(search);
}
/** @param {any} row */
export async function insertReportEvent(row) {
  return sideApi().insertReportEvent(row);
}
/** @param {number} limit @param {number} [offset] @param {object} [search] */
export async function listReportEvents(limit, offset, search) {
  return sideApi().listReportEvents(limit, offset, search);
}
/** 日志页分页要上报记录总数。 @param {object} [search] */
export async function countReportEvents(search) {
  return sideApi().countReportEvents(search);
}
/** @param {string} sinceIso */
export async function listReportHostsSince(sinceIso) {
  return sideApi().listReportHostsSince(sinceIso);
}
export async function listApplications() {
  return sideApi().listApplications();
}
/** @param {any} row */
export async function upsertApplication(row) {
  return sideApi().upsertApplication(row);
}
/** @param {string} token */
export async function getApplicationByToken(token) {
  return sideApi().getApplicationByToken(token);
}
/** @param {string} sinceIso */
export async function listSwitchApprovals(sinceIso) {
  return sideApi().listSwitchApprovals(sinceIso);
}
/** @param {any} row */
export async function saveSwitchApproval(row) {
  return sideApi().saveSwitchApproval(row);
}

/** 个人每轮对话用量，重复的 (使用人, 轮次) 忽略，顺带清掉窗口外的数据。 @param {any[]} rows @param {number} keepSinceMs */
export async function insertTurnUsage(rows, keepSinceMs) {
  return sideApi().insertTurnUsage(rows, keepSinceMs);
}

/** 取某人滚动窗口内的每轮用量。 @param {string} username @param {number} sinceMs */
export async function listTurnUsage(username, sinceMs) {
  return sideApi().listTurnUsage(username, sinceMs);
}

/** 取某个 Cursor 账号窗口内各使用人的轮次用量，新的在前。 @param {string} memberId @param {number} sinceMs */
export async function listTurnUsageForMember(memberId, sinceMs) {
  return sideApi().listTurnUsageForMember(memberId, sinceMs);
}

/** 取某段时间内所有人的轮次用量，供按日排行。 @param {number} startMs @param {number} endMs */
export async function listTurnUsageRange(startMs, endMs) {
  return sideApi().listTurnUsageRange(startMs, endMs);
}
/** @param {any} row */
export async function insertAppLog(row) {
  return sideApi().insertAppLog(row);
}
/** @param {string} sinceIso @param {number} [limit] */
export async function listAppLogsForHydrate(sinceIso, limit) {
  return sideApi().listAppLogsForHydrate(sinceIso, limit);
}
export async function listAppLogs(limit, actions, offset, hookCheck, search) {
  return sideApi().listAppLogs(limit, actions, offset, hookCheck, search);
}
/** 日志页分页要应用日志总数。 @param {string[]} [actions] @param {string} [hookCheck] @param {object} [search] */
export async function countAppLogs(actions, hookCheck, search) {
  return sideApi().countAppLogs(actions, hookCheck, search);
}
/** @param {number} [max] */
export async function pruneLoginEvents(max) {
  return sideApi().pruneLoginEvents(max);
}
/** @param {number} [max] */
export async function pruneReportEvents(max) {
  return sideApi().pruneReportEvents(max);
}
/** @param {number} [max] */
export async function pruneApplications(max) {
  return sideApi().pruneApplications(max);
}
/** @param {string} isoCutoff */
export async function pruneAppLogsBefore(isoCutoff) {
  return sideApi().pruneAppLogsBefore(isoCutoff);
}
/** @param {number} [max] */
export async function pruneSwitchLogs(max) {
  return sideApi().pruneSwitchLogs(max);
}
/** @param {string} isoCutoff */
export async function prunePresenceBefore(isoCutoff) {
  return sideApi().prunePresenceBefore(isoCutoff);
}

/** @returns {Promise<{ members: Member[] }>} */
async function readStore() {
  try {
    const raw = await readFile(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return { members: Array.isArray(parsed.members) ? parsed.members : [] };
  } catch (e) {
    if (e && e.code === 'ENOENT') return { members: [] };
    throw e;
  }
}

/**
 * @param {{ members: Member[] }} store
 */
async function writeStore(store) {
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(STORE_PATH, JSON.stringify(store, null, 2), 'utf8');
}

/**
 * @param {Member} m
 */
export function toPublicMember(m) {
  return {
    id: m.id,
    displayName: m.displayName,
    userId: m.userId,
    email: m.email ?? m.lastSnapshot?.email,
    hostname: m.hostname ?? null,
    addedBy: m.addedBy ?? null,
    assignedUsers: m.assignedUsers ?? [],
    source: normalizeMemberSource(m.source),
    skipExpiring: Boolean(m.skipExpiring),
    archived: Boolean(m.archived),
    tokenHint: maskToken(m.cookieValue),
    tokenExpiresAt: m.tokenExpiresAt ?? tokenExpiresAtIso(m.cookieValue),
    planName: m.planName ?? m.lastSnapshot?.plan?.planName ?? null,
    membershipType: m.membershipType ?? m.lastSnapshot?.plan?.membershipType ?? null,
    totalPercentUsed: m.totalPercentUsed ?? null,
    spendToday: m.spendToday ?? null,
    spendYesterday: m.spendYesterday ?? null,
    spendLast30: m.spendLast30 ?? null,
    hardLimit: m.hardLimit ?? null,
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
    lastSnapshot: m.lastSnapshot ?? null,
    lastError: m.lastError ?? null,
    lastSyncedAt: m.lastSyncedAt ?? null,
    usagePercentHistory: m.usagePercentHistory ?? [],
  };
}

export async function listMembers() {
  const store = await readStore();
  return store.members.map(toPublicMember);
}

/**
 * @param {{ displayName: string, sessionToken: string, hostname?: string, refreshToken?: string | null, addedBy?: string | null }} input
 */
export async function addMember(input) {
  const displayName = String(input.displayName || '').trim();
  if (!displayName) throw new Error('请填写成员显示名');

  const session = sessionFromCookie(input.sessionToken);
  if (!session) throw new Error('会话 Token 无效，请粘贴 WorkosCursorSessionToken');

  const store = await readStore();
  const existing = store.members.find((m) => m.userId === session.userId);
  if (existing) {
    // 归档号重新录入视为恢复，避免再占一条重复名册
    if (existing.archived) {
      await updateMember(existing.id, {
        displayName,
        sessionToken: input.sessionToken,
        refreshToken: input.refreshToken,
      });
      return setMemberArchived(existing.id, false);
    }
    throw new Error(`该账号已在名册中（${session.userId}）`);
  }

  const now = new Date().toISOString();
  /** @type {Member} */
  const member = {
    id: randomUUID(),
    displayName,
    cookieValue: session.cookieValue,
    refreshToken: normalizeRefreshToken(input.refreshToken),
    userId: session.userId,
    hostname: input.hostname ? String(input.hostname).trim() : null,
    addedBy: input.addedBy ? String(input.addedBy).trim() : null,
    source: MEMBER_SOURCE_MANUAL,
    tokenExpiresAt: tokenExpiresAtFromCookie(session.cookieValue),
    createdAt: now,
    updatedAt: now,
    lastSnapshot: null,
    lastError: null,
    lastSyncedAt: null,
  };
  store.members.push(member);
  await writeStore(store);
  return toPublicMember(member);
}

/**
 * @param {string} id
 * @param {{ displayName?: string, sessionToken?: string, hostname?: string, skipExpiring?: boolean, refreshToken?: string | null }} patch
 */
export async function updateMember(id, patch) {
  const store = await readStore();
  const idx = store.members.findIndex((m) => m.id === id);
  if (idx < 0) throw new Error('成员不存在');

  const member = store.members[idx];
  const cookieBefore = member.cookieValue;
  if (patch.displayName != null) {
    const name = String(patch.displayName).trim();
    if (!name) throw new Error('显示名不能为空');
    member.displayName = name;
  }
  if (patch.sessionToken != null && String(patch.sessionToken).trim()) {
    const session = sessionFromCookie(patch.sessionToken);
    if (!session) throw new Error('会话 Token 无效');
    if (store.members.some((m) => m.id !== id && m.userId === session.userId)) {
      throw new Error('该账号已绑定其他成员');
    }
    member.cookieValue = session.cookieValue;
    member.userId = session.userId;
    member.tokenExpiresAt = tokenExpiresAtFromCookie(session.cookieValue);
  }
  if (patch.hostname != null) {
    member.hostname = String(patch.hostname).trim() || null;
  }
  if (patch.skipExpiring != null) {
    member.skipExpiring = Boolean(patch.skipExpiring);
  }
  if (patch.refreshToken !== undefined || member.cookieValue !== cookieBefore) {
    member.refreshToken = resolveStoredRefreshToken(patch.refreshToken, {
      cookieChanged: member.cookieValue !== cookieBefore,
      previous: member.refreshToken,
    });
  }
  // 只有网页改 Token 才升为人工号；改显示名不应把插件上报号标成「人工」
  if (patch.sessionToken != null && String(patch.sessionToken).trim()) {
    member.source = MEMBER_SOURCE_MANUAL;
    // 新票已写入，旧会话错误不能再挡展示和自动刷新
    member.lastError = null;
  }
  member.updatedAt = new Date().toISOString();
  store.members[idx] = member;
  await writeStore(store);
  return toPublicMember(member);
}

/** 只补空的录入人，已有值不改。 */
export async function fillMemberAddedBy(id, addedBy) {
  const name = String(addedBy || '').trim();
  if (!name) return false;
  const store = await readStore();
  const member = store.members.find((m) => m.id === id);
  if (!member || String(member.addedBy || '').trim()) return false;
  member.addedBy = name;
  await writeStore(store);
  return true;
}

/** 整体覆盖指定使用人；空数组即取消指定。 @param {string} id @param {string[]} usernames */
export async function setMemberAssignedUsers(id, usernames) {
  const store = await readStore();
  const member = store.members.find((m) => m.id === id);
  if (!member) throw new Error('成员不存在');
  member.assignedUsers = usernames;
  await writeStore(store);
}

/** @param {string} id @param {boolean} archived */
export async function setMemberArchived(id, archived) {
  const store = await readStore();
  const member = store.members.find((m) => m.id === id);
  if (!member) throw new Error('成员不存在');
  member.archived = Boolean(archived);
  member.updatedAt = new Date().toISOString();
  await writeStore(store);
  return toPublicMember(member);
}

/**
 * 只写套餐探测结果，不改用量快照里的额度。
 * @param {string} id
 * @param {{ planName?: string | null, membershipType?: string | null, error?: string | null }} result
 */
export async function savePlanProbe(id, result) {
  const store = await readStore();
  const member = store.members.find((m) => m.id === id);
  if (!member) return;
  const now = new Date().toISOString();
  if (result.error) {
    member.lastError = result.error;
    member.lastSyncedAt = now;
  } else {
    member.planName = result.planName ?? member.planName ?? null;
    member.membershipType = result.membershipType ?? member.membershipType ?? null;
    if (member.lastSnapshot) {
      member.lastSnapshot = {
        ...member.lastSnapshot,
        plan: {
          ...(member.lastSnapshot.plan || {}),
          planName: result.planName ?? member.lastSnapshot.plan?.planName ?? null,
          membershipType:
            result.membershipType ?? member.lastSnapshot.plan?.membershipType ?? null,
        },
      };
    }
    member.lastError = null;
    member.lastSyncedAt = now;
  }
  member.updatedAt = now;
  await writeStore(store);
  return toPublicMember(member);
}

/** @param {string} id */
export async function deleteMember(id) {
  const store = await readStore();
  const next = store.members.filter((m) => m.id !== id);
  if (next.length === store.members.length) throw new Error('成员不存在');
  store.members = next;
  await writeStore(store);
  const cycles = await readBillingCycles();
  await writeBillingCycles(cycles.filter((r) => r.memberId !== id));
  await sideApi().deleteMemberSessions(id);
}

/** file 驱动不持久化用量事件；接口保留以免门面报错。 */
export async function upsertUsageEvents() {
  return { upserted: 0 };
}

/** @returns {Promise<Array<{ model: string, tokens: number, accounts: number, requests: number }>>} */
export async function aggregateUsageModelsInRange() {
  return [];
}

/** @returns {Promise<Array<{ memberId: string, tokens: number, requests: number }>>} */
export async function aggregateUsageModelAccountsInRange() {
  return [];
}

/** file 驱动不落用量事件，无从判断 Grok Bot。 @returns {Promise<Array<{ memberId: string, lastMs: number }>>} */
export async function listGrokBotMembersSince() {
  return [];
}

/** @returns {Promise<number | null>} */
export async function getUsageEventsWatermark() {
  return null;
}

/** @returns {Promise<{ count: number, syncedAt: string | null, catchupAt: string | null }>} */
export async function getUsageEventsMeta() {
  return { count: 0, syncedAt: null, catchupAt: null };
}

/** 文件存储不落用量事件。 */
export async function markUsageEventsCatchup() {}

/**
 * @param {string} _memberId
 * @param {{ days?: number, page?: number, pageSize?: number }} [opts]
 */
export async function listUsageEvents(_memberId, opts = {}) {
  const days = Math.min(90, Math.max(1, Number(opts.days) || 7));
  const page = Math.max(1, Number(opts.page) || 1);
  const pageSize = Math.min(100, Math.max(10, Number(opts.pageSize) || 50));
  return {
    days,
    page,
    pageSize,
    total: 0,
    totalTokens: 0,
    hasNext: false,
    events: [],
    models: [],
    syncedAt: null,
  };
}

/** 文件存储不落用量事件。 */
export async function listUsageEventsInRange() {
  return [];
}

/** 文件存储不落用量事件。 */
export async function summarizeUsageEventsInRange() {
  return {
    requestCount: 0,
    billedDollars: 0,
    tokenValueDollars: 0,
    totalTokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    topModels: [],
    spendTokens: 0,
    spendDollars: 0,
  };
}

/** 文件存储不落用量事件。 */
export async function aggregateMemberSpendDays() {
  return { dayRows: [], todayModelRows: [] };
}

/** 文件存储不落用量事件。 */
export async function aggregateUsageHoursInRange() {
  return [];
}

/** 文件存储不落用量事件。 */
export async function summarizeTeamUsageEventsInRange() {
  return { ...(await summarizeUsageEventsInRange()), accounts: 0 };
}

/** 文件存储不落用量事件。 */
export async function aggregateTeamUsageHoursInRange() {
  return [];
}

/** @param {string} id */
export async function getMemberInternal(id) {
  const store = await readStore();
  return store.members.find((m) => m.id === id) ?? null;
}

/** @param {string} userId */
export async function findMemberByUserId(userId) {
  const uid = String(userId || '').trim();
  if (!uid) return null;
  const store = await readStore();
  return store.members.find((m) => m.userId === uid) ?? null;
}

export async function getAllMembersInternal() {
  const store = await readStore();
  return store.members;
}

/**
 * @param {string} id
 * @param {{ snapshot?: object | null, error?: string | null, transient?: boolean }} result
 */
export async function saveSyncResult(id, result) {
  const store = await readStore();
  const idx = store.members.findIndex((m) => m.id === id);
  if (idx < 0) return;
  const member = store.members[idx];
  const prevMember = { ...member, lastSnapshot: member.lastSnapshot, usagePercentHistory: member.usagePercentHistory };
  const now = new Date().toISOString();
  if (result.snapshot) {
    carryCycleHistory(member.lastSnapshot, result.snapshot);
    const pulled = pulledColumnsFromSnapshot(result.snapshot);
    member.lastSnapshot = result.snapshot;
    member.email = pulled.email ?? member.email;
    member.planName = pulled.planName;
    member.membershipType = pulled.membershipType;
    member.totalPercentUsed = pulled.totalPercentUsed;
    member.spendToday = pulled.spendToday;
    member.spendYesterday = pulled.spendYesterday;
    member.spendLast30 = pulled.spendLast30;
    member.hardLimit = pulled.hardLimit;
    // 同步时覆写「今天」累计%，凌晨归档再盖写昨天收盘值。
    member.usagePercentHistory = recordSyncPercents(
      member.usagePercentHistory,
      result.snapshot,
    );
    member.tokenExpiresAt = tokenExpiresAtFromCookie(member.cookieValue);
    member.lastError = null;
    member.lastSyncedAt = result.snapshot.syncedAt || now;
  } else if (result.transient && member.lastSnapshot) {
    // 短暂网络失败：保留上次成功数据，不写红条；lastSyncedAt 不动以便扫描再刷
    member.lastError = null;
  } else {
    member.lastError = result.error ?? '同步失败';
    // 尚无成功快照时不推进 lastSyncedAt，便于按到期逻辑尽快重试。
    if (member.lastSnapshot) member.lastSyncedAt = now;
  }
  member.updatedAt = now;
  store.members[idx] = member;
  await writeStore(store);
  if (result.snapshot) {
    try {
      const { persistMemberBillingCycle } = await import('./member-billing-cycles.js');
      await persistMemberBillingCycle(id, prevMember, result.snapshot, member.usagePercentHistory);
    } catch (e) {
      console.warn('[billing-cycles] 落库失败', id, e?.message || e);
      const { writeAppLog } = await import('./app-log.js');
      await writeAppLog('账单周期', {
        步骤: '落库失败',
        账号: id,
        错误: e?.message || String(e),
      }).catch(() => {});
    }
  }
  return toPublicMember(member);
}

/**
 * 写入按日额度%历史（凌晨归档用）。
 * @param {string} id
 * @param {Array<{ date: string, total?: number | null, auto?: number | null, api?: number | null }>} history
 */
export async function setUsagePercentHistory(id, history) {
  const store = await readStore();
  const idx = store.members.findIndex((m) => m.id === id);
  if (idx < 0) return;
  store.members[idx].usagePercentHistory = history || [];
  store.members[idx].updatedAt = new Date().toISOString();
  await writeStore(store);
}

/**
 * 写入上个账单周期汇总；周期已结束数据不再变，存一次后详情页直接读库。
 * 不推进 updatedAt：这是缓存，不算账号资料变更。
 * @param {string} id
 * @param {object} summary
 */
export async function setPrevCycleSummary(id, summary) {
  const store = await readStore();
  const member = store.members.find((m) => m.id === id);
  if (!member) return;
  member.prevCycleSummary = summary;
  await writeStore(store);
}

/** @returns {Promise<import('./member-billing-cycles.js').BillingCycleRow[]>} */
async function readBillingCycles() {
  try {
    const raw = await readFile(BILLING_CYCLES_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    if (e && e.code === 'ENOENT') return [];
    throw e;
  }
}

/** @param {import('./member-billing-cycles.js').BillingCycleRow[]} rows */
async function writeBillingCycles(rows) {
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(BILLING_CYCLES_PATH, JSON.stringify(rows, null, 2), 'utf8');
}

/**
 * @param {import('./member-billing-cycles.js').BillingCycleRow} row
 */
export async function upsertBillingCycle(row) {
  if (!row?.memberId || !row?.startIso) return;
  const rows = await readBillingCycles();
  const now = row.updatedAt || new Date().toISOString();
  if (row.status === 'current') {
    for (const r of rows) {
      if (r.memberId === row.memberId && r.status === 'current' && r.startIso !== row.startIso) {
        r.status = 'closed';
        r.updatedAt = now;
      }
    }
  }
  const idx = rows.findIndex((r) => r.memberId === row.memberId && r.startIso === row.startIso);
  const next = {
    ...row,
    source: 'billing',
    totals: row.totals ?? (idx >= 0 ? rows[idx].totals : null),
    models: row.models ?? (idx >= 0 ? rows[idx].models : null),
    closedAt: row.closedAt ?? (idx >= 0 ? rows[idx].closedAt : null),
    storedAt: row.storedAt || (idx >= 0 ? rows[idx].storedAt : now),
    updatedAt: now,
  };
  if (idx >= 0) rows[idx] = next;
  else rows.push(next);
  await writeBillingCycles(rows);
}

/**
 * @param {string} memberId
 * @param {import('./member-billing-cycles.js').BillingCycleRow} row
 */
export async function closeBillingCycle(memberId, row) {
  await upsertBillingCycle({
    ...row,
    memberId,
    status: 'closed',
    closedAt: row.closedAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
}

/** @param {string} memberId */
export async function getCurrentBillingCycle(memberId) {
  const rows = await readBillingCycles();
  return (
    rows
      .filter((r) => r.memberId === memberId && r.status === 'current')
      .sort((a, b) => String(b.startIso).localeCompare(String(a.startIso)))[0] || null
  );
}

/**
 * @param {string} memberId
 * @param {{ limit?: number, offset?: number }} [opts]
 */
export async function listBillingCycles(memberId, opts = {}) {
  const limit = Math.max(1, Math.min(100, Number(opts.limit) || 20));
  const offset = Math.max(0, Number(opts.offset) || 0);
  const rows = await readBillingCycles();
  return rows
    .filter((r) => r.memberId === memberId)
    .sort((a, b) => String(b.startIso).localeCompare(String(a.startIso)))
    .slice(offset, offset + limit);
}

/** @param {string} memberId */
export async function getLatestClosedBillingCycle(memberId) {
  const rows = await listBillingCycles(memberId, { limit: 50 });
  return rows.find((r) => r.status === 'closed') || null;
}

/**
 * @typedef {{
 *   username: string,
 *   passwordHash: string,
 *   salt: string,
 *   createdAt: string,
 *   mustChangePassword: boolean,
 * }} ConsoleAdmin
 */

/**
 * @typedef {{
 *   username: string,
 *   passwordHash: string,
 *   salt: string,
 *   role: 'admin' | 'user',
 *   createdAt: string,
 *   mustChangePassword: boolean,
 *   disabled: boolean,
 *   pending: boolean,
 *   alias: string,
 *   guideCompleted: boolean,
 *   guideSeen: string[],
 *   passwordResetPending: boolean,
 *   pendingPasswordHash: string,
 *   pendingSalt: string,
 * }} ConsoleUserRow
 */

/**
 * @typedef {{
 *   id: string,
 *   createdAt: string,
 *   operatorUsername: string,
 *   memberId?: string | null,
 *   memberDisplayName?: string | null,
 *   memberEmail?: string | null,
 *   memberUserId?: string | null,
 *   hostname?: string | null,
 *   clientIp?: string | null,
 *   usageTotalPercent?: number | null,
 *   status: string,
 *   error?: string | null,
 *   ticketId?: string | null,
 *   claimedAt?: string | null,
 *   finishedAt?: string | null,
 * }} SwitchLogRow
 */

const SWITCH_LOGS_PATH = path.join(DATA_DIR, 'switch-logs.json');

/**
 * @returns {Promise<{ users: ConsoleUserRow[], admin?: ConsoleAdmin }>}
 */
async function readUsersFile() {
  try {
    const raw = await readFile(USERS_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    /** @type {ConsoleUserRow[]} */
    let users = Array.isArray(parsed.users) ? parsed.users : [];
    // 遗留 { admin } → 迁入 users
    if (!users.length && parsed.admin && typeof parsed.admin === 'object') {
      users = [
        {
          username: 'admin',
          salt: String(parsed.admin.salt || ''),
          passwordHash: String(parsed.admin.passwordHash || ''),
          role: 'admin',
          createdAt: String(parsed.admin.createdAt || new Date().toISOString()),
          mustChangePassword: Boolean(parsed.admin.mustChangePassword),
          disabled: false,
          pending: false,
        },
      ];
    }
    // 旧 JSON 无 pending 时按已通过处理
    users = users.map((u) => ({
      ...u,
      pending: Boolean(u.pending),
      alias: String(u.alias || ''),
      guideCompleted: Boolean(u.guideCompleted),
      guideSeen: Array.isArray(u.guideSeen) ? u.guideSeen.map((s) => String(s)) : [],
      passwordResetPending: Boolean(u.passwordResetPending),
      pendingPasswordHash: String(u.pendingPasswordHash || ''),
      pendingSalt: String(u.pendingSalt || ''),
    }));
    return { users, admin: parsed.admin };
  } catch (e) {
    if (e && e.code === 'ENOENT') return { users: [] };
    throw e;
  }
}

/**
 * @param {ConsoleUserRow[]} users
 */
async function writeUsersFile(users) {
  await mkdir(DATA_DIR, { recursive: true });
  const admin = users.find((u) => u.username === 'admin');
  const payload = {
    users,
    admin: admin
      ? {
          salt: admin.salt,
          passwordHash: admin.passwordHash,
          createdAt: admin.createdAt,
          mustChangePassword: admin.mustChangePassword,
        }
      : undefined,
  };
  await writeFile(USERS_PATH, JSON.stringify(payload, null, 2), 'utf8');
}

/** @returns {Promise<ConsoleUserRow[]>} */
export async function listConsoleUsers() {
  const { users } = await readUsersFile();
  return users;
}

/** @param {string} username */
export async function getConsoleUser(username) {
  const { users } = await readUsersFile();
  return users.find((u) => u.username === String(username || '')) ?? null;
}

/** @param {ConsoleUserRow} user */
export async function createConsoleUser(user) {
  const { users } = await readUsersFile();
  if (users.some((u) => u.username === user.username)) throw new Error('用户名已存在');
  users.push(user);
  await writeUsersFile(users);
}

/** @param {ConsoleUserRow} user */
export async function saveConsoleUser(user) {
  const { users } = await readUsersFile();
  const idx = users.findIndex((u) => u.username === user.username);
  if (idx >= 0) users[idx] = user;
  else users.push(user);
  await writeUsersFile(users);
}

/** @param {string} username */
export async function deleteConsoleUser(username) {
  const name = String(username || '');
  if (name === 'admin') throw new Error('不能删除 admin');
  const { users } = await readUsersFile();
  const next = users.filter((u) => u.username !== name);
  if (next.length === users.length) throw new Error('用户不存在');
  await writeUsersFile(next);
}

/** @returns {Promise<SwitchLogRow[]>} */
async function readSwitchLogs() {
  try {
    const raw = await readFile(SWITCH_LOGS_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed.logs) ? parsed.logs : [];
  } catch (e) {
    if (e && e.code === 'ENOENT') return [];
    throw e;
  }
}

/** @param {SwitchLogRow[]} logs */
async function writeSwitchLogs(logs) {
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(SWITCH_LOGS_PATH, JSON.stringify({ logs }, null, 2), 'utf8');
}

/** @param {Omit<SwitchLogRow, 'createdAt'> & { createdAt?: string }} log */
export async function insertSwitchLog(log) {
  const logs = await readSwitchLogs();
  /** @type {SwitchLogRow} */
  const row = {
    id: log.id,
    createdAt: log.createdAt || new Date().toISOString(),
    operatorUsername: log.operatorUsername,
    memberId: log.memberId ?? null,
    memberDisplayName: log.memberDisplayName ?? null,
    memberEmail: log.memberEmail ?? null,
    memberUserId: log.memberUserId ?? null,
    hostname: log.hostname ?? null,
    clientIp: log.clientIp ?? null,
    usageTotalPercent: log.usageTotalPercent ?? null,
    status: log.status,
    error: log.error ?? null,
    ticketId: log.ticketId ?? null,
    claimedAt: log.claimedAt ?? null,
    finishedAt: log.finishedAt ?? null,
  };
  logs.unshift(row);
  await writeSwitchLogs(logs.slice(0, 1000));
  return row;
}

/**
 * @param {string} id
 * @param {Partial<Pick<SwitchLogRow, 'status' | 'error' | 'hostname' | 'claimedAt' | 'finishedAt'>>} patch
 */
export async function updateSwitchLog(id, patch) {
  const logs = await readSwitchLogs();
  const idx = logs.findIndex((l) => l.id === id);
  if (idx < 0) throw new Error('切换记录不存在');
  const before = logs[idx];
  logs[idx] = {
    ...before,
    status: patch.status ?? before.status,
    error: patch.error !== undefined ? patch.error : before.error,
    hostname: patch.hostname !== undefined ? patch.hostname : before.hostname,
    claimedAt: patch.claimedAt !== undefined ? patch.claimedAt : before.claimedAt,
    finishedAt: patch.finishedAt !== undefined ? patch.finishedAt : before.finishedAt,
  };
  await writeSwitchLogs(logs);
  return logs[idx];
}

/** 管理员删除某账号某台设备的近期使用记录（上报 + 切换），让它不再占设备名额。 */
export async function deleteHostActivitySince(memberId, hostname, sinceIso) {
  const host = String(hostname).toLowerCase();
  const sinceMs = Date.parse(sinceIso);
  const logs = await readSwitchLogs();
  await writeSwitchLogs(
    logs.filter(
      (l) =>
        !(
          l.memberId === memberId &&
          String(l.hostname || '').toLowerCase() === host &&
          Date.parse(l.createdAt) >= sinceMs
        ),
    ),
  );
  await sideApi().deleteReportEventsForHost(memberId, hostname, sinceIso);
}

/** 文件切换记录按操作者和主机收窄，分页才能和总数对上。 */
function filterFileSwitchLogs(logs, search) {
  return logs.filter((log) =>
    fileRowMatchesSearch(log, search, [
      'operatorUsername',
      'hostname',
      'memberDisplayName',
      'memberEmail',
      'clientIp',
    ]),
  );
}

/** @param {{ limit?: number, offset?: number, search?: object }} [opts] */
export async function listSwitchLogs(opts = {}) {
  const limit = Math.min(500, Math.max(1, Number(opts.limit) || 100));
  const offset = Math.max(0, Number(opts.offset) || 0);
  const logs = filterFileSwitchLogs(await readSwitchLogs(), opts.search);
  return logs.slice(offset, offset + limit);
}

/** 日志页分页要切换记录总数。 @param {object} [search] */
export async function countSwitchLogs(search = null) {
  return filterFileSwitchLogs(await readSwitchLogs(), search).length;
}

/**
 * 分页后本页看不到更新的切换，要单独找出同账号下一次切入。
 * @param {string} memberId
 * @param {string} afterIso
 */
export async function findNextSwitchLog(memberId, afterIso) {
  const id = String(memberId || '');
  const afterMs = Date.parse(afterIso);
  if (!id || !Number.isFinite(afterMs)) return null;
  let best = null;
  for (const log of await readSwitchLogs()) {
    if (log.memberId !== id || log.usageTotalPercent == null) continue;
    const at = Date.parse(log.createdAt);
    if (!Number.isFinite(at) || at <= afterMs) continue;
    if (!best || at < Date.parse(best.createdAt)) best = log;
  }
  return best;
}

/** @param {string} id */
export async function getSwitchLog(id) {
  const logs = await readSwitchLogs();
  return logs.find((l) => l.id === id) ?? null;
}

const PRESENCE_PATH = path.join(DATA_DIR, 'account-presence.json');

/** 遗留 file 驱动仍用 JSON，与 sqlite/pg 的表形态对齐。 */
export async function loadAccountPresenceMap() {
  try {
    const parsed = JSON.parse(await readFile(PRESENCE_PATH, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (e) {
    if (e && e.code === 'ENOENT') return {};
    throw e;
  }
}

/** @param {Record<string, any>} map */
export async function saveAccountPresenceMap(map) {
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(PRESENCE_PATH, JSON.stringify(map || {}, null, 2) + '\n', 'utf8');
}

/** @param {string} key @param {any} row */
export async function upsertAccountPresence(key, row) {
  const hostnameKey = String(key || '').trim().toLowerCase();
  if (!hostnameKey || !row?.memberId) return;
  const map = await loadAccountPresenceMap();
  map[hostnameKey] = row;
  await saveAccountPresenceMap(map);
}

/** @param {string} key */
export async function deleteAccountPresence(key) {
  const hostnameKey = String(key || '').trim().toLowerCase();
  if (!hostnameKey) return;
  const map = await loadAccountPresenceMap();
  delete map[hostnameKey];
  await saveAccountPresenceMap(map);
}

/** @param {string} memberId */
export async function deleteAccountPresenceByMember(memberId) {
  const id = String(memberId || '').trim();
  if (!id) return;
  const map = await loadAccountPresenceMap();
  for (const [key, row] of Object.entries(map)) {
    if (row?.memberId === id) delete map[key];
  }
  await saveAccountPresenceMap(map);
}
