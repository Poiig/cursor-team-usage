/**
 * 存储门面：默认本地 SQLite；可切 postgres；file 为遗留 JSON。
 * 控制台账号与名册走同一驱动，避免密码与成员分属两套文件。
 */

import { getStoreDriver } from './config.js';

/** @type {any} */
let backend = null;

/** 启动时调用一次：选驱动并建表 / 打开库。 */
export async function initStore() {
  const driver = getStoreDriver();
  if (driver === 'postgres') {
    backend = await import('./store-pg.js');
  } else if (driver === 'file') {
    backend = await import('./store-file.js');
  } else {
    backend = await import('./store-sqlite.js');
  }
  await backend.init();
  return driver;
}

function api() {
  if (!backend) throw new Error('存储尚未初始化，请先 await initStore()');
  return backend;
}

/** @param {any} m */
export function toPublicMember(m) {
  return api().toPublicMember(m);
}

export async function listMembers() {
  return api().listMembers();
}

/** @param {{ displayName: string, sessionToken: string, refreshToken?: string | null, addedBy?: string | null }} input */
export async function addMember(input) {
  return api().addMember(input);
}

/** @param {string} id @param {string} addedBy */
export async function fillMemberAddedBy(id, addedBy) {
  return api().fillMemberAddedBy(id, addedBy);
}

/** @param {string} id @param {string[]} usernames */
export async function setMemberAssignedUsers(id, usernames) {
  return api().setMemberAssignedUsers(id, usernames);
}

/** @param {string} id @param {boolean} archived */
export async function setMemberArchived(id, archived) {
  return api().setMemberArchived(id, archived);
}

/**
 * @param {string} id
 * @param {{ planName?: string | null, membershipType?: string | null, error?: string | null }} result
 */
export async function savePlanProbe(id, result) {
  return api().savePlanProbe(id, result);
}

/**
 * @param {string} id
 * @param {{ displayName?: string, sessionToken?: string, hostname?: string, skipExpiring?: boolean, refreshToken?: string | null }} patch
 */
export async function updateMember(id, patch) {
  return api().updateMember(id, patch);
}

/** @param {string} id */
export async function deleteMember(id) {
  return api().deleteMember(id);
}

/** @param {string} id */
export async function getMemberInternal(id) {
  return api().getMemberInternal(id);
}

/** @param {string} userId */
export async function findMemberByUserId(userId) {
  return api().findMemberByUserId(userId);
}

export async function getAllMembersInternal() {
  return api().getAllMembersInternal();
}

/**
 * @param {string} id
 * @param {{ snapshot?: object | null, error?: string | null, transient?: boolean }} result
 */
export async function saveSyncResult(id, result) {
  return api().saveSyncResult(id, result);
}

/**
 * @param {string} id
 * @param {Array<{ date: string, total?: number | null, auto?: number | null, api?: number | null }>} history
 */
export async function setUsagePercentHistory(id, history) {
  return api().setUsagePercentHistory(id, history);
}

/**
 * @param {string} id
 * @param {object} summary
 */
export async function setPrevCycleSummary(id, summary) {
  return api().setPrevCycleSummary(id, summary);
}

/** @param {import('./member-billing-cycles.js').BillingCycleRow} row */
export async function upsertBillingCycle(row) {
  return api().upsertBillingCycle(row);
}

/**
 * @param {string} memberId
 * @param {import('./member-billing-cycles.js').BillingCycleRow} row
 */
export async function closeBillingCycle(memberId, row) {
  return api().closeBillingCycle(memberId, row);
}

/** @param {string} memberId */
export async function getCurrentBillingCycle(memberId) {
  return api().getCurrentBillingCycle(memberId);
}

/**
 * @param {string} memberId
 * @param {{ limit?: number, offset?: number }} [opts]
 */
export async function listBillingCycles(memberId, opts = {}) {
  return api().listBillingCycles(memberId, opts);
}

/** @param {string} memberId */
export async function getLatestClosedBillingCycle(memberId) {
  return api().getLatestClosedBillingCycle(memberId);
}

