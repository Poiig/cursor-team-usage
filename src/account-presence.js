/**
 * 账号使用人席位：以数据库为准。
 * 写入路径：插件上报 / 切换成功 / 管理员移除 / 本机未登录让出。
 * 关 Cursor、断报都不清席位。同一主机名只属于当前账号。
 * 启动纠正只修「库里已有但归属错了」的行，不把已删除席位从旧审计里复活。
 */

import { readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAccountUserLimits, getExpiringWithinDaysForSnapshot } from './config.js';
import {
  deleteAccountPresence,
  deleteAccountPresenceByMember,
  listAppLogsForHydrate,
  listStoredReportEvents,
  listSwitchLogs,
  loadAccountPresenceMap,
  upsertAccountPresence,
} from './store.js';
import { recycleSeatsForHostname } from './member-sessions.js';
import { PRESENCE_HYDRATE_MS } from './store-side-data.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
/** 升级前本地 JSON；首次读库为空时导入一次后改名，避免反复覆盖库。 */
const LEGACY_FILE = path.join(ROOT, 'data', 'account-presence.json');
const LOG_DIR = path.join(ROOT, 'data', 'log');
/** 仅用于启动时从日志回填，与席位展示无关。 */
const HYDRATE_MS = PRESENCE_HYDRATE_MS;
/** 多实例共享库时短缓存，避免长期脏读。 */
const CACHE_TTL_MS = 5000;

/** @type {Record<string, { memberId: string, memberDisplayName?: string|null, hostname: string, username?: string|null, label: string, lastSeenAt: string }>|null} */
let cache = null;
let cacheAt = 0;
let writeChain = Promise.resolve();
let migratedLegacy = false;

async function load() {
  if (cache && Date.now() - cacheAt < CACHE_TTL_MS) return cache;
  cache = await loadAccountPresenceMap();
  cacheAt = Date.now();
  if (!Object.keys(cache).length && !migratedLegacy) {
    await importLegacyJsonOnce();
  }
  return cache;
}

/**
 * 把旧版 data/account-presence.json 导入当前存储，成功后改名为 .migrated。
 */
