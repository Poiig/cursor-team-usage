/**
 * 本地 HTTP 服务：静态看板 + 成员 CRUD + 用量同步 + 登录鉴权。
 * 默认只监听 127.0.0.1，避免会话 Token 被局域网误访问。
 */

import http from 'node:http';
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_ACCESS_KEY,
  getAccessKey,
  getAccountUserLimits,
  getConfigPath,
  getExpiringWithinDays,
  getExpiringWithinDaysWeekly,
  getListenConfig,
  getLogRetentionDays,
  getNotifyConfig,
  getServerAutoRefreshSec,
  getBlockSpeedingSwitch,
  getBlockSpeedingSwitchAdminExempt,
  getStoreDriver,
  loadAppConfig,
  parseEnvFile,
  reloadAppConfig,
} from './config.js';
import { assertAccessKey, isAccessKeyConfigured } from './access-key.js';
import {
  caughtHttpStatus,
  fetchMemberSnapshotWithRetry,
  fetchUserRules,
  isCursorAuthFailure,
  isTransientCursorError,
  probeCursorSessionAuth,
  probeResultLabel,
  renewCookieIfNeeded,
  uselessReportReason,
} from './cursor-api.js';
import {
  isMemberDue as isMemberDueByInterval,
  isRefreshHeld,
  nextRefreshBackoffMs,
} from './refresh-due.js';
import {
  ensureMemberUsageEventsSynced,
  enrichPublicMemberFromEvents,
  fillSnapshotSpendFromLocalEvents,
  loadCycleRange,
  loadPreviousCycle,
  persistSnapshotUsageEvents,
  preloadDuePrevCycles,
  prevCycleNeedsPreload,
  refreshPrevCycleSummaryFromLocal,
} from './usage-events-sync.js';
import { buildPreviousCycleReport } from './prev-cycle-report.js';
import { isFreePlan } from '../public/shared.js';
import { sessionFromCookie } from './auth.js';
import { probeLocalCursorSession, resolveLocalCursorSession } from './local-session.js';
import {
  initAppLog,
  memberLogLabel,
  pruneOldAppLogs,
  pruneOldLogFiles,
  writeAppLog,
} from './app-log.js';
import {
  clearSessionCookie,
  issueSessionToken,
  readSessionFromRequest,
  setSessionCookie,
} from './session-auth.js';
import {
  addMember,
  aggregateUsageModelAccountsInRange,
  aggregateUsageModelsInRange,
  deleteMember,
  findMemberByUserId,
  getAllMembersInternal,
  getMemberInternal,
  initStore,
  listAppLogs,
  listMembers,
  listUsageEvents,
  pruneOperationalData,
  listBillingCycles,
  saveSyncResult,
  setUsagePercentHistory,
  toPublicMember,
  updateMember,
  rollbackMemberSession,
  upsertMemberBySession,
} from './store.js';
import { resolveDetailBillingCycles } from './member-billing-cycles.js';
import { localDayStartMs } from './usage-events.js';
import {
  archiveYesterdayPercents,
  msUntilNextLocalMidnight,
} from './usage-percent-history.js';
import {
  claimAccountSwitch,
  createAccountSwitch,
  finishAccountSwitch,
  getSwitchReport,
  listAccountSwitchLogs,
  recommendSwitchMember,
  recordHomeAccountRestore,
  resolveHomeAccountForHostname,
} from './account-switch.js';
import {
  applyPresenceDisplayNames,
  enrichMembersWithPresence,
  hydratePresenceFromAppLog,
  listPresenceByUsername,
  recordAccountPresence,
  reconcilePresenceFromActivity,
  removeMemberPresence,
  clearPresenceForMember,
  shouldApplyReportPresence,
} from './account-presence.js';
import { listLoginEvents, recordLoginEvent } from './login-log.js';
import { createApplication, lookupApplication, markApplication } from './applications.js';
import { verifyOperatorUsername } from './operator-proof.js';
import {
  buildPluginGate,
  forgetPluginClient,
  getPluginClientView,
  listPluginClientViews,
  normalizePluginVersion,
  recordPluginHeartbeat,
  recordPluginInstall,
  recordPluginReport,
} from './plugin-clients.js';
import { recordPluginUpgrade } from './plugin-upgrade.js';
import { listReportEvents, recordReportEvent } from './report-log.js';
import { runExpiringNotify, setupExpiringNotifySchedule } from './notify.js';
import { getPersonDetail } from './people.js';
import {
  approveUser,
  authenticateUser,
  changeOwnPassword,
  completeGuideFor,
  createUser,
  getPublicUser,
  initUsers,
  isAdminUsername,
  listPublicUsers,
  mustChangePasswordFor,
  registerUser,
  rejectUser,
  removeUser,
  resetUserPassword,
  updateUser,
} from './users.js';
import {
  buildPatchedVsix,
  bufferEtag,
  consumeInstallToken,
  getExtensionBuildMeta,
  isNewerVersion,
  getConfiguredPublicBaseUrl,
  getInstallToken,
  issueInstallToken,
  renderInstallSh,
  renderInstallPs1,
} from './extension-asset.js';
import {
  beginClaimCursorOAuthLogin,
  pollCursorOAuthLogin,
  startCursorOAuthLogin,
} from './cursor-oauth-login.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
let HOST;
let PORT;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

/** 无需登录可访问的静态资源前缀/文件。 */
const PUBLIC_STATIC = new Set([
  '/login.html',
  '/login.js',
  '/register.html',
  '/register.js',
  '/application-status.js',
  '/styles.css',
  '/favicon.svg',
  '/favicon.png',
]);

/** @type {ReturnType<typeof setInterval> | null} */
let autoRefreshTimer = null;
/** @type {ReturnType<typeof setInterval> | null} */
let prevCyclePreloadTimer = null;
/** 正在预加载上个周期的账号，避免定时任务与刷新后补载叠跑 */
const prevCyclePreloadingIds = new Set();
/** @type {ReturnType<typeof setInterval> | null} */
let logPruneTimer = null;
/** @type {ReturnType<typeof setTimeout> | null} */
let usagePercentArchiveTimer = null;
/** @type {ReturnType<typeof setInterval> | null} */
let usagePercentArchiveInterval = null;
/** 正在刷新的成员，避免上报与定时器重复拉同一账号。 */
const refreshingIds = new Set();
/** @type {Map<string, { untilMs: number, failCount: number }>} 账号级刷新 hold（进程内，重启清空） */
const refreshHoldById = new Map();

/**
 * @param {import('node:http').IncomingMessage} req
 */
async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) {
      const err = new Error('请求体过大');
      err.status = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  return JSON.parse(text);
}

/** 登录 / 注册按 TCP 对端限流，不信 X-Forwarded-For，避免改头绕过。 */
const attemptBuckets = new Map();

/**
 * @param {string} key
 * @param {number} limit
 * @param {number} windowMs
 */
function allowAttempt(key, limit, windowMs) {
  const now = Date.now();
  const fresh = (attemptBuckets.get(key) || []).filter((t) => now - t < windowMs);
  if (fresh.length >= limit) {
    attemptBuckets.set(key, fresh);
    return false;
  }
  fresh.push(now);
  attemptBuckets.set(key, fresh);
  return true;
}

/** @param {import('node:http').IncomingMessage} req */
function peerIp(req) {
  return req.socket?.remoteAddress || 'unknown';
}

/**
 * 只有安装包里的签名对得上、且账号仍可登录，才把上报算到这个人身上。
 * @param {string} username
 * @param {string} proof
 */
async function checkOperator(username, proof) {
  const name = String(username || '').trim();
  if (!name) return { username: null, reason: '未带使用人' };
  if (!String(proof || '').trim()) return { username: null, reason: '缺少签名' };
  if (!verifyOperatorUsername(name, proof)) return { username: null, reason: '签名不符' };
  const user = await getPublicUser(name);
  if (!user) return { username: null, reason: '用户不存在' };
  if (user.pending) return { username: null, reason: '用户待审批' };
  if (user.disabled) return { username: null, reason: '用户已禁用' };
  return { username: user.username, reason: '' };
}

/**
 * @param {string} username
 * @param {string} proof
 */
async function trustedOperatorName(username, proof) {
  return (await checkOperator(username, proof)).username;
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} data
 * @param {Record<string, string>} [extraHeaders]
 */
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
};

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...SECURITY_HEADERS,
    ...extraHeaders,
  });
  res.end(body);
}

/**
 * @param {Awaited<ReturnType<typeof listMembers>>} members
 */
function buildTeamSummary(members) {
  let todayBilled = 0;
  let todayRequests = 0;
  let todayTokens = 0;
  let withQuota = 0;
  let nearQuota = 0;
  let nearSpend = 0;
  let ok = 0;
  let errored = 0;

  for (const m of members) {
    // 有错误即算异常（含仍保留旧快照），与列表「异常」徽章一致
    if (m.lastError) errored++;
    else if (m.lastSnapshot) ok++;

    // Free 不计入用量汇总（仍计异常/正常账号数）
    if (isFreePlan(m)) continue;

    const snap = m.lastSnapshot;
    if (!snap) continue;
    // 顶部汇总按「今日」跨账号合计，与列表 Today 行一致
    const today = snap.spend?.today;
    if (today) {
      todayBilled += Number(today.dollars) || 0;
      todayRequests += Number(today.requests) || 0;
      todayTokens += Number(today.tokens) || 0;
    }
    if (snap.quota?.limit != null && snap.quota.limit > 0) withQuota++;
    const primary =
      snap.meters?.primaryPercent ??
      snap.meters?.totalPercentUsed ??
      snap.meters?.quotaPercent ??
      snap.meters?.spendPercent;
    if ((primary ?? 0) >= 80) nearQuota++;
    if ((snap.meters?.spendPercent ?? 0) >= 80) nearSpend++;
  }

  return {
    memberCount: members.length,
    syncedOk: ok,
    syncedError: errored,
    todayBilledDollars: Math.round(todayBilled * 100) / 100,
    todayRequests,
    todayTokens,
    membersWithQuota: withQuota,
    nearQuotaCount: nearQuota,
    nearSpendCount: nearSpend,
  };
}

/**
 * 临期/鉴权失败时换票并写回名册；有库存 refresh 就用它，短票不能拿 access 去换。
 * @param {string} id
 * @param {string} cookieValue
 * @param {{ force?: boolean }} [opts]
 */