export async function listConsoleUsers() {
  return api().listConsoleUsers();
}

/** @param {string} username */
export async function getConsoleUser(username) {
  return api().getConsoleUser(username);
}

/** @param {any} user */
export async function createConsoleUser(user) {
  return api().createConsoleUser(user);
}

/** @param {any} user */
export async function saveConsoleUser(user) {
  return api().saveConsoleUser(user);
}

/** @param {string} username */
export async function deleteConsoleUser(username) {
  return api().deleteConsoleUser(username);
}

/** @param {any} log */
export async function insertSwitchLog(log) {
  return api().insertSwitchLog(log);
}

/**
 * @param {string} id
 * @param {any} patch
 */
export async function updateSwitchLog(id, patch) {
  return api().updateSwitchLog(id, patch);
}

/** 管理员删除某账号某台设备的近期使用记录（上报 + 切换），让它不再占设备名额。 */
export async function deleteHostActivitySince(memberId, hostname, sinceIso) {
  return api().deleteHostActivitySince(memberId, hostname, sinceIso);
}

/** @param {{ limit?: number, offset?: number }} [opts] */
export async function listSwitchLogs(opts) {
  return api().listSwitchLogs(opts);
}

/** 日志页分页要切换记录总数。 @param {object} [search] */
export async function countSwitchLogs(search) {
  return api().countSwitchLogs(search);
}

/**
 * 分页后找出同账号下一次切入，用来算「切换后新增」。
 * @param {string} memberId
 * @param {string} afterIso
 */
export async function findNextSwitchLog(memberId, afterIso) {
  return api().findNextSwitchLog(memberId, afterIso);
}

/** @param {string} id */
export async function getSwitchLog(id) {
  return api().getSwitchLog(id);
}

/**
 * @param {string} memberId
 * @param {any[]} events
 */
export async function upsertUsageEvents(memberId, events) {
  return api().upsertUsageEvents(memberId, events);
}

/** @param {string} memberId */
export async function getUsageEventsWatermark(memberId) {
  return api().getUsageEventsWatermark(memberId);
}

/** @param {string} memberId */
export async function getUsageEventsMeta(memberId) {
  return api().getUsageEventsMeta(memberId);
}

/** @param {string} memberId */
export async function markUsageEventsCatchup(memberId) {
  return api().markUsageEventsCatchup(memberId);
}

/**
 * @param {string} memberId
 * @param {{ days?: number, model?: string, page?: number, pageSize?: number, nowMs?: number }} [opts]
 */
export async function listUsageEvents(memberId, opts) {
  return api().listUsageEvents(memberId, opts);
}

/** @param {string} memberId @param {number} startMs @param {number} endMs */
export async function listUsageEventsInRange(memberId, startMs, endMs) {
  return api().listUsageEventsInRange(memberId, startMs, endMs);
}

/** @param {string} memberId @param {number} startMs @param {number} endMs */
export async function summarizeUsageEventsInRange(memberId, startMs, endMs) {
  return api().summarizeUsageEventsInRange(memberId, startMs, endMs);
}

/**
 * @param {string} memberId
 * @param {number} last30Start
 * @param {number} endMs
 * @param {number} todayStart
 */
export async function aggregateMemberSpendDays(memberId, last30Start, endMs, todayStart) {
  return api().aggregateMemberSpendDays(memberId, last30Start, endMs, todayStart);
}

/** @param {string} memberId @param {number} startMs @param {number} endMs */
export async function aggregateUsageHoursInRange(memberId, startMs, endMs) {
  return api().aggregateUsageHoursInRange(memberId, startMs, endMs);
}

/** @param {number} startMs @param {number} endMs @param {string[]} [excludeMemberIds] */
export async function summarizeTeamUsageEventsInRange(startMs, endMs, excludeMemberIds) {
  return api().summarizeTeamUsageEventsInRange(startMs, endMs, excludeMemberIds);
}

