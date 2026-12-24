import { getMaxComputers24h } from './config.js';
import {
  listGrokBotMembersSince,
  listReportHostsSince,
  listSwitchLogs,
  loadAccountPresenceMap,
} from './store.js';

const WINDOW_MS = 24 * 60 * 60 * 1000;
// 列表接口高频轮询，短缓存挡住重复查库；切换/领取这类要拦人的场景传 fresh 绕过
const CACHE_TTL_MS = 30 * 1000;
const PENDING_HOOK_MS = 30 * 60 * 1000;
export const GROK_BOT_DEVICE = 'Grok Bot';

/**
 * @typedef {{
 *   hosts: Map<string, { hostname: string, users: Set<string>, lastAt: number }>,
 *   users: Set<string>,
 *   grokBotAt: number | null,
 *   hookReports: number,
 *   ideReports: number,
 * }} ComputerUsageEntry
 */

/** @type {{ at: number, usage: Map<string, ComputerUsageEntry> } | null} */
let cache = null;

/**
 * 各账号近 24 小时用过的不同电脑。Cursor 按账号限制滚动 24 小时内的设备数，
 * 超限会直接拒绝登录，所以要在换号前挡住，而不是等登录失败。
 * hook 上报和 IDE 定时上报都算用过：机器挂着号过夜时往往只有 IDE 续报，漏计会把名额看少。
 * 刚切进来还没上报的主机先占位 30 分钟，防止并发切入一起超限；
 * 超时仍没上报、已切去别的号或已离开席位的，视为没用上，不占名额。
 * Grok Bot 在云端跑，官方同样记作一台设备，按用量事件里的 grok-bot 模型判断。
 * @param {{ fresh?: boolean, nowMs?: number }} [opts]
 */
export async function loadComputerUsage(opts = {}) {
  const nowMs = opts.nowMs ?? Date.now();
  if (!opts.fresh && cache && nowMs - cache.at < CACHE_TTL_MS) return cache.usage;
  const sinceMs = nowMs - WINDOW_MS;
  const [reports, switches, grokBots, presence] = await Promise.all([
    listReportHostsSince(new Date(sinceMs).toISOString()),
    listSwitchLogs({ limit: 500 }),
    listGrokBotMembersSince(sinceMs),
    loadAccountPresenceMap(),
  ]);
  /** @type {Map<string, { memberId: string, hostname: string, users: Set<string>, lastAt: number, reportAt: number, switchAt: number }>} */
  const candidates = new Map();
  /** 每台主机最近一次成功切到的账号，用来判断切进来之后是否又切走了 */
  const latestSwitchByHost = new Map();
  /** @type {Map<string, { hookReports: number, ideReports: number }>} */
  const reportCounts = new Map();
  const touch = (memberId, hostname, username, atMs) => {
    const name = String(hostname || '').trim();
    const key = name.toLowerCase();
    if (!memberId || !key) return null;
    const id = `${memberId}\n${key}`;
    let c = candidates.get(id);
    if (!c) {
      c = { memberId, hostname: name, users: new Set(), lastAt: 0, reportAt: 0, switchAt: 0 };
      candidates.set(id, c);
    }
    if (atMs > c.lastAt) c.lastAt = atMs;
    const user = String(username || '').trim().toLowerCase();
    if (user) c.users.add(user);
    return c;
  };
  for (const r of reports) {
    const atMs = Date.parse(r.lastAt) || 0;
    const c = touch(r.memberId, r.hostname, r.operatorUsername, atMs);
    if (c && atMs > c.reportAt) c.reportAt = atMs;
    const counts = reportCounts.get(r.memberId) || { hookReports: 0, ideReports: 0 };
    counts.hookReports += Number(r.hookCount) || 0;
    counts.ideReports += Number(r.ideCount) || 0;
    reportCounts.set(r.memberId, counts);
  }
  for (const log of switches) {
    if (log.status !== 'success') continue;
    const atMs = Date.parse(log.finishedAt || log.createdAt);
    if (!(atMs >= sinceMs)) continue;
    const key = String(log.hostname || '').trim().toLowerCase();
    const prev = latestSwitchByHost.get(key);
    if (key && (!prev || atMs > prev.atMs)) latestSwitchByHost.set(key, { memberId: log.memberId, atMs });
    const c = touch(log.memberId, log.hostname, log.operatorUsername, atMs);
    if (c && atMs > c.switchAt) c.switchAt = atMs;
  }

  /** @type {Map<string, ComputerUsageEntry>} */
  const usage = new Map();
  const entryOf = (memberId) => {
    let entry = usage.get(memberId);
    if (!entry) {
      const counts = reportCounts.get(memberId) || { hookReports: 0, ideReports: 0 };
      entry = { hosts: new Map(), users: new Set(), grokBotAt: null, ...counts };
      usage.set(memberId, entry);
    }
    return entry;
  };
  for (const c of candidates.values()) {
    const key = c.hostname.toLowerCase();
    const pending =
      c.switchAt > 0 &&
      nowMs - c.switchAt < PENDING_HOOK_MS &&
      latestSwitchByHost.get(key)?.memberId === c.memberId &&
      presence[key]?.memberId === c.memberId;
    if (!c.reportAt && !pending) continue;
    const entry = entryOf(c.memberId);
    entry.hosts.set(key, { hostname: c.hostname, users: c.users, lastAt: c.lastAt });
    for (const u of c.users) entry.users.add(u);
  }
  for (const row of grokBots) {
    if (row.memberId) entryOf(row.memberId).grokBotAt = Number(row.lastMs) || null;
  }
  cache = { at: nowMs, usage };
  return usage;
}