async function renewMemberCookie(id, cookieValue, opts = {}) {
  const member = await getMemberInternal(id);
  const next = await renewCookieIfNeeded(cookieValue, {
    force: opts.force === true,
    refreshToken: member?.refreshToken,
  });
  if (!next?.cookieValue || next.cookieValue === cookieValue) return cookieValue;
  await updateMember(id, { sessionToken: next.cookieValue, refreshToken: next.refreshToken });
  return next.cookieValue;
}

/** @param {string} id @param {{ source?: string, trigger?: string }} [ctx] */
async function refreshOne(id, ctx = {}) {
  if (refreshingIds.has(id)) {
    const current = await getMemberInternal(id);
    return current ? toPublicMember(current) : null;
  }
  refreshingIds.add(id);
  const source = ctx.source || '未知';
  const trigger = ctx.trigger || '';
  try {
    const member = await getMemberInternal(id);
    if (!member) throw new Error('成员不存在');
    const label = memberLogLabel(member);
    let cookieValue = member.cookieValue;
    let tokenRenewed = false;
    try {
      // 临期一周内主动换票，避免休眠跨过 exp 后整批鉴权失败。
      const before = cookieValue;
      cookieValue = await renewMemberCookie(id, cookieValue);
      tokenRenewed = cookieValue !== before;
    } catch {
      // 主动换票失败不阻断：仍用旧票拉一次，鉴权失败再强制换。
    }
    try {
      const snapshot = await fetchMemberSnapshotWithRetry(cookieValue);
      const fetchedEvents = Array.isArray(snapshot._usageEvents)
        ? snapshot._usageEvents.length
        : 0;
      // 先落事件再存快照，避免 _usageEvents 进 last_snapshot。
      const persistedEvents = await persistSnapshotUsageEvents(id, snapshot);
      // 落库后按本地事件校正周期（纠正分页截断）；官方今日为空时再回填今日。
      try {
        const filled = await fillSnapshotSpendFromLocalEvents(id, snapshot);
        if (filled.filled && fetchedEvents === 0) {
          console.warn(
            '[usage-events] 官方事件为空，已用本地库回填',
            id,
            filled.reason,
            filled.todayTokens != null ? `tokens=${filled.todayTokens}` : '',
          );
        }
      } catch (fillErr) {
        console.warn('[usage-events] 本地回填失败', id, fillErr?.message || fillErr);
      }
      const result = await saveSyncResult(id, { snapshot });
      refreshHoldById.delete(id);
      const updateBits = ['用量快照'];
      if (tokenRenewed) updateBits.push('已续期 Token');
      if (fetchedEvents > 0 || persistedEvents.upserted > 0) {
        updateBits.push(`事件拉取 ${fetchedEvents} / 落库 ${persistedEvents.upserted}`);
      }
      if (Array.isArray(snapshot?.warnings) && snapshot.warnings.length) {
        updateBits.push(`警告 ${snapshot.warnings.length} 项`);
      }
      await writeAppLog('刷新', {
        账号: label,
        来源: source,
        触发: trigger || undefined,
        结果: '成功',
        更新: updateBits.join('；'),
        拉取记录数: fetchedEvents,
        落库记录数: persistedEvents.upserted,
        同步时间: result?.lastSyncedAt || snapshot?.syncedAt,
        可选接口警告:
          Array.isArray(snapshot?.warnings) && snapshot.warnings.length
            ? snapshot.warnings.join(' | ')
            : undefined,
      });
      // 刷新可能刚跨周期：异步预加载上个周期，不挡主路径
      queueMicrotask(() => {
        preloadPrevCycleForMemberId(id).catch(() => {});
      });
      return result;
    } catch (e) {
      if (isCursorAuthFailure(e)) {
        try {
          const renewed = await renewMemberCookie(id, cookieValue, { force: true });
          if (renewed && renewed !== cookieValue) {
            const snapshot = await fetchMemberSnapshotWithRetry(renewed);
            const fetchedEvents = Array.isArray(snapshot._usageEvents)
              ? snapshot._usageEvents.length
              : 0;
            const persistedEvents = await persistSnapshotUsageEvents(id, snapshot);
            try {
              await fillSnapshotSpendFromLocalEvents(id, snapshot);
            } catch {
              // 回填失败不影响续期后的主路径
            }
            const result = await saveSyncResult(id, { snapshot });
            refreshHoldById.delete(id);
            await writeAppLog('刷新', {
              账号: label,
              来源: source,
              触发: trigger || undefined,
              结果: '成功',
              更新: `鉴权失败后已续期 Token；用量快照；事件拉取 ${fetchedEvents} / 落库 ${persistedEvents.upserted}`,
              拉取记录数: fetchedEvents,
              落库记录数: persistedEvents.upserted,
              同步时间: result?.lastSyncedAt || snapshot?.syncedAt,
            });
            return result;
          }
        } catch (renewErr) {
          const msg = renewErr?.message || e?.message || String(e);
          noteRefreshFailure(id, renewErr || e, { auth: true });
          const result = await saveSyncResult(id, { error: msg });
          await writeAppLog('刷新', {
            账号: label,
            来源: source,
            触发: trigger || undefined,
            结果: '失败',
            更新: 'Token 续期失败',
            错误: msg,
          });
          return result;
        }
      }
      const msg = e?.message || String(e);
      const keepSnapshot = isTransientCursorError(e) && Boolean(member.lastSnapshot);
      noteRefreshFailure(id, e, { auth: isCursorAuthFailure(e) });
      const result = await saveSyncResult(id, { error: msg, transient: keepSnapshot });
      await writeAppLog('刷新', {
        账号: label,
        来源: source,
        触发: trigger || undefined,
        结果: keepSnapshot ? '网络抖动(保留上次)' : '失败',
        更新: keepSnapshot ? '保留上次快照' : '未更新',
        错误: msg,
      });
      return result;
    }
  } finally {
    refreshingIds.delete(id);
  }
}

/**
 * 记录刷新失败 hold：429 跟 Retry-After；鉴权约 1 小时；其余 5 分钟起倍增到 1 小时。
 * 手动刷新（refreshOne 直接调用）仍会执行，hold 只挡自动扫描。
 * @param {string} id
 * @param {any} error
 * @param {{ auth?: boolean }} [opts]
 */
function noteRefreshFailure(id, error, opts = {}) {
  const prev = refreshHoldById.get(id);
  const failCount = (prev?.failCount || 0) + 1;
  const backoffMs = nextRefreshBackoffMs(failCount, {
    auth: opts.auth === true,
    retryAfterMs: error?.retryAfterMs,
  });
  refreshHoldById.set(id, { failCount, untilMs: Date.now() + backoffMs });
}

/**
 * 是否已到自动刷新时机：同步周期到期、重置后补偿；hold 中则跳过。
 * 瞬时错误仍尽快再试，但受账号 hold（尤其 429）约束。
 * @param {{ id?: string, lastSyncedAt?: string | null, lastError?: string | null, lastSnapshot?: any }} member
 * @param {number} intervalSec
 * @param {number} nowMs
 */
function isMemberDue(member, intervalSec, nowMs = Date.now()) {
  if (member?.id && isRefreshHeld(refreshHoldById.get(member.id), nowMs)) return false;
  // 瞬时错误红条尽快再试，不必等满同步周期（仍受上方 hold 约束）
  if (member.lastError && isTransientCursorError({ message: member.lastError })) return true;
  return isMemberDueByInterval(member, intervalSec, nowMs);
}

/**
 * 只刷新到期账号（按 lastSyncedAt 错开），避免整点齐刷。
 * @param {number} [concurrency]
 * @param {{ trigger?: string }} [ctx]
 */
async function refreshDueMembers(concurrency = 2, ctx = {}) {
  const sec = getServerAutoRefreshSec();
  if (sec <= 0) return [];
  const now = Date.now();
  const members = await getAllMembersInternal();
  const due = members
    .filter((m) => !refreshingIds.has(m.id) && isMemberDue(m, sec, now))
    .sort((a, b) => {
      const ta = a.lastSyncedAt ? Date.parse(a.lastSyncedAt) : 0;
      const tb = b.lastSyncedAt ? Date.parse(b.lastSyncedAt) : 0;
      return ta - tb;
    });
  if (!due.length) return [];

  await writeAppLog('自动刷新', {
    触发: ctx.trigger || '定时扫描',
    到期账号数: due.length,
    总账号数: members.length,
    账号: due.map((m) => memberLogLabel(m)).join('、'),
    更新: `开始刷新 ${due.length} 个到期账号`,
  });

  const queue = [...due];
  const results = [];
  async function worker() {
    while (queue.length) {
      const m = queue.shift();
      if (!m) break;
      results.push(
        await refreshOne(m.id, { source: '自动刷新', trigger: ctx.trigger || '到期' }),
      );
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, queue.length) }, () => worker()),
  );

  const ok = results.filter((r) => r && !r.lastError).length;
  const fail = results.length - ok;
  await writeAppLog('自动刷新', {
    触发: ctx.trigger || '定时扫描',
    完成: true,
    成功: ok,
    失败: fail,
    更新: `完成：成功 ${ok} / 失败 ${fail}`,
  });
  return results;
}

/** @param {number} [concurrency] @param {{ source?: string, trigger?: string }} [ctx] */
async function refreshAll(concurrency = 3, ctx = {}) {
  const members = (await getAllMembersInternal()).sort((a, b) => {
    const aTime = Date.parse(a.lastSyncedAt || '') || 0;
    const bTime = Date.parse(b.lastSyncedAt || '') || 0;
    return aTime - bTime;
  });
  await writeAppLog('全量刷新', {
    来源: ctx.source || '控制台',
    触发: ctx.trigger || '手动',
    账号数: members.length,
    账号: members.map((m) => memberLogLabel(m)).join('、'),
    更新: `开始刷新全部 ${members.length} 个账号`,
  });
  const queue = [...members];
  const results = [];

  async function worker() {
    while (queue.length) {
      const m = queue.shift();
      if (!m) break;
      results.push(
        await refreshOne(m.id, {
          source: ctx.source || '全量刷新',
          trigger: ctx.trigger || '手动',
        }),
      );
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, Math.max(1, members.length)) }, () =>
      worker(),
    ),
  );

  const ok = results.filter((r) => r && !r.lastError).length;
  await writeAppLog('全量刷新', {
    完成: true,
    成功: ok,
    失败: results.length - ok,
    更新: `完成：成功 ${ok} / 失败 ${results.length - ok}`,
  });
  return results;
}

/**
 * 每日清理过期日志文件。
 */