/** @param {number} startMs @param {number} endMs @param {string[]} [excludeMemberIds] */
export async function aggregateTeamUsageHoursInRange(startMs, endMs, excludeMemberIds) {
  return api().aggregateTeamUsageHoursInRange(startMs, endMs, excludeMemberIds);
}

/** @param {number} startMs @param {number} endMs @param {string[]} [excludeMemberIds] */
export async function aggregateUsageModelsInRange(startMs, endMs, excludeMemberIds) {
  return api().aggregateUsageModelsInRange(startMs, endMs, excludeMemberIds);
}

/** @param {string} model @param {number} startMs @param {number} endMs @param {string[]} [excludeMemberIds] */
export async function aggregateUsageModelAccountsInRange(model, startMs, endMs, excludeMemberIds) {
  return api().aggregateUsageModelAccountsInRange(model, startMs, endMs, excludeMemberIds);
}

/** 某时刻起有 Grok Bot 用量的账号及最近一次时间（毫秒）。 @param {number} sinceMs */
export async function listGrokBotMembersSince(sinceMs) {
  return api().listGrokBotMembersSince(sinceMs);
}

/** 账号使用人席位（按主机）。 */
export async function loadAccountPresenceMap() {
  return api().loadAccountPresenceMap();
}

/** @param {Record<string, any>} map */
export async function saveAccountPresenceMap(map) {
  return api().saveAccountPresenceMap(map);
}

/** @param {string} key @param {any} row */
export async function upsertAccountPresence(key, row) {
  return api().upsertAccountPresence(key, row);
}

/** @param {string} key */
export async function deleteAccountPresence(key) {
  return api().deleteAccountPresence(key);
}

/** @param {string} memberId */
export async function deleteAccountPresenceByMember(memberId) {
  return api().deleteAccountPresenceByMember(memberId);
}

export async function loadPluginClientsMap() {
  return api().loadPluginClientsMap();
}

/** @param {string} username @param {any} row */
export async function savePluginClient(username, row) {
  return api().savePluginClient(username, row);
}

/** @param {string} username */
export async function deletePluginClient(username) {
  return api().deletePluginClient(username);
}

/** @param {any} row */
export async function insertLoginEvent(row) {
  return api().insertLoginEvent(row);
}

/** @param {number} limit @param {number} [offset] @param {object} [search] */
export async function listStoredLoginEvents(limit, offset, search) {
  return api().listLoginEvents(limit, offset, search);
}

/** 日志页分页要登录记录总数。 @param {object} [search] */
export async function countStoredLoginEvents(search) {
  return api().countLoginEvents(search);
}

/** @param {any} row */
export async function insertReportEvent(row) {
  return api().insertReportEvent(row);
}

/** @param {number} limit @param {number} [offset] @param {object} [search] */
export async function listStoredReportEvents(limit, offset, search) {
  return api().listReportEvents(limit, offset, search);
}

/** 日志页分页要上报记录总数。 @param {object} [search] */
export async function countStoredReportEvents(search) {
  return api().countReportEvents(search);
}

/** 某时刻起成功上报过的 (账号, 主机, 使用人) 去重行，用于统计账号 24 小时内的电脑数。 @param {string} sinceIso */
export async function listReportHostsSince(sinceIso) {
  return api().listReportHostsSince(sinceIso);
}

export async function listStoredApplications() {
  return api().listApplications();
}

/** @param {any} row */
export async function upsertApplication(row) {
  return api().upsertApplication(row);
}

/** @param {string} token */
export async function getApplicationByToken(token) {
  return api().getApplicationByToken(token);
}

/** 某时刻起发起的账号使用审批，新的在前。 @param {string} sinceIso */
export async function listSwitchApprovals(sinceIso) {
  return api().listSwitchApprovals(sinceIso);
}

/** @param {any} row */
export async function saveSwitchApproval(row) {
  return api().saveSwitchApproval(row);
}

/** 个人每轮对话用量，重复的 (使用人, 轮次) 忽略，顺带清掉窗口外的数据。 @param {any[]} rows @param {number} keepSinceMs */
export async function insertTurnUsage(rows, keepSinceMs) {
  return api().insertTurnUsage(rows, keepSinceMs);
}