/** 删除使用记录后要立刻反映到列表，不能等缓存过期。 */
export function resetComputerUsageCache() {
  cache = null;
}

/** @param {ComputerUsageEntry | undefined} entry */
function deviceCount(entry) {
  if (!entry) return 0;
  return entry.hosts.size + (entry.grokBotAt ? 1 : 0);
}

/**
 * 按最近使用排主机。Cursor 超限后保留最近活跃的设备、淘汰最久未发请求的老设备，
 * 所以详情里只认最近前 hostLimit 台为有效槽位，其余标为超额。
 * @param {ComputerUsageEntry | undefined} entry
 */
function sortedHosts(entry) {
  if (!entry) return [];
  return [...entry.hosts.entries()].sort((a, b) => b[1].lastAt - a[1].lastAt);
}

/** @param {ComputerUsageEntry | undefined} entry @param {number} limit */
function allowedHostEntries(entry, limit) {
  const all = sortedHosts(entry);
  if (!limit) return all;
  const hostLimit = Math.max(0, limit - (entry?.grokBotAt ? 1 : 0));
  return all.slice(0, hostLimit);
}

/** 挂到成员对象上，仅用于展示与审批告警，不拦截使用。 @param {ComputerUsageEntry | undefined} entry */
export function computerQuotaFields(entry) {
  const hostNames = sortedHosts(entry).map(([, h]) => h.hostname);
  return {
    computers24h: deviceCount(entry),
    computerHosts24h: entry?.grokBotAt ? [...hostNames, GROK_BOT_DEVICE] : hostNames,
    hookReports24h: entry?.hookReports || 0,
    ideReports24h: entry?.ideReports || 0,
  };
}

/**
 * 账号详情里逐台列出，最近用过的在前，超额设备标 inQuota=false。
 * releaseAt 是该设备滑出 24 小时窗口、不再占名额的时间，管理员据此判断何时能加人。
 * @param {ComputerUsageEntry | undefined} entry
 * @param {{ inUseHosts?: Set<string> }} [opts] inUseHosts 为仍占着席位的主机名（小写）
 */
export function computerUsageDevices(entry, opts = {}) {
  if (!entry) return [];
  const limit = getMaxComputers24h();
  const inUseHosts = opts.inUseHosts || new Set();
  const allowedKeys = new Set(allowedHostEntries(entry, limit).map(([k]) => k));
  const iso = (ms) => (ms ? new Date(ms).toISOString() : null);
  const devices = sortedHosts(entry).map(([key, h]) => ({
    hostname: h.hostname,
    users: [...h.users],
    lastAt: iso(h.lastAt),
    releaseAt: iso(h.lastAt && h.lastAt + WINDOW_MS),
    grokBot: false,
    inUse: inUseHosts.has(key),
    inQuota: !limit || allowedKeys.has(key),
  }));
  if (entry.grokBotAt) {
    devices.push({
      hostname: GROK_BOT_DEVICE,
      users: [],
      lastAt: iso(entry.grokBotAt),
      releaseAt: iso(entry.grokBotAt + WINDOW_MS),
      grokBot: true,
      inUse: false,
      inQuota: !limit || limit >= 1,
    });
  }
  return devices.sort((a, b) => Date.parse(b.lastAt || 0) - Date.parse(a.lastAt || 0));
}

/**
 * 最早何时能再多放一台新设备：设备数降到上限以下才行，
 * 需要让最久未用的那几台依次滑出窗口。已有空位返回 null（现在就能加）。
 * @param {ComputerUsageEntry | undefined} entry
 * @returns {string | null}
 */
export function computerNextSlotAt(entry) {
  const limit = getMaxComputers24h();
  const count = deviceCount(entry);
  if (!limit || !entry || count < limit) return null;
  const times = [...entry.hosts.values()].map((h) => h.lastAt);
  if (entry.grokBotAt) times.push(entry.grokBotAt);
  times.sort((a, b) => a - b);
  // 需腾出 count - limit + 1 个名额，取第 N 老的设备滑出时间
  const at = times[count - limit] + WINDOW_MS;
  return new Date(at).toISOString();
}