function setupLogPruneSchedule() {
  if (logPruneTimer) {
    clearInterval(logPruneTimer);
    logPruneTimer = null;
  }
  const days = getLogRetentionDays();
  if (days <= 0) return;
  logPruneTimer = setInterval(
    () => {
      Promise.all([pruneOldAppLogs(days), pruneOldLogFiles(days)])
        .then(([, n]) => {
          if (n > 0) {
            writeAppLog('日志清理', { 删除文件数: n, 保留天数: days }).catch(() => {});
          }
        })
        .catch((e) => console.error('日志清理失败:', e?.message || e));
    },
    24 * 3600 * 1000,
  );
}

/**
 * 用各账号最新快照把「昨天」的周期累计%盖进历史，供今日对比与日用量图。
 */
async function archiveAllYesterdayUsagePercents() {
  const members = await getAllMembersInternal();
  let n = 0;
  for (const m of members) {
    if (!m.lastSnapshot) continue;
    const next = archiveYesterdayPercents(m.usagePercentHistory, m.lastSnapshot);
    await setUsagePercentHistory(m.id, next);
    n += 1;
  }
  if (n > 0) {
    await writeAppLog('额度日归档', { 账号数: n });
  }
  return n;
}

/**
 * 对齐本地零点执行额度%归档；之后每 24h 再跑。
 */
function setupUsagePercentArchiveSchedule() {
  if (usagePercentArchiveTimer) {
    clearTimeout(usagePercentArchiveTimer);
    usagePercentArchiveTimer = null;
  }
  if (usagePercentArchiveInterval) {
    clearInterval(usagePercentArchiveInterval);
    usagePercentArchiveInterval = null;
  }
  const delay = msUntilNextLocalMidnight();
  console.log(`额度日归档：${Math.round(delay / 60000)} 分钟后对齐本地零点`);
  usagePercentArchiveTimer = setTimeout(() => {
    archiveAllYesterdayUsagePercents().catch((e) =>
      console.error('额度日归档失败:', e?.message || e),
    );
    usagePercentArchiveInterval = setInterval(
      () => {
        archiveAllYesterdayUsagePercents().catch((e) =>
          console.error('额度日归档失败:', e?.message || e),
        );
      },
      24 * 3600 * 1000,
    );
  }, delay);
}

/** 内部扫描间隔：只负责醒来检查谁到期，不是用户配置。 */
const AUTO_REFRESH_SCAN_SEC = 30;
/** 上个周期预加载扫描间隔（低并发补缺缓存，减轻详情页首开等待）。 */
const PREV_CYCLE_PRELOAD_SCAN_MS = 15 * 60 * 1000;

/**
 * 单账号预加载上个周期（已缓存 / 未到收尾则跳过）。
 * @param {string} id
 */
async function preloadPrevCycleForMemberId(id) {
  if (!id || prevCyclePreloadingIds.has(id) || refreshingIds.has(id)) return null;
  const member = await getMemberInternal(id);
  if (!member || !prevCycleNeedsPreload(member)) return null;
  prevCyclePreloadingIds.add(id);
  try {
    const data = await loadPreviousCycle(member);
    await writeAppLog('上个周期预加载', {
      账号: memberLogLabel(member),
      结果: data.source === 'cursor' || data.source === 'stored' ? '成功' : '本地兜底',
      来源: data.source,
      周期: `${data.startIso} → ${data.endIso}`,
      类型: data.cycleKind === 'weekly' ? '周订' : '月订',
    });
    return data;
  } catch (e) {
    await writeAppLog('上个周期预加载', {
      账号: memberLogLabel(member),
      结果: '失败',
      错误: e?.message || String(e),
    });
    return null;
  } finally {
    prevCyclePreloadingIds.delete(id);
  }
}

/**
 * 扫描缺缓存账号并预加载上个周期。
 * @param {{ trigger?: string }} [ctx]
 */
async function runPrevCyclePreloadPass(ctx = {}) {
  const members = await getAllMembersInternal();
  const due = members.filter(
    (m) => !prevCyclePreloadingIds.has(m.id) && !refreshingIds.has(m.id) && prevCycleNeedsPreload(m),
  );
  if (!due.length) return { due: 0, done: 0, results: [] };
  const batch = due.slice(0, 8);
  await writeAppLog('上个周期预加载', {
    触发: ctx.trigger || '定时扫描',
    到期账号数: due.length,
    更新: `开始预加载 ${batch.length} 个账号`,
  });
  for (const m of batch) prevCyclePreloadingIds.add(m.id);
  try {
    const result = await preloadDuePrevCycles(batch, { concurrency: 1, limit: batch.length });
    const ok = result.results.filter((r) => r.ok).length;
    await writeAppLog('上个周期预加载', {
      触发: ctx.trigger || '定时扫描',
      结果: '完成',
      成功: ok,
      失败: result.results.length - ok,
      账号: result.results.map((r) => r.id).join('、'),
    });
    return result;
  } finally {
    for (const m of batch) prevCyclePreloadingIds.delete(m.id);
  }
}

function setupPrevCyclePreloadSchedule() {
  if (prevCyclePreloadTimer) {
    clearInterval(prevCyclePreloadTimer);
    prevCyclePreloadTimer = null;
  }
  console.log(
    `上个周期预加载：每 ${Math.round(PREV_CYCLE_PRELOAD_SCAN_MS / 60000)} 分钟扫描缺缓存账号`,
  );
  prevCyclePreloadTimer = setInterval(() => {
    runPrevCyclePreloadPass({ trigger: '定时扫描' }).catch((e) =>
      console.error('上个周期预加载失败:', e?.message || e),
    );
  }, PREV_CYCLE_PRELOAD_SCAN_MS);
  // 启动后稍晚跑一轮，避开与自动刷新抢 Cursor
  setTimeout(() => {
    runPrevCyclePreloadPass({ trigger: '启动补载' }).catch((e) =>
      console.error('上个周期预加载启动失败:', e?.message || e),
    );
  }, 90_000);
}

/**
 * 定时扫描到期账号。
 * AUTO_REFRESH_SEC = 每个账号同步用量/events 的周期；点「刷新用量」会立刻刷并重置该周期。
 * 额度重置已过且尚未补刷时会插队补偿。
 */
function setupServerAutoRefresh() {
  if (autoRefreshTimer) {
    clearInterval(autoRefreshTimer);
    autoRefreshTimer = null;
  }
  const sec = getServerAutoRefreshSec();
  if (sec <= 0) {
    console.log('服务端自动刷新：已关闭');
    return;
  }
  console.log(`服务端自动刷新：每账号周期 ${sec} 秒（扫描 ${AUTO_REFRESH_SCAN_SEC} 秒）`);
  autoRefreshTimer = setInterval(() => {
    refreshDueMembers(2, { trigger: '定时扫描' }).catch((e) =>
      writeAppLog('自动刷新', { 结果: '异常', 错误: e?.message || String(e) }),
    );
  }, AUTO_REFRESH_SCAN_SEC * 1000);
  setTimeout(() => {
    refreshDueMembers(2, { trigger: '启动补刷' }).catch((e) =>
      writeAppLog('自动刷新', { 结果: '启动补刷异常', 错误: e?.message || String(e) }),
    );
  }, 3000);
}

/** @param {string} urlPath */
async function serveStatic(urlPath) {
  const safe = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(PUBLIC_DIR, safe === path.sep ? 'index.html' : safe);
  if (!filePath.startsWith(PUBLIC_DIR)) return null;
  try {
    const data = await readFile(filePath);
    const ext = path.extname(filePath);
    return { data, type: MIME[ext] || 'application/octet-stream' };
  } catch {
    return null;
  }
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {string} pathname
 */
function requiresConsoleAuth(pathname, method) {
  if (pathname === '/api/health') return false;
  if (pathname === '/api/auth/login' && method === 'POST') return false;
  if (pathname === '/api/auth/register' && method === 'POST') return false;
  if (pathname === '/api/auth/application-status' && method === 'POST') return false;
  // 扩展侧用 Access Key，不走控制台 Cookie
  if (pathname.startsWith('/api/agent/')) return false;
  // 插件元数据 / 凭安装令牌下载：供一键安装脚本与更新检查
  if (pathname === '/api/extension/meta' && method === 'GET') return false;
  if (pathname === '/api/extension/reporter.vsix' && method === 'GET') return false;
  if (pathname === '/api/extension/install.ps1' && method === 'GET') return false;
  if (pathname.startsWith('/api/')) return true;
  if (
    pathname === '/' ||
    pathname === '/index.html' ||
    pathname === '/detail.html' ||
    pathname === '/user.html'
  ) {
    return true;
  }
  if (
    pathname === '/app.js' ||
    pathname === '/detail.js' ||
    pathname === '/user.js' ||
    pathname === '/shared.js'
  ) {
    return true;
  }
  return false;
}

/**
 * 管理员专属：报表 / 日志 / 用户 / 导出 / 改删名册。
 * 本机导入与 OAuth 添加账号对所有登录用户开放。
 * @param {string} pathname
 * @param {string} method
 */
function requiresAdmin(pathname, method) {
  if (pathname === '/api/config') return true;
  if (pathname === '/api/export/accounts') return true;
  if (pathname.startsWith('/api/users')) return true;
  if (pathname.startsWith('/api/reports')) return true;
  if (pathname === '/api/login-logs') return true;
  if (pathname === '/api/report-logs') return true;
  if (pathname === '/api/upgrade-logs') return true;
  if (pathname === '/api/refresh-all' && method === 'POST') return true;
  const memberWrite = pathname.match(/^\/api\/members\/[^/]+$/);
  if (memberWrite && (method === 'PUT' || method === 'DELETE')) return true;
  // 管理员手动移除账号使用人席位
  if (pathname.match(/^\/api\/members\/[^/]+\/presence$/) && method === 'DELETE') return true;
  return false;
}

/** 这些键改动后需重启进程才生效（存储 / 监听 / 会话签名）。 */
const RESTART_REQUIRED_KEYS = new Set([
  'STORE_DRIVER',
  'DATABASE_URL',
  'PGHOST',
  'PGPORT',
  'PGUSER',
  'PGPASSWORD',
  'PGDATABASE',
  'SQLITE_PATH',
  'HOST',
  'PORT',
  'SESSION_SECRET',
]);

/**
 * 对比 .env 前后内容，返回本次改动中需重启才生效的键名。
 * @param {string} beforeText
 * @param {string} afterText
 */
function restartRequiredKeys(beforeText, afterText) {
  const before = parseEnvFile(beforeText);
  const after = parseEnvFile(afterText);
  const changed = [];
  for (const key of RESTART_REQUIRED_KEYS) {
    if ((before[key] ?? '') !== (after[key] ?? '')) changed.push(key);
  }
  return changed;
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {Buffer} buf
 * @param {string} fileName
 * @param {string} contentType
 */
function sendDownload(res, buf, fileName, contentType) {
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': buf.length,
    'Content-Disposition': `attachment; filename="${fileName}"`,
    'Cache-Control': 'no-store',
    ETag: bufferEtag(buf),
  });
  res.end(buf);
}