/** 取某人滚动窗口内的每轮用量。 @param {string} username @param {number} sinceMs */
export async function listTurnUsage(username, sinceMs) {
  return api().listTurnUsage(username, sinceMs);
}

/** 取某个 Cursor 账号窗口内各使用人的轮次用量，新的在前。 @param {string} memberId @param {number} sinceMs */
export async function listTurnUsageForMember(memberId, sinceMs) {
  return api().listTurnUsageForMember(memberId, sinceMs);
}

/** 取某段时间内所有人的轮次用量，供按日排行。 @param {number} startMs @param {number} endMs */
export async function listTurnUsageRange(startMs, endMs) {
  return api().listTurnUsageRange(startMs, endMs);
}

/** @param {any} row */
export async function insertAppLog(row) {
  return api().insertAppLog(row);
}

/** @param {string} sinceIso @param {number} [limit] */
export async function listAppLogsForHydrate(sinceIso, limit) {
  return api().listAppLogsForHydrate(sinceIso, limit);
}

/** @param {number} [limit] @param {string[]} [actions] @param {number} [offset] @param {string} [hookCheck] @param {object} [search] */
export async function listAppLogs(limit, actions, offset, hookCheck, search) {
  return api().listAppLogs(limit, actions, offset, hookCheck, search);
}

/** 日志页分页要应用日志总数。 @param {string[]} [actions] @param {string} [hookCheck] @param {object} [search] */
export async function countAppLogs(actions, hookCheck, search) {
  return api().countAppLogs(actions, hookCheck, search);
}

/** @param {number} [max] */
export async function pruneLoginEvents(max) {
  return api().pruneLoginEvents(max);
}

/** @param {number} [max] */
export async function pruneReportEvents(max) {
  return api().pruneReportEvents(max);
}

/** @param {number} [max] */
export async function pruneApplications(max) {
  return api().pruneApplications(max);
}

/** @param {string} isoCutoff */
export async function pruneAppLogsBefore(isoCutoff) {
  return api().pruneAppLogsBefore(isoCutoff);
}

/** @param {number} [max] */
export async function pruneSwitchLogs(max) {
  return api().pruneSwitchLogs(max);
}

/** @param {string} isoCutoff */
export async function prunePresenceBefore(isoCutoff) {
  return api().prunePresenceBefore(isoCutoff);
}

/** @param {string} [memberId] */
export async function listMemberSessions(memberId) {
  return api().listMemberSessions(memberId);
}

/** @param {string} id */
export async function getMemberSession(id) {
  return api().getMemberSession(id);
}

/** @param {any} row */
export async function saveMemberSession(row) {
  return api().saveMemberSession(row);
}

/** @param {string} memberId */
export async function deleteMemberSessions(memberId) {
  return api().deleteMemberSessions(memberId);
}

/** @param {string} id */
export async function deleteMemberSession(id) {
  return api().deleteMemberSession(id);
}

/**
 * 上报/切换后清理超额审计行，控制表体积。
 * 席位不按时间过期，只随上报/切换覆盖或管理员移除。
 * @param {{ appLogRetentionDays?: number }} [opts]
 */
export async function pruneOperationalData(opts = {}) {
  const {
    LOGIN_EVENTS_MAX,
    REPORT_EVENTS_MAX,
    APPLICATIONS_MAX,
    SWITCH_LOGS_MAX,
  } = await import('./store-side-data.js');
  await pruneLoginEvents(LOGIN_EVENTS_MAX);
  await pruneReportEvents(REPORT_EVENTS_MAX);
  await pruneApplications(APPLICATIONS_MAX);
  await pruneSwitchLogs(SWITCH_LOGS_MAX);
  const days = Number(opts.appLogRetentionDays);
  if (Number.isFinite(days) && days > 0) {
    const logCutoff = new Date();
    logCutoff.setHours(0, 0, 0, 0);
    logCutoff.setDate(logCutoff.getDate() - days);
    await pruneAppLogsBefore(logCutoff.toISOString());
  }
}