async function importLegacyJsonOnce() {
  migratedLegacy = true;
  try {
    const parsed = JSON.parse(await readFile(LEGACY_FILE, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || !Object.keys(parsed).length) return;
    cache = parsed;
    await persistRows(cache);
    try {
      await rename(LEGACY_FILE, `${LEGACY_FILE}.migrated`);
    } catch {
      /* 改名失败不影响已导入数据 */
    }
  } catch (e) {
    if (e && e.code !== 'ENOENT') {
      console.warn('[presence] 导入旧 JSON 失败:', e?.message || e);
      const { writeAppLog } = await import('./app-log.js');
      await writeAppLog('席位', {
        步骤: '导入旧 JSON 失败',
        错误: e?.message || String(e),
      }).catch(() => {});
    }
  }
}

function enqueueWrite(fn) {
  writeChain = writeChain.catch(() => {}).then(fn);
  return writeChain;
}

/** @param {string} key @param {any} row */
async function persistRow(key, row) {
  return enqueueWrite(async () => {
    await upsertAccountPresence(key, row);
    cacheAt = Date.now();
  });
}

/** @param {string} key */
async function persistDelete(key) {
  return enqueueWrite(async () => {
    await deleteAccountPresence(key);
    cacheAt = Date.now();
  });
}

/** @param {string} memberId */
async function persistDeleteMember(memberId) {
  return enqueueWrite(async () => {
    await deleteAccountPresenceByMember(memberId);
    cacheAt = Date.now();
  });
}

/** 启动回填/纠正只写触及的主机，避免整表覆盖把其它进程刚写入的席位抹掉。 */
async function persistRows(rows) {
  for (const [key, row] of Object.entries(rows || {})) {
    if (row?.memberId) await persistRow(key, row);
  }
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

/** @param {any} member */
export function maxUsersForMember(member) {
  const plan = String(
    member?.planName ||
      member?.lastSnapshot?.plan?.planName ||
      member?.membershipType ||
      member?.lastSnapshot?.plan?.membershipType ||
      '',
  )
    .trim()
    .toLowerCase();
  const limits = getAccountUserLimits();
  /** @type {{ normal: number, expiring: number } | null} */
  let tier = null;
  if (plan.includes('pro+') || plan.includes('pro plus') || plan.includes('pro_plus')) {
    tier = limits.proPlus;
  } else if (plan === 'pro' || /\bpro\b/.test(plan)) {
    tier = limits.pro;
  } else {
    // The X Subscription：Plus / Premium / Super / Ultra（周额度）
    const weekly =
      member?.lastSnapshot?.plan?.includedUsagePeriod === 'INCLUDED_USAGE_PERIOD_WEEKLY' ||
      member?.lastSnapshot?.planMeters?.includedUsagePeriod === 'INCLUDED_USAGE_PERIOD_WEEKLY';
    // 套餐名精确到档；周池但名字认不出时用通用 X 档
    if (plan === 'plus') tier = limits.xPlus;
    else if (plan.includes('premium')) tier = limits.xPremium;
    else if (plan.includes('super')) tier = limits.xSuper;
    else if (plan.includes('ultra') && weekly) tier = limits.xUltra;
    else if (weekly) tier = limits.x;
  }
  if (!tier) return null;
  // 临期白名单不走第二档；其余与看板「临期」同口径（周订用独立阈值）
  if (member?.skipExpiring) return tier.normal;
  const days = daysUntilReset(member?.lastSnapshot?.window?.resetIso);
  const expiring =
    days != null && days <= getExpiringWithinDaysForSnapshot(member?.lastSnapshot);
  return expiring ? tier.expiring : tier.normal;
}

/**
 * 席位上给人看的名字。
 * 有看板用户名时只认用户（别名优先，否则用户名），不能借主机上 Cursor 账号的备注；
 * 主机名备注只给不带用户名的旧插件兜底。
 * @param {{ username?: string|null, hostname?: string|null, label?: string|null }} row
 * @param {{ aliasByUsername?: Map<string, string>, nameByHostname?: Map<string, string> }} [ctx]
 */
export function displayPresenceLabel(row, ctx = {}) {
  const username = String(row?.username || '').trim();
  if (username) return ctx.aliasByUsername?.get(username.toLowerCase()) || username;
  const host = String(row?.hostname || '').trim().toLowerCase();
  const chinese = host ? ctx.nameByHostname?.get(host) : '';
  if (chinese) return chinese;
  return String(row?.label || row?.hostname || '').trim();
}

/**
 * 给一批账号的使用人席位套上别名 / 中文备注。
 * @param {any[]} members
 * @param {Map<string, string>} aliasByUsername
 */
export function applyPresenceDisplayNames(members, aliasByUsername) {
  /** @type {Map<string, string>} */
  const nameByHostname = new Map();
  for (const member of members || []) {
    const host = String(member?.hostname || '').trim().toLowerCase();
    const name = String(member?.displayName || '').trim();
    if (host && name && !nameByHostname.has(host)) nameByHostname.set(host, name);
  }
  return (members || []).map((member) => ({
    ...member,
    activeUsers: (member.activeUsers || []).map((user) => ({
      ...user,
      label: displayPresenceLabel(user, { aliasByUsername, nameByHostname }) || user.label,
    })),
  }));
}

/** 新插件优先看板用户名；旧插件使用本次上报的主机备注。 */
export function resolvePresenceIdentity(input) {
  const username = String(input?.username || '').trim();
  const hostname = String(input?.hostname || '').trim();
  const remark = String(input?.label || '').trim();
  return {
    username: username || null,
    label: username || remark || hostname,
  };
}

/**
 * 上报若在「本机已成功切换」之前就开读会话，其席位不能盖过切换结果。
 * 无 clientStartedAt（旧插件）时仍按上报；切换时间不晚于上报启动则按上报。
 * @param {string|null|undefined} clientStartedAt
 * @param {string|null|undefined} switchFinishedAt
 */
export function isStaleReportVsSwitch(clientStartedAt, switchFinishedAt) {
  const started = Date.parse(String(clientStartedAt || ''));
  const switched = Date.parse(String(switchFinishedAt || ''));
  if (!Number.isFinite(started) || !Number.isFinite(switched)) return false;
  return switched > started;
}

/**
 * 取该主机最近一次成功切换完成时间（ISO）。
 * @param {Array<{ status?: string, hostname?: string|null, finishedAt?: string|null }>|null|undefined} logs
 * @param {string|null|undefined} hostname
 */
export function latestSuccessfulSwitchFinishedAt(logs, hostname) {
  const host = String(hostname || '')
    .trim()
    .toLowerCase();
  if (!host) return null;
  let best = null;
  for (const log of logs || []) {
    if (log?.status !== 'success') continue;
    if (
      String(log.hostname || '')
        .trim()
        .toLowerCase() !== host
    ) {
      continue;
    }
    const at = String(log.finishedAt || '').trim();
    if (!at) continue;
    if (!best || at > best) best = at;
  }
  return best;
}

/**
 * 切换成功后席位粘住，直到「切换之后才开始」的下一次上报覆盖。
 * @param {string|null|undefined} hostname
 * @param {string|null|undefined} clientStartedAt
 */
export async function shouldApplyReportPresence(hostname, clientStartedAt) {
  if (!clientStartedAt) return true;
  const switchAt = latestSuccessfulSwitchFinishedAt(
    await listSwitchLogs({ limit: 200 }),
    hostname,
  );
  return !isStaleReportVsSwitch(clientStartedAt, switchAt);
}

/**
 * 同一主机每次只属于一个账号；切换或上报会覆盖它的当前位置（以本次 session 为准）。
 * @param {{ memberId: string, memberDisplayName?: string|null, hostname?: string|null, username?: string|null, label?: string|null }} input
 */
export async function recordAccountPresence(input) {
  const hostname = String(input.hostname || '').trim();
  const memberId = String(input.memberId || '').trim();
  if (!hostname || !memberId) return;
  const rows = await load();
  const key = hostname.toLowerCase();
  const identity = resolvePresenceIdentity(input);
  rows[key] = {
    memberId,
    memberDisplayName:
      String(input.memberDisplayName || '').trim() || rows[key]?.memberDisplayName || null,
    hostname,
    // 新插件带看板用户名；旧插件不带，必须回退本次上报的主机备注，不能沿用旧用户。
    username: identity.username,
    label: identity.label || hostname,
    lastSeenAt: new Date().toISOString(),
  };
  await persistRow(key, rows[key]);
}

/**
 * 管理员从某账号席位移除一台主机；仅清看板席位，不回收 Cursor/插件授权。
 * @param {string} memberId
 * @param {string} hostname
 * @returns {Promise<boolean>} 是否删到了行
 */
export async function removeMemberPresence(memberId, hostname) {
  const id = String(memberId || '').trim();
  const key = String(hostname || '')
    .trim()
    .toLowerCase();
  if (!id || !key) return false;
  const rows = await load();
  const row = rows[key];
  if (!row || row.memberId !== id) return false;
  delete rows[key];
  await persistDelete(key);
  return true;
}

/**
 * 删号池账号时一并清掉挂在该账号上的席位，避免幽灵使用人。
 * @param {string} memberId
 * @returns {Promise<number>} 删除行数
 */
export async function clearPresenceForMember(memberId) {
  const id = String(memberId || '').trim();
  if (!id) return 0;
  const rows = await load();
  let n = 0;
  for (const [key, row] of Object.entries(rows)) {
    if (row.memberId === id) {
      delete rows[key];
      n += 1;
    }
  }
  if (n) await persistDeleteMember(id);
  return n;
}

/** 切换后 Cursor 会重启，这几分钟里读不到票不能当成已经离开。 */
const LOGOUT_SWITCH_GRACE_MS = 5 * 60 * 1000;

/**
 * 本机确认没有登录态时清掉该主机席位并回收票据。
 * 关 Cursor、断报仍保留席位；只有读不到登录才算人已经不在这个号上。
 * @param {string} hostname
 * @returns {Promise<boolean>} 是否清掉了席位
 */
export async function releaseLoggedOutPresence(hostname) {
  const host = String(hostname || '').trim();
  const key = host.toLowerCase();
  if (!key) return false;
  const switchAt = latestSuccessfulSwitchFinishedAt(await listSwitchLogs({ limit: 200 }), host);
  const switchedMs = Date.parse(String(switchAt || ''));
  if (Number.isFinite(switchedMs) && Date.now() - switchedMs < LOGOUT_SWITCH_GRACE_MS) return false;
  const rows = await load();
  const row = rows[key];
  if (!row?.memberId) return false;
  await removeMemberPresence(row.memberId, row.hostname || host);
  await recycleSeatsForHostname(row.hostname || host);
  return true;
}

/** 席位按上报/切换粘性占有，不因断报消失。 @param {any} member */
export async function getMemberCapacity(member) {
  const rows = await load();
  const activeUsers = Object.values(rows)
    .filter((row) => row.memberId === member?.id)
    .map((row) => ({
      hostname: row.hostname,
      username: row.username || null,
      label: row.label || row.hostname,
      lastSeenAt: row.lastSeenAt,
    }))
    .sort((a, b) => String(b.lastSeenAt || '').localeCompare(String(a.lastSeenAt || '')));

  const maxUsers = maxUsersForMember(member);
  return {
    activeUsers,
    activeUserCount: activeUsers.length,
    maxUsers,
    capacityFull: maxUsers != null && activeUsers.length >= maxUsers,
  };
}

/** @param {any[]} members */
export async function enrichMembersWithPresence(members) {
  return Promise.all(
    (members || []).map(async (member) => ({
      ...member,
      ...(await getMemberCapacity(member)),
    })),
  );
}

/**
 * 用最近成功的切换/上报纠正「库里已有」席位的错误归属。
 * 不复活管理员已移除、或从未再上报的主机——否则每次重启都会把删掉的席位写回来。
 * 不抬新 lastSeenAt 到「现在」，沿用事件时间，避免伪造活跃。
 * @returns {Promise<number>} 写库条数
 */
export async function reconcilePresenceFromActivity() {
  const [switches, reports, rows] = await Promise.all([
    listSwitchLogs({ limit: 500 }),
    listStoredReportEvents(500),
    load(),
  ]);

  /** @type {Map<string, { memberId: string, memberDisplayName?: string|null, hostname: string, username?: string|null, label: string, at: string }>} */
  const latest = new Map();

  /** @param {any} ev */
  function consider(ev) {
    const hostname = String(ev.hostname || '').trim();
    const memberId = String(ev.memberId || '').trim();
    const at = String(ev.createdAt || ev.finishedAt || '').trim();
    if (!hostname || !memberId || !at) return;
    const key = hostname.toLowerCase();
    const prev = latest.get(key);
    if (prev && String(prev.at) >= at) return;
    const username = String(ev.operatorUsername || ev.username || '').trim() || null;
    latest.set(key, {
      memberId,
      memberDisplayName: ev.memberDisplayName || null,
      hostname,
      username,
      label: username || hostname,
      at,
    });
  }

  for (const log of switches || []) {
    if (log.status !== 'success') continue;
    consider(log);
  }
  for (const log of reports || []) {
    if (log.ok === false) continue;
    consider(log);
  }

  let wrote = 0;
  /** @type {string[]} */
  const changed = [];
  for (const [key, ev] of latest) {
    const cur = rows[key];
    // 库里没有 = 已删或从未占座，等真实上报/切换再写入
    if (!cur) continue;
    const curSeen = Date.parse(cur.lastSeenAt || '') || 0;
    const evAt = Date.parse(ev.at) || 0;
    if (curSeen > evAt) continue;
    if (
      cur.memberId === ev.memberId &&
      String(cur.username || '') === String(ev.username || '')
    ) {
      continue;
    }
    rows[key] = {
      memberId: ev.memberId,
      memberDisplayName: ev.memberDisplayName,
      hostname: ev.hostname,
      username: ev.username,
      label: ev.label,
      lastSeenAt: new Date(evAt || Date.now()).toISOString(),
    };
    changed.push(key);
    wrote += 1;
  }
  if (wrote) {
    cache = rows;
    await persistRows(Object.fromEntries(changed.map((key) => [key, rows[key]])));
  }
  return wrote;
}

/**
 * 从应用日志回填升级前的上报记录。
 * 仅当席位表为空时跑（一次性迁移）；表里已有数据时不再用旧日志灌回去。
 * @param {number} [now]
 */
export async function hydratePresenceFromAppLog(now = Date.now()) {
  const rows = await load();
  if (Object.keys(rows).length > 0) return;
  let changed = false;

  /** @param {string} line @param {number} seenMs */
  function applyLine(line, seenMs) {
    if (!line.includes('[上报]')) return;
    if (!Number.isFinite(seenMs) || seenMs < now - HYDRATE_MS) return;
    const memberId = line.match(/\bid=([^\s]+)/)?.[1] || '';
    const hostname = line.match(/主机名=([^\s]+)/)?.[1] || '';
    if (!memberId || !hostname) return;
    const username = line.match(/使用人=([^\s]+)/)?.[1] || '';
    const remark =
      line.match(/显示名请求=(.*?)(?:\s插件版本=|\s插件构建=|$)/)?.[1]?.trim() || hostname;
    const key = hostname.toLowerCase();
    if (Date.parse(rows[key]?.lastSeenAt || '') >= seenMs) return;
    const identity = resolvePresenceIdentity({ username, label: remark, hostname });
    rows[key] = {
      memberId,
      memberDisplayName: line.match(/\[上报\]\s账号=(.*?)\sid=/)?.[1]?.trim() || null,
      hostname,
      username: identity.username,
      label: identity.label || hostname,
      lastSeenAt: new Date(seenMs).toISOString(),
    };
    changed = true;
  }

  try {
    const sinceIso = new Date(now - HYDRATE_MS).toISOString();
    const dbLogs = await listAppLogsForHydrate(sinceIso, 2000);
    for (const entry of dbLogs) {
      applyLine(entry.line, Date.parse(entry.createdAt));
    }
  } catch {
    /* 库未就绪时回退文本 */
  }

  const dates = [new Date(now), new Date(now - 86400000)].map((date) => {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  });
  for (const date of dates) {
    let text = '';
    try {
      text = await readFile(path.join(LOG_DIR, `${date}.log`), 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      const time = line.match(/^\[([^\]]+)\]/)?.[1];
      const seenMs = time ? new Date(time.replace(' ', 'T')).getTime() : NaN;
      applyLine(line, seenMs);
    }
  }
  if (changed) {
    cache = rows;
    await persistRows(rows);
  }
}

/** 用户名 → 当前所在账号（粘性席位），供用户管理列表展示。 */
export async function listPresenceByUsername() {
  const rows = await load();
  const out = {};
  for (const row of Object.values(rows)) {
    if (!row.username) continue;
    if (!out[row.username]) out[row.username] = [];
    out[row.username].push({
      memberId: row.memberId,
      memberDisplayName: row.memberDisplayName || null,
      hostname: row.hostname,
      lastSeenAt: row.lastSeenAt,
    });
  }
  return out;
}

/** 测试用：清内存缓存，下次从存储重读。 */
export function resetPresenceCacheForTests() {
  cache = null;
  cacheAt = 0;
  migratedLegacy = false;
}