/**
 * 取点击切换时的客户端 IP（优先反代头，再退回 socket）。
 * @param {import('node:http').IncomingMessage} req
 */
function clientIpOf(req) {
  const xf = req.headers['x-forwarded-for'];
  if (typeof xf === 'string' && xf.trim()) return xf.split(',')[0].trim();
  if (Array.isArray(xf) && xf[0]) return String(xf[0]).split(',')[0].trim();
  const real = req.headers['x-real-ip'];
  if (typeof real === 'string' && real.trim()) return real.trim();
  return req.socket?.remoteAddress || null;
}

/**
 * @param {import('node:http').IncomingMessage} req
 */
async function assertAdmin(req) {
  const ok = await isAdminUsername(req.consoleUser);
  if (!ok) {
    const err = new Error('需要管理员权限');
    err.status = 403;
    throw err;
  }
}

/** 未登录跳登录页时带上原地址，登录后回到原页面（哈希由浏览器自动保留）。 */
function loginRedirectUrl(url) {
  const next = `${url.pathname}${url.search}`;
  return next === '/' || next === '/index.html'
    ? '/login.html'
    : `/login.html?next=${encodeURIComponent(next)}`;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    const { pathname } = url;
    const method = req.method || 'GET';

    // 未登录访问受保护页：API 401，页面跳转登录。
    if (requiresConsoleAuth(pathname, method)) {
      const session = readSessionFromRequest(req);
      if (!session) {
        if (pathname.startsWith('/api/')) {
          return sendJson(res, 401, { error: '未登录', code: 'UNAUTHORIZED' });
        }
        res.writeHead(302, { Location: loginRedirectUrl(url) });
        res.end();
        return;
      }
      const me = await getPublicUser(session.username);
      if (!me || me.disabled || me.pending) {
        if (pathname.startsWith('/api/')) {
          return sendJson(res, 401, { error: '未登录', code: 'UNAUTHORIZED' });
        }
        res.writeHead(302, { Location: loginRedirectUrl(url) });
        res.end();
        return;
      }
      req.consoleUser = me.username;
      if (requiresAdmin(pathname, method)) {
        await assertAdmin(req);
      }
    }

    if (method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, {
        ok: true,
        store: getStoreDriver(),
        agentAuth: isAccessKeyConfigured(),
        autoRefreshSec: getServerAutoRefreshSec(),
      });
    }

    if (method === 'GET' && pathname === '/api/extension/meta') {
      const meta = await getExtensionBuildMeta();
      const publicBaseUrl = String(process.env.PUBLIC_BASE_URL || '')
        .trim()
        .replace(/\/+$/, '');
      return sendJson(res, 200, {
        ok: true,
        ...meta,
        accessKeyConfigured: isAccessKeyConfigured(),
        publicBaseUrl,
      });
    }

    if (method === 'POST' && pathname === '/api/extension/install-link') {
      const apiBaseUrl = getConfiguredPublicBaseUrl();
      const meta = await getExtensionBuildMeta();
      if (!meta.available) {
        const err = new Error('当前镜像未附带插件资产，请用含扩展构建的镜像重新部署');
        err.status = 503;
        throw err;
      }
      if (!isAccessKeyConfigured()) {
        const err = new Error('未配置 ACCESS_KEY，无法生成与看板一致的插件');
        err.status = 503;
        throw err;
      }
      const operatorUsername = String(req.consoleUser || '').trim();
      const token = issueInstallToken(apiBaseUrl, operatorUsername);
      const vsixPath = `/api/extension/reporter.vsix?token=${encodeURIComponent(token)}`;
      const ps1Path = `/api/extension/install.ps1?token=${encodeURIComponent(token)}`;
      await writeAppLog('签发插件安装链', {
        操作者: req.consoleUser,
        看板地址: apiBaseUrl,
        版本: meta.version,
      });
      return sendJson(res, 200, {
        ok: true,
        apiBaseUrl,
        version: meta.version,
        build: meta.build,
        operatorUsername,
        token,
        vsixUrl: `${apiBaseUrl}${vsixPath}`,
        installPs1Url: `${apiBaseUrl}${ps1Path}`,
        windowsOneLiner: `irm '${apiBaseUrl}${ps1Path}' | iex`,
        macOneLiner: renderInstallSh({ downloadUrl: `${apiBaseUrl}${vsixPath}` }),
      });
    }

    if (method === 'GET' && pathname === '/api/extension/reporter.vsix') {
      const token = String(url.searchParams.get('token') || '');
      const row = consumeInstallToken(token);
      if (!row) {
        // 已登录管理员也可直接拉（面板调试）
        const session = readSessionFromRequest(req);
        if (!session || !(await isAdminUsername(session.username))) {
          return sendJson(res, 401, { error: '安装令牌无效或已过期', code: 'INSTALL_TOKEN' });
        }
        const apiBaseUrl = getConfiguredPublicBaseUrl();
        const packed = await buildPatchedVsix({
          apiBaseUrl,
          operatorUsername: session.username,
        });
        await recordPluginInstall(session.username, packed);
        return sendDownload(
          res,
          packed.buffer,
          packed.fileName,
          'application/octet-stream',
        );
      }
      const packed = await buildPatchedVsix({
        apiBaseUrl: row.apiBaseUrl,
        operatorUsername: row.operatorUsername,
      });
      await recordPluginInstall(row.operatorUsername, packed);
      return sendDownload(res, packed.buffer, packed.fileName, 'application/octet-stream');
    }

    if (method === 'GET' && pathname === '/api/extension/install.ps1') {
      const token = String(url.searchParams.get('token') || '');
      const row = getInstallToken(token);
      if (!row) {
        return sendJson(res, 401, { error: '安装令牌无效或已过期', code: 'INSTALL_TOKEN' });
      }
      const meta = await getExtensionBuildMeta();
      const downloadUrl = `${row.apiBaseUrl}/api/extension/reporter.vsix?token=${encodeURIComponent(token)}`;
      const ps1 = renderInstallPs1({
        downloadUrl,
        version: meta.version,
        build: meta.build,
      });
      const buf = Buffer.from(ps1, 'utf8');
      return sendDownload(res, buf, 'install-cursor-team-usage-reporter.ps1', 'text/plain; charset=utf-8');
    }

    if (method === 'POST' && pathname === '/api/auth/login') {
      if (!allowAttempt(`login:${peerIp(req)}`, 30, 10 * 60 * 1000)) {
        const err = new Error('尝试过于频繁，请稍后再试');
        err.status = 429;
        throw err;
      }
      const body = await readBody(req);
      const user = await authenticateUser(body?.username, body?.password);
      if (!user) {
        await recordLoginEvent({
          username: body?.username,
          ok: false,
          ip: clientIpOf(req),
          userAgent: req.headers['user-agent'],
        });
        const err = new Error('用户名或密码错误');
        err.status = 401;
        throw err;
      }
      const token = issueSessionToken(user.username);
      setSessionCookie(res, token);
      await writeAppLog('登录', {
        用户: user.username,
        角色: user.role,
        IP: clientIpOf(req) || undefined,
      });
      await recordLoginEvent({
        username: user.username,
        ok: true,
        role: user.role,
        ip: clientIpOf(req),
        userAgent: req.headers['user-agent'],
      });
      return sendJson(res, 200, {
        ok: true,
        username: user.username,
        role: user.role,
        mustChangePassword: Boolean(user.mustChangePassword),
      });
    }

    if (method === 'POST' && pathname === '/api/auth/register') {
      if (!allowAttempt(`register:${peerIp(req)}`, 10, 10 * 60 * 1000)) {
        const err = new Error('申请过于频繁，请稍后再试');
        err.status = 429;
        throw err;
      }
      const body = await readBody(req);
      const user = await registerUser({
        username: body?.username,
        password: body?.password,
      });
      const application = await createApplication(user.username);
      await writeAppLog('注册申请', {
        用户: user.username,
        IP: clientIpOf(req) || undefined,
      });
      return sendJson(res, 201, {
        ok: true,
        user,
        token: application.token,
        message: '已提交注册申请，请等待管理员审批后再登录',
      });
    }

    if (method === 'POST' && pathname === '/api/auth/application-status') {
      const body = await readBody(req);
      const view = await lookupApplication(body?.token);
      if (!view) return sendJson(res, 404, { error: '未找到申请', status: 'unknown' });
      return sendJson(res, 200, view);
    }

    if (method === 'POST' && pathname === '/api/auth/logout') {
      clearSessionCookie(res);
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'GET' && pathname === '/api/auth/me') {
      const session = readSessionFromRequest(req);
      if (!session) return sendJson(res, 401, { error: '未登录', code: 'UNAUTHORIZED' });
      const me = await getPublicUser(session.username);
      if (!me || me.disabled || me.pending) {
        return sendJson(res, 401, { error: '未登录', code: 'UNAUTHORIZED' });
      }
      const [extMeta, plugin] = await Promise.all([
        getExtensionBuildMeta(),
        getPluginClientView(me.username),
      ]);
      const latestPluginVersion = extMeta.version || null;
      return sendJson(res, 200, {
        username: me.username,
        role: me.role,
        mustChangePassword: await mustChangePasswordFor(me.username),
        guideCompleted: me.guideCompleted,
        expiringWithinDays: getExpiringWithinDays(),
        expiringWithinDaysWeekly: getExpiringWithinDaysWeekly(),
        blockSpeedingSwitch: getBlockSpeedingSwitch(),
        blockSpeedingSwitchAdminExempt: getBlockSpeedingSwitchAdminExempt(),
        plugin,
        latestPluginVersion,
        pluginGate: buildPluginGate(plugin, latestPluginVersion),
      });
    }

    if (method === 'GET' && pathname === '/api/config') {
      const configPath = getConfigPath();
      let text = '';
      try {
        text = await readFile(configPath, 'utf8');
      } catch {
        /* 文件缺失时返回空文本，前端仍可填写 */
      }
      return sendJson(res, 200, {
        path: configPath,
        text,
        blockSpeedingSwitch: getBlockSpeedingSwitch(),
        blockSpeedingSwitchAdminExempt: getBlockSpeedingSwitchAdminExempt(),
        seatLimits: getAccountUserLimits(),
        expiringWithinDays: getExpiringWithinDays(),
        expiringWithinDaysWeekly: getExpiringWithinDaysWeekly(),
        autoRefreshSec: getServerAutoRefreshSec(),
        logRetentionDays: getLogRetentionDays(),
        notify: getNotifyConfig(),
      });
    }

    if (method === 'POST' && pathname === '/api/config') {
      const body = await readBody(req);
      const text = String(body?.text ?? '');
      const configPath = getConfigPath();
      let beforeText = '';
      try {
        beforeText = await readFile(configPath, 'utf8');
      } catch {
        /* 首次尚无 .env */
      }
      const restartKeys = restartRequiredKeys(beforeText, text);
      try {
        await copyFile(configPath, `${configPath}.bak`);
      } catch {
        /* 无旧文件可备份时忽略 */
      }
      await writeFile(configPath, text, 'utf8');
      await reloadAppConfig();
      setupServerAutoRefresh();
      setupLogPruneSchedule();
      setupExpiringNotifySchedule();
      await writeAppLog('更新配置', {
        操作者: req.consoleUser,
        文件: configPath,
        需重启: restartKeys.length ? restartKeys.join('、') : undefined,
      });
      return sendJson(res, 200, {
        ok: true,
        blockSpeedingSwitch: getBlockSpeedingSwitch(),
        blockSpeedingSwitchAdminExempt: getBlockSpeedingSwitchAdminExempt(),
        seatLimits: getAccountUserLimits(),
        expiringWithinDays: getExpiringWithinDays(),
        expiringWithinDaysWeekly: getExpiringWithinDaysWeekly(),
        restartRequired: restartKeys,
      });
    }

    if (method === 'POST' && pathname === '/api/auth/change-password') {
      const session = readSessionFromRequest(req);
      if (!session) {
        const err = new Error('未登录');
        err.status = 401;
        throw err;
      }
      const body = await readBody(req);
      const user = await changeOwnPassword(session.username, String(body?.password || ''));
      await writeAppLog('改密', { 用户: session.username });
      return sendJson(res, 200, { ok: true, user });
    }

    if (method === 'POST' && pathname === '/api/auth/complete-guide') {
      const session = readSessionFromRequest(req);
      if (!session) {
        const err = new Error('未登录');
        err.status = 401;
        throw err;
      }
      const user = await completeGuideFor(session.username);
      return sendJson(res, 200, { ok: true, user });
    }

    if (method === 'GET' && pathname === '/api/users') {
      await assertAdmin(req);
      const users = await listPublicUsers();
      const presence = await listPresenceByUsername();
      const plugins = await listPluginClientViews();
      // 席位里的账号名是上报时快照，展示用号池里的最新别名与邮箱
      const memberById = new Map((await listMembers()).map((m) => [m.id, m]));
      return sendJson(
        res,
        200,
        {
          users: users.map((user) => ({
            ...user,
            activeAccounts: (presence[user.username] || []).map((row) => {
              const member = memberById.get(row.memberId);
              return {
                ...row,
                memberDisplayName: member?.displayName || row.memberDisplayName,
                memberEmail: member?.email || null,
              };
            }),
            plugin: plugins[user.username] || null,
          })),
        },
      );
    }

    // 人员详情：全员可读（勿挂在 /api/users 下，避免被管理员写接口规则挡住）
    const peopleMatch = pathname.match(/^\/api\/people\/([^/]+)$/);
    if (method === 'GET' && peopleMatch) {
      const personUsername = decodeURIComponent(peopleMatch[1]);
      const detail = await getPersonDetail(personUsername);
      // 上报记录仅管理员可见；切换记录全员可见
      if (!(await isAdminUsername(req.consoleUser))) detail.reports = null;
      return sendJson(res, 200, detail);
    }

    if (method === 'GET' && pathname === '/api/login-logs') {
      await assertAdmin(req);
      const limit = Number(url.searchParams.get('limit') || 200);
      return sendJson(res, 200, { logs: await listLoginEvents(limit) });
    }

    if (method === 'GET' && pathname === '/api/report-logs') {
      await assertAdmin(req);
      const limit = Number(url.searchParams.get('limit') || 200);
      return sendJson(res, 200, { logs: await listReportEvents(limit) });
    }

    // 管理员手动测企微推送（无候选也会发一条说明）
    if (method === 'POST' && pathname === '/api/notify/test') {
      await assertAdmin(req);
      const result = await runExpiringNotify({ force: true });
      await writeAppLog('企微推送测试', {
        操作者: req.consoleUser,
        账号数: result.count,
        跳过: result.skipped || undefined,
      });
      return sendJson(res, 200, result);
    }

    if (method === 'POST' && pathname === '/api/users') {
      await assertAdmin(req);
      const body = await readBody(req);
      const user = await createUser({
        username: body?.username,
        password: body?.password,
        role: body?.role,
      });
      await writeAppLog('创建用户', {
        操作者: req.consoleUser,
        用户: user.username,
        角色: user.role,
      });
      return sendJson(res, 201, { user });
    }

    const userMatch = pathname.match(
      /^\/api\/users\/([^/]+)(\/reset-password|\/approve|\/reject)?$/,
    );
    if (userMatch) {
      await assertAdmin(req);
      const username = decodeURIComponent(userMatch[1]);
      const suffix = userMatch[2] || '';
      if (method === 'POST' && suffix === '/reset-password') {
        const body = await readBody(req);
        const user = await resetUserPassword(username, String(body?.password || ''));
        await writeAppLog('重置密码', { 操作者: req.consoleUser, 用户: user.username });
        return sendJson(res, 200, { user });
      }
      if (method === 'POST' && suffix === '/approve') {
        const user = await approveUser(username);
        await markApplication(user.username, 'approved');
        await writeAppLog('同意注册', { 操作者: req.consoleUser, 用户: user.username });
        return sendJson(res, 200, { user });
      }
      if (method === 'POST' && suffix === '/reject') {
        await markApplication(username, 'rejected');
        await forgetPluginClient(username);
        await rejectUser(username);
        await writeAppLog('拒绝注册', { 操作者: req.consoleUser, 用户: username });
        return sendJson(res, 200, { ok: true });
      }
      if (method === 'PUT' && !suffix) {
        const body = await readBody(req);
        const patch = {};
        if (body?.role != null) patch.role = body.role;
        if (body?.disabled != null) patch.disabled = body.disabled;
        if (body?.alias != null) patch.alias = body.alias;
        const user = await updateUser(username, patch);
        await writeAppLog('更新用户', {
          操作者: req.consoleUser,
          用户: user.username,
          角色: user.role,
          禁用: user.disabled,
        });
        return sendJson(res, 200, { user });
      }
      if (method === 'DELETE' && !suffix) {
        await markApplication(username, 'removed');
        await forgetPluginClient(username);
        await removeUser(username);
        await writeAppLog('删除用户', { 操作者: req.consoleUser, 用户: username });
        return sendJson(res, 200, { ok: true });
      }
    }

    if (method === 'GET' && pathname === '/api/switch-logs') {
      const limit = Number(url.searchParams.get('limit') || 100);
      const logs = await listAccountSwitchLogs({ limit });
      const aliasByUser = new Map(
        (await listPublicUsers()).map((u) => [
          String(u.username || '').toLowerCase(),
          String(u.alias || '').trim(),
        ]),
      );
      return sendJson(res, 200, {
        logs: logs.map((log) => {
          const username = String(log.operatorUsername || '').trim();
          const alias = aliasByUser.get(username.toLowerCase()) || '';
          return {
            ...log,
            operatorAlias: alias || null,
            operatorLabel: alias ? `${username}（${alias}）` : username || '—',
          };
        }),
      });
    }

    if (method === 'GET' && pathname === '/api/refresh-logs') {
      await assertAdmin(req);
      const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get('limit') || 300)));
      const logs = await listAppLogs(limit, ['刷新', '自动刷新', '全量刷新']);
      return sendJson(res, 200, { logs });
    }

    if (method === 'GET' && pathname === '/api/upgrade-logs') {
      await assertAdmin(req);
      const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get('limit') || 200)));
      const logs = await listAppLogs(limit, ['插件升级']);
      return sendJson(res, 200, { logs });
    }

    if (method === 'GET' && pathname === '/api/reports/previous-cycle') {
      await assertAdmin(req);
      const members = await getAllMembersInternal();
      // 打开报表时用本地事件按最新口径重算已缓存摘要（纠正旧版「花费=价值」）
      await Promise.all(
        members.map(async (m) => {
          try {
            const fresh = await refreshPrevCycleSummaryFromLocal(m);
            if (fresh) m.prevCycleSummary = fresh;
          } catch {
            /* 单账号失败不影响整表 */
          }
        }),
      );
      return sendJson(res, 200, buildPreviousCycleReport(members));
    }

    if (method === 'POST' && pathname === '/api/reports/previous-cycle/preload') {
      await assertAdmin(req);
      const result = await runPrevCyclePreloadPass({ trigger: '报表手动预加载' });
      const members = await getAllMembersInternal();
      await Promise.all(
        members.map(async (m) => {
          try {
            const fresh = await refreshPrevCycleSummaryFromLocal(m);
            if (fresh) m.prevCycleSummary = fresh;
          } catch {
            /* ignore */
          }
        }),
      );
      return sendJson(res, 200, {
        preload: result,
        report: buildPreviousCycleReport(members),
      });
    }

    if (method === 'GET' && pathname === '/api/reports/switches') {
      await assertAdmin(req);
      const limit = Number(url.searchParams.get('limit') || 500);
      const report = await getSwitchReport({ limit });
      const aliasByUser = new Map(
        (await listPublicUsers()).map((u) => [
          String(u.username || '').toLowerCase(),
          String(u.alias || '').trim(),
        ]),
      );
      const withAlias = (username) => {
        const name = String(username || '').trim() || '—';
        const alias = aliasByUser.get(name.toLowerCase()) || '';
        return alias ? `${name}（${alias}）` : name;
      };
      return sendJson(res, 200, {
        ...report,
        operators: (report.operators || []).map((row) => ({
          ...row,
          operatorLabel: withAlias(row.username),
        })),
        recent: (report.recent || []).map((log) => {
          const username = String(log.operatorUsername || '').trim();
          const alias = aliasByUser.get(username.toLowerCase()) || '';
          return {
            ...log,
            operatorAlias: alias || null,
            operatorLabel: alias ? `${username}（${alias}）` : username || '—',
          };
        }),
      });
    }

    // 轻量在线心跳：IDE 开着即可，不读会话、不写上报日志
    if (method === 'POST' && pathname === '/api/agent/heartbeat') {
      assertAccessKey(req);
      const body = await readBody(req);
      const { username: operatorUsername, reason } = await checkOperator(
        body?.operatorUsername,
        body?.operatorProof,
      );
      if (!operatorUsername) {
        return sendJson(res, 401, {
          error: `插件使用人校验失败（${reason}），请在看板重新安装插件`,
          code: 'OPERATOR_PROOF',
        });
      }
      const view = await recordPluginHeartbeat(operatorUsername, {
        version: body?.pluginVersion,
        build: body?.pluginBuild,
        hostname: body?.hostname,
      });
      if (!view) {
        return sendJson(res, 404, { error: '尚未安装个性化插件', code: 'PLUGIN_NOT_INSTALLED' });
      }
      const meta = await getExtensionBuildMeta();
      const localVer = normalizePluginVersion(body?.pluginVersion);
      const update = Boolean(
        meta.available && localVer && isNewerVersion(meta.version, localVer),
      );
      return sendJson(res, 200, {
        ok: true,
        online: true,
        heartbeatAt: view.heartbeatAt,
        update,
        version: meta.version,
      });
    }

    if (method === 'POST' && pathname === '/api/agent/report') {
      assertAccessKey(req);
      const body = await readBody(req);
      const sessionToken = String(body?.sessionToken || '').trim();
      if (!sessionToken) throw new Error('缺少 sessionToken');
      const parsedSession = sessionFromCookie(sessionToken);
      if (!parsedSession) throw new Error('会话 Token 无效');
      const { username: operatorUsername, reason: operatorReason } = await checkOperator(
        body?.operatorUsername,
        body?.operatorProof,
      );
      if (!operatorUsername) {
        return sendJson(res, 401, {
          error: `插件使用人校验失败（${operatorReason}），请在看板重新安装插件`,
          code: 'OPERATOR_PROOF',
        });
      }
      // Token 决策：探活 → 是否允许写入 → 是否覆写 → 是否刷新；全过程写应用日志。
      const existingByUser = await findMemberByUserId(parsedSession.userId);
      const sameCookie = Boolean(
        existingByUser?.cookieValue && existingByUser.cookieValue === parsedSession.cookieValue,
      );
      const knownDead = Boolean(
        sameCookie &&
          existingByUser?.lastError &&
          isCursorAuthFailure({ message: existingByUser.lastError }),
      );
      const hadPrev = Boolean(existingByUser?.prevCookieValue);
      const probe = await probeCursorSessionAuth(parsedSession.cookieValue);
      const useless = uselessReportReason({
        hasExisting: Boolean(existingByUser),
        sameCookie,
        knownDead,
        probe,
      });
      if (useless) {
        if (useless === 'unauth' || useless === 'unverified' || useless === 'same-dead') {
          await writeAppLog('上报', {
            账号: existingByUser ? memberLogLabel(existingByUser) : parsedSession.userId,
            操作:
              useless === 'unverified'
                ? '拒绝未验证Token'
                : useless === 'same-dead'
                  ? '拒绝已知失效Token'
                  : '拒绝无效Token',
            探活: probeResultLabel(probe),
            同票: sameCookie ? '是' : '否',
            覆写Token: '否',
            保留prev: hadPrev ? '是' : '无',
            原因:
              useless === 'unverified'
                ? '看板访问Cursor超时或异常，禁止换票'
                : useless === 'same-dead'
                  ? '号池已记会话失效且票未变'
                  : 'Cursor确认会话已吊销',
            使用人: operatorUsername || undefined,
            主机名: body?.hostname || undefined,
            邮箱: body?.email || undefined,
            插件版本: body?.pluginVersion || undefined,
          });
        }
        return sendJson(res, 409, {
          ok: false,
          error:
            useless === 'unverified'
              ? '未能向 Cursor 确认会话有效，已拒绝上报'
              : '本机会话已失效，已拒绝上报',
          code: 'TOKEN_REJECTED',
        });
      }
      const cookieChanged = Boolean(
        existingByUser?.cookieValue && existingByUser.cookieValue !== parsedSession.cookieValue,
      );
      // upsert：新建=上报来源；已有账号续 Token，不覆盖人工显示名/主机名
      const { member, created, manualProtected } = await upsertMemberBySession({
        sessionToken,
        refreshToken: body?.refreshToken,
        displayName: body?.displayName,
        email: body?.email,
        hostname: body?.hostname,
      });
      // 切换后席位粘住；仅「切换完成之后才开始」的上报可改席位（旧插件无时间戳仍按上报）
      const applyPresence = await shouldApplyReportPresence(
        body?.hostname,
        body?.clientStartedAt,
      );
      if (applyPresence) {
        await recordAccountPresence({
          memberId: member.id,
          memberDisplayName: member.displayName,
          hostname: body?.hostname,
          username: operatorUsername,
          label: operatorUsername || body?.displayName || body?.hostname,
        });
      }
      if (operatorUsername) {
        await recordPluginReport(operatorUsername, {
          version: body?.pluginVersion,
          build: body?.pluginBuild,
          hostname: body?.hostname,
        });
      }
      const overwriteLabel = created
        ? '新建'
        : sameCookie
          ? '否(同票)'
          : cookieChanged
            ? '是(换票)'
            : '否';
      await writeAppLog(created ? '注册' : '上报', {
        账号: memberLogLabel(member),
        操作: created
          ? '新建账号'
          : sameCookie
            ? '续席位(同票)'
            : manualProtected
              ? '续期Token(人工号)'
              : '更新Token',
        探活: probeResultLabel(probe),
        同票: sameCookie ? '是' : '否',
        覆写Token: overwriteLabel,
        保留prev: cookieChanged ? '是(写入prev)' : hadPrev ? '保持' : '无',
        来源: member.source || undefined,
        使用人: operatorUsername || undefined,
        使用人校验: operatorUsername ? undefined : `失败(${operatorReason})`,
        声明使用人: !operatorUsername && body?.operatorUsername ? body.operatorUsername : undefined,
        主机名: body?.hostname || member?.hostname || undefined,
        邮箱: body?.email || member?.email || undefined,
        显示名请求: body?.displayName || undefined,
        插件版本: body?.pluginVersion || undefined,
        插件构建: body?.pluginBuild || undefined,
        席位: applyPresence ? undefined : '保留切换(上报早于切换)',
      });
      const shouldRefresh = body?.refresh !== false;
      // 同票且探活未知：只续席位，不刷用量，避免网络抖动把好号刷成异常
      const skipRefresh = sameCookie && probe !== true;
      let refreshed = member;
      if (shouldRefresh && member?.id && !skipRefresh) {
        refreshed = await refreshOne(member.id, {
          source: created ? '注册' : '上报',
          trigger: '上报后刷新',
        });
        // 探活通过但整页刷新仍鉴权失败：还原上一份 Token，避免坏上报盖掉能用的会话
        if (
          cookieChanged &&
          refreshed?.lastError &&
          isCursorAuthFailure({ message: refreshed.lastError })
        ) {
          const restored = await rollbackMemberSession(member.id);
          if (restored) {
            await writeAppLog('上报', {
              账号: memberLogLabel(member),
              操作: '回滚Token',
              探活: probeResultLabel(probe),
              覆写Token: '回滚至prev',
              保留prev: '已清空',
              原因: '换票后刷新仍鉴权失败',
              使用人: operatorUsername || undefined,
              主机名: body?.hostname || undefined,
              邮箱: body?.email || undefined,
              插件版本: body?.pluginVersion || undefined,
            });
            refreshed = await refreshOne(member.id, {
              source: '上报',
              trigger: 'Token回滚',
            });
          }
        }
      } else if (skipRefresh) {
        await writeAppLog('上报', {
          账号: memberLogLabel(member),
          操作: '跳过刷新',
          探活: probeResultLabel(probe),
          同票: '是',
          覆写Token: '否',
          原因: '同票且探活未确认，避免网络抖动标异常',
          使用人: operatorUsername || undefined,
          主机名: body?.hostname || undefined,
          插件版本: body?.pluginVersion || undefined,
        });
      }
      await recordReportEvent({
        operatorUsername,
        memberId: member.id,
        memberDisplayName: member.displayName,
        memberEmail: body?.email || member.email || null,
        hostname: String(body?.hostname || '').trim() || null,
        hostRemark: String(body?.displayName || '').trim() || null,
        pluginVersion: String(body?.pluginVersion || '').trim() || null,
        pluginBuild: String(body?.pluginBuild || '').trim() || null,
        ok: !refreshed?.lastError,
        error: refreshed?.lastError || null,
      });
      // 上报路径顺带清超额审计行，控制表体积（席位不按时间过期）
      await pruneOperationalData({ appLogRetentionDays: getLogRetentionDays() }).catch(() => {});
      return sendJson(res, created ? 201 : 200, {
        ok: true,
        created,
        member: refreshed,
        hostname: body?.hostname || null,
        operatorVerified: Boolean(operatorUsername),
        operatorError: operatorUsername ? null : operatorReason,
      });
    }

    // 无本地 home 备份时：按成员表首次上报 hostname 找回本机原账号
    if (method === 'GET' && pathname === '/api/agent/home-account') {
      assertAccessKey(req);
      const hostname = String(url.searchParams.get('hostname') || '').trim();
      if (!hostname) {
        const err = new Error('缺少 hostname');
        err.status = 400;
        throw err;
      }
      const home = await resolveHomeAccountForHostname(hostname);
      if (!home) {
        return sendJson(res, 200, { ok: true, found: false, hostname });
      }
      return sendJson(res, 200, {
        ok: true,
        found: true,
        hostname,
        memberId: home.memberId,
        displayName: home.displayName,
        email: home.email,
        auth: home.auth,
      });
    }

    if (method === 'POST' && pathname === '/api/agent/switch/claim') {
      assertAccessKey(req);
      const body = await readBody(req);
      const claimed = await claimAccountSwitch({
        ticketId: body?.ticketId,
        hostname: body?.hostname,
      });
      await writeAppLog('切换领取', {
        操作者: claimed.operatorUsername,
        账号: claimed.displayName,
        主机名: body?.hostname || undefined,
        票据: claimed.ticketId,
      });
      return sendJson(res, 200, { ok: true, ...claimed });
    }

    if (method === 'GET' && pathname === '/api/agent/extension/vsix') {
      assertAccessKey(req);
      const apiBaseUrl = getConfiguredPublicBaseUrl();
      const operatorUsername = await trustedOperatorName(
        req.headers['x-console-user'],
        req.headers['x-operator-proof'],
      );
      if (!operatorUsername) {
        return sendJson(res, 401, { error: '插件使用人签名无效', code: 'OPERATOR_PROOF' });
      }
      const packed = await buildPatchedVsix({
        apiBaseUrl,
        operatorUsername,
      });
      await recordPluginInstall(operatorUsername, packed);
      return sendDownload(res, packed.buffer, packed.fileName, 'application/octet-stream');
    }

    // 插件/Hook 安装完成后回报升级审计（下载 alone 不算升级成功）
    if (method === 'POST' && pathname === '/api/agent/plugin/upgrade') {
      assertAccessKey(req);
      const body = await readBody(req);
      const operatorUsername = await trustedOperatorName(
        body?.operatorUsername,
        body?.operatorProof,
      );
      if (!operatorUsername) {
        return sendJson(res, 401, { error: '插件使用人签名无效', code: 'OPERATOR_PROOF' });
      }
      const sourceRaw = String(body?.source || '').trim();
      const source =
        sourceRaw === 'hook' ||
        sourceRaw === 'ide' ||
        sourceRaw === 'manual' ||
        sourceRaw === 'gate'
          ? sourceRaw
          : 'unknown';
      const fields = await recordPluginUpgrade({
        operatorUsername,
        source,
        ok: body?.ok !== false,
        fromVersion: body?.fromVersion,
        toVersion: body?.toVersion,
        hostname: body?.hostname,
        error: body?.error,
        build: body?.build,
      });
      return sendJson(res, 200, { ok: true, fields });
    }

    if (method === 'POST' && pathname === '/api/agent/switch/result') {
      assertAccessKey(req);
      const body = await readBody(req);
      const log = await finishAccountSwitch({
        logId: body?.logId,
        ok: body?.ok !== false,
        error: body?.error,
        hostname: body?.hostname,
      });
      if (log.status === 'success') {
        await recordAccountPresence({
          memberId: log.memberId,
          memberDisplayName: log.memberDisplayName,
          hostname: log.hostname,
          username: log.operatorUsername,
          label: log.operatorUsername || log.hostname,
        });
      }
      await writeAppLog('切换结果', {
        操作者: log.operatorUsername,
        账号: log.memberDisplayName || log.memberEmail || log.memberId,
        主机名: log.hostname || undefined,
        结果: log.status,
        错误: log.error || undefined,
      });
      await pruneOperationalData({ appLogRetentionDays: getLogRetentionDays() }).catch(() => {});
      return sendJson(res, 200, { ok: true, log });
    }

    // 恢复本机：无票据，扩展写完 auth 后直接落切换日志
    if (method === 'POST' && pathname === '/api/agent/switch/restore') {
      assertAccessKey(req);
      const body = await readBody(req);
      const operatorUsername = await trustedOperatorName(
        body?.operatorUsername,
        body?.operatorProof,
      );
      if (!operatorUsername) {
        return sendJson(res, 401, { error: '插件使用人签名无效', code: 'OPERATOR_PROOF' });
      }
      const log = await recordHomeAccountRestore({
        operatorUsername,
        hostname: body?.hostname,
        email: body?.email,
        userId: body?.userId,
        memberId: body?.memberId,
        ok: body?.ok !== false,
        error: body?.error,
      });
      if (log.status === 'success' && log.memberId) {
        await recordAccountPresence({
          memberId: log.memberId,
          memberDisplayName: log.memberDisplayName,
          hostname: log.hostname,
          username: log.operatorUsername,
          label: log.operatorUsername || log.hostname,
        });
      }
      await writeAppLog('恢复本机账号', {
        操作者: log.operatorUsername,
        账号: log.memberDisplayName || log.memberEmail || log.memberId,
        主机名: log.hostname || undefined,
        结果: log.status,
        错误: log.status === 'failed' ? log.error || undefined : undefined,
      });
      await pruneOperationalData({ appLogRetentionDays: getLogRetentionDays() }).catch(() => {});
      return sendJson(res, 200, { ok: true, log });
    }

    if (method === 'GET' && pathname === '/api/usage/today-models') {
      const now = Date.now();
      const startMs = localDayStartMs(now);
      const endMs = now + 1;
      const model = String(url.searchParams.get('model') || '').trim();
      const allMembers = await listMembers();
      const freeIds = allMembers.filter((m) => isFreePlan(m)).map((m) => m.id);
      if (model) {
        const rows = await aggregateUsageModelAccountsInRange(model, startMs, endMs, freeIds);
        const memberById = new Map(allMembers.map((m) => [m.id, m]));
        return sendJson(res, 200, {
          model,
          startMs,
          endMs,
          accounts: rows
            .map((r) => ({
              member: memberById.get(r.memberId) || { id: r.memberId },
              tokens: r.tokens,
            }))
            .filter((r) => r.tokens > 0),
        });
      }
      const models = await aggregateUsageModelsInRange(startMs, endMs, freeIds);
      return sendJson(res, 200, { startMs, endMs, models });
    }

    if (method === 'GET' && pathname === '/api/members') {
      const named = applyPresenceDisplayNames(
        await enrichMembersWithPresence(await listMembers()),
        new Map(
          (await listPublicUsers())
            .filter((user) => user.alias)
            .map((user) => [user.username.toLowerCase(), user.alias]),
        ),
      );
      // 列表也按本地事件校正今日用量（官方事件接口失败时快照可能被写成 0）
      const members = await Promise.all(
        named.map((m) => enrichPublicMemberFromEvents(m).then((row) => row || m)),
      );
      const recommended = recommendSwitchMember(members);
      return sendJson(res, 200, {
        members,
        summary: buildTeamSummary(members),
        recommendedSwitchId: recommended?.id || null,
      });
    }

    if (method === 'GET' && pathname === '/api/local-session') {
      return sendJson(res, 200, await probeLocalCursorSession());
    }

    if (method === 'POST' && pathname === '/api/members/oauth/start') {
      if (!allowAttempt(`oauth-start:${peerIp(req)}`, 20, 10 * 60 * 1000)) {
        return sendJson(res, 429, { error: '发起登录过于频繁，请稍后再试' });
      }
      const body = await readBody(req);
      const started = startCursorOAuthLogin({
        displayName: body?.displayName,
        memberId: body?.memberId,
      });
      await writeAppLog('OAuth登录', {
        步骤: '开始',
        更新账号: body?.memberId ? String(body.memberId) : undefined,
      });
      return sendJson(res, 200, started);
    }

    if (method === 'GET' && pathname === '/api/members/oauth/poll') {
      // 20 分钟窗口、约 2s 一次；放宽避免等浏览器时被限流
      if (!allowAttempt(`oauth-poll:${peerIp(req)}`, 400, 20 * 60 * 1000)) {
        return sendJson(res, 429, { error: '轮询过于频繁，请稍后再试' });
      }
      const loginId = String(url.searchParams.get('loginId') || '').trim();
      if (!loginId) throw new Error('缺少 loginId');
      const polled = await pollCursorOAuthLogin(loginId);
      if (polled.status !== 'done') {
        return sendJson(res, 200, {
          status: polled.status,
          error: polled.error || undefined,
        });
      }
      // 认领后再入池：并发 poll 拿 busy→pending，失败可释放重试，成功再删会话
      const claim = beginClaimCursorOAuthLogin(loginId);
      if (!claim || claim.status === 'busy') {
        return sendJson(res, 200, { status: 'pending' });
      }
      try {
        const got = claim.result;
        const displayName = String(got.displayName || '').trim() || got.email || 'Cursor';
        const typedName = String(got.typedDisplayName || '').trim();
        const session = sessionFromCookie(got.cookieValue);
        const existing =
          (got.memberId && (await getMemberInternal(got.memberId))) ||
          (session?.userId ? await findMemberByUserId(session.userId) : null);
        let member;
        let created = false;
        let source;
        if (existing?.id) {
          // 名册已有同一 Cursor 账号：续 Token；仅用户填了显示名才改名
          /** @type {{ sessionToken: string, displayName?: string, refreshToken?: string }} */
          const patch = { sessionToken: got.cookieValue, refreshToken: got.refreshToken };
          if (typedName) patch.displayName = typedName;
          member = await updateMember(existing.id, patch);
          source = 'OAuth更新';
        } else {
          member = await addMember({
            displayName,
            sessionToken: got.cookieValue,
            refreshToken: got.refreshToken,
          });
          created = true;
          source = 'OAuth登录';
        }
        await writeAppLog('添加账号', {
          账号: memberLogLabel(member),
          来源: source,
          邮箱: got.email || undefined,
        });
        claim.consume();
        // 用量拉取可能数分钟；先回 done 关掉「等待登录」，后台再刷
        void refreshOne(member.id, {
          source: '添加账号',
          trigger: source,
        }).catch((e) => {
          console.warn('[oauth] 后台刷新失败', member.id, e?.message || e);
        });
        return sendJson(res, created ? 201 : 200, {
          status: 'done',
          member: toPublicMember(member),
          email: got.email || null,
          created,
        });
      } catch (e) {
        claim.release();
        throw e;
      }
    }

    if (method === 'POST' && pathname === '/api/members') {
      const body = await readBody(req);
      if (!body?.fromLocalCursor) {
        const err = new Error('请使用本机导入或 OAuth 登录添加账号');
        err.status = 400;
        throw err;
      }
      const local = await resolveLocalCursorSession();
      if (!local) throw new Error('本机未找到有效的 Cursor 登录态');
      const typedName = String(body.displayName || '').trim();
      const displayName = typedName || local.email || local.userId;
      const memberId = String(body.memberId || '').trim();
      const existing =
        (memberId && (await getMemberInternal(memberId))) ||
        (local.userId ? await findMemberByUserId(local.userId) : null);
      let member;
      let created = false;
      let source;
      if (existing?.id) {
        /** @type {{ sessionToken: string, displayName?: string, refreshToken?: string }} */
        const patch = { sessionToken: local.cookieValue, refreshToken: local.refreshToken };
        if (typedName) patch.displayName = typedName;
        member = await updateMember(existing.id, patch);
        source = local.renewed ? '本机导入更新(已续期)' : '本机导入更新';
      } else {
        member = await addMember({
          displayName,
          sessionToken: local.cookieValue,
          refreshToken: local.refreshToken,
        });
        created = true;
        source = local.renewed ? '本机导入(已续期)' : '本机导入';
      }
      await writeAppLog('添加账号', {
        账号: memberLogLabel(member),
        来源: source,
      });
      // 与 OAuth 同：入池成功立刻返回，用量后台刷，避免对话框长时间卡住
      void refreshOne(member.id, {
        source: '添加账号',
        trigger: source,
      }).catch((e) => {
        console.warn('[local-import] 后台刷新失败', member.id, e?.message || e);
      });
      return sendJson(res, created ? 201 : 200, {
        member: toPublicMember(member),
        created,
        local: {
          email: local.email,
          expiresAt: local.exp ? new Date(local.exp * 1000).toISOString() : null,
          renewed: Boolean(local.renewed),
        },
      });
    }

    if (method === 'GET' && pathname === '/api/export/accounts') {
      const members = await getAllMembersInternal();
      return sendJson(res, 200, {
        app: 'cursor-team-usage',
        exportedAt: new Date().toISOString(),
        members: members.map((m) => ({
          displayName: m.displayName,
          email: m.email ?? m.lastSnapshot?.email ?? null,
          userId: m.userId,
          sessionToken: m.cookieValue,
          createdAt: m.createdAt,
          updatedAt: m.updatedAt,
        })),
      });
    }

    const memberMatch = pathname.match(
      /^\/api\/members\/([^/]+)(\/refresh|\/usage-events|\/previous-cycle|\/cycle-range|\/user-rules|\/switch|\/presence)?$/,
    );
    if (memberMatch) {
      const id = decodeURIComponent(memberMatch[1]);
      const suffix = memberMatch[2] || '';

      if (method === 'DELETE' && suffix === '/presence') {
        await assertAdmin(req);
        const hostname = String(url.searchParams.get('hostname') || '').trim();
        if (!hostname) throw new Error('缺少 hostname');
        const removed = await removeMemberPresence(id, hostname);
        if (!removed) {
          const err = new Error('该使用人不在此账号席位上');
          err.status = 404;
          throw err;
        }
        await writeAppLog('移除使用人', {
          操作者: req.consoleUser,
          账号: id,
          主机名: hostname,
        });
        return sendJson(res, 200, { ok: true });
      }

      if (method === 'GET' && !suffix) {
        const member = await getMemberInternal(id);
        if (!member) throw new Error('成员不存在');
        const publicMember = await enrichPublicMemberFromEvents(member);
        try {
          const rows = await listBillingCycles(id, { limit: 2 });
          publicMember.billingCycles = await resolveDetailBillingCycles(member, rows);
        } catch {
          publicMember.billingCycles = { current: null, previous: null };
        }
        return sendJson(res, 200, { member: publicMember });
      }

      if (method === 'GET' && suffix === '/usage-events') {
        const member = await getMemberInternal(id);
        if (!member) throw new Error('成员不存在');
        const days = Number(url.searchParams.get('days') || 7);
        const page = Number(url.searchParams.get('page') || 1);
        const pageSize = Number(url.searchParams.get('pageSize') || 50);
        const model = String(url.searchParams.get('model') || '').trim();
        const forceSync =
          url.searchParams.get('sync') === '1' || url.searchParams.get('sync') === 'true';
        let syncError = null;
        try {
          await ensureMemberUsageEventsSynced(id, member.cookieValue, { force: forceSync });
        } catch (syncErr) {
          // 上游 401 不能抛出去，否则详情页会把看板登录态清掉。
          console.warn('[usage-events] sync 失败', id, syncErr?.message || syncErr);
          syncError = syncErr?.message || String(syncErr);
        }
        const data = await listUsageEvents(id, { days, model, page, pageSize });
        return sendJson(res, 200, { ...data, fromCache: true, syncError });
      }

      if (method === 'GET' && suffix === '/previous-cycle') {
        const member = await getMemberInternal(id);
        if (!member) throw new Error('成员不存在');
        return sendJson(res, 200, await loadPreviousCycle(member));
      }

      if (method === 'GET' && suffix === '/cycle-range') {
        const member = await getMemberInternal(id);
        if (!member) throw new Error('成员不存在');
        const startRaw = url.searchParams.get('start') || url.searchParams.get('from');
        const endRaw = url.searchParams.get('end') || url.searchParams.get('to');
        const startMs = Number(startRaw) || Date.parse(String(startRaw || ''));
        const endMs = Number(endRaw) || Date.parse(String(endRaw || ''));
        return sendJson(res, 200, await loadCycleRange(member, { startMs, endMs }));
      }

      if (method === 'GET' && suffix === '/user-rules') {
        const member = await getMemberInternal(id);
        if (!member) throw new Error('成员不存在');
        try {
          return sendJson(res, 200, { rules: await fetchUserRules(member.cookieValue) });
        } catch (e) {
          // 上游 401 原样透传会被前端当成看板登录失效而跳登录页
          throw new Error(`拉取用户规则失败：${e?.message || e}`);
        }
      }

      if (method === 'POST' && suffix === '/refresh') {
        const member = await refreshOne(id, { source: '控制台', trigger: '单账号刷新' });
        return sendJson(res, 200, { member });
      }
      if (method === 'POST' && suffix === '/switch') {
        const result = await createAccountSwitch({
          memberId: id,
          operatorUsername: String(req.consoleUser || ''),
          clientIp: clientIpOf(req),
        });
        await writeAppLog('切换发起', {
          操作者: req.consoleUser,
          账号: result.member.displayName || result.member.email || result.member.id,
          票据: result.ticketId,
          IP: clientIpOf(req) || undefined,
        });
        return sendJson(res, 200, result);
      }
      if (method === 'PUT' && !suffix) {
        await assertAdmin(req);
        const body = await readBody(req);
        const member = await updateMember(id, body);
        return sendJson(res, 200, { member });
      }
      if (method === 'DELETE' && !suffix) {
        await assertAdmin(req);
        // 只从号池摘掉；席位一并清，不碰 Cursor/插件本机授权
        const cleared = await clearPresenceForMember(id);
        await deleteMember(id);
        await writeAppLog('删除账号', {
          操作者: req.consoleUser,
          账号: id,
          清席位: cleared || undefined,
        });
        return sendJson(res, 200, { ok: true, clearedPresence: cleared });
      }
    }

    if (method === 'POST' && pathname === '/api/refresh-all') {
      const members = await refreshAll(1, { source: '控制台', trigger: '刷新用量' });
      return sendJson(res, 200, {
        members,
        summary: buildTeamSummary(members.map((m) => m || {}).filter(Boolean)),
      });
    }

    if (method === 'GET' || method === 'HEAD') {
      if (pathname === '/' || pathname === '/index.html') {
        if (!readSessionFromRequest(req)) {
          res.writeHead(302, { Location: loginRedirectUrl(url) });
          res.end();
          return;
        }
      }
      const rel = pathname === '/' ? '/index.html' : pathname;
      if (!PUBLIC_STATIC.has(rel) && requiresConsoleAuth(rel, method) && !readSessionFromRequest(req)) {
        res.writeHead(302, { Location: loginRedirectUrl(url) });
        res.end();
        return;
      }
      const file = await serveStatic(rel);
      if (file) {
        // 前端无构建版本号：每次协商缓存，发版后浏览器立即拿到新 JS/CSS
        const etag = bufferEtag(file.data);
        const headers = { 'Content-Type': file.type, 'Cache-Control': 'no-cache', ETag: etag, ...SECURITY_HEADERS };
        if (req.headers['if-none-match'] === etag) {
          res.writeHead(304, headers);
          res.end();
          return;
        }
        res.writeHead(200, headers);
        res.end(method === 'HEAD' ? undefined : file.data);
        return;
      }
      return sendJson(res, 404, { error: 'Not found' });
    }

    sendJson(res, 405, { error: 'Method not allowed' });
  } catch (e) {
    sendJson(res, caughtHttpStatus(e), { error: e?.message || String(e), code: e?.code });
  }
});

await loadAppConfig();
// .env 加载后再挂代理，否则容器内 HTTP_PROXY 进不了 process.env
const { applyHttpProxyFromEnv } = await import('./http-proxy.js');
const httpProxyInfo = applyHttpProxyFromEnv();
({ host: HOST, port: PORT } = getListenConfig());
if (
  !['127.0.0.1', '::1', 'localhost'].includes(HOST) &&
  getAccessKey() === DEFAULT_ACCESS_KEY
) {
  throw new Error('对外监听时必须设置非默认 ACCESS_KEY');
}
// 控制台账号、席位与审计侧表同库，须先开库再写应用日志。
await initStore();
await initAppLog();
await initUsers();
await hydratePresenceFromAppLog();
// 席位以库为准：启动时用切换/上报审计把归属纠正写回，之后靠插件上报与人工维护
const presenceReconciled = await reconcilePresenceFromActivity().catch((e) => {
  console.warn('[presence] 纠正写库失败:', e?.message || e);
  return 0;
});
if (presenceReconciled) {
  console.log(`[presence] 已纠正写库 ${presenceReconciled} 条席位`);
}
setupServerAutoRefresh();
setupPrevCyclePreloadSchedule();
setupLogPruneSchedule();
setupUsagePercentArchiveSchedule();
setupExpiringNotifySchedule();

server.listen(PORT, HOST, async () => {
  console.log(`cursor-team-usage → http://${HOST}:${PORT}`);
  console.log(`存储：${getStoreDriver()}`);
  if (httpProxyInfo.enabled) {
    console.log(
      `出站代理：${httpProxyInfo.httpsProxy || httpProxyInfo.httpProxy}` +
        (httpProxyInfo.noProxy ? `（NO_PROXY=${httpProxyInfo.noProxy}）` : ''),
    );
  } else {
    console.log('出站代理：未配置（直连）');
  }
  console.log(
    `插件上报鉴权：${isAccessKeyConfigured() ? '已启用 Access Key' : '未配置（/api/agent/report 不可用）'}`,
  );
  console.log('控制台登录：支持多用户；默认 admin / admin（首次登录须改密）');
  await writeAppLog('启动', {
    地址: `http://${HOST}:${PORT}`,
    存储: getStoreDriver(),
    出站代理: httpProxyInfo.enabled
      ? httpProxyInfo.httpsProxy || httpProxyInfo.httpProxy
      : '直连',
    自动刷新秒: getServerAutoRefreshSec(),
    日志保留天: getLogRetentionDays(),
    插件鉴权: isAccessKeyConfigured() ? '已启用' : '未配置',
  });
});
