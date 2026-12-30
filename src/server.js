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
  getMaxComputers24h,
  getStoreDriver,
  loadAppConfig,
  parseEnvFile,
  reloadAppConfig,
} from './config.js';
import { assertAccessKey, isAccessKeyConfigured } from './access-key.js';
import { getAppRelease } from './app-release.js';
import {
  caughtHttpStatus,
  fetchMemberSnapshotWithRetry,
  fetchMemberSubscription,
  fetchUserRules,
  isCursorAuthFailure,
  isDeviceBoundRefreshToken,
  isTransientCursorError,
  renewCookieIfNeeded,
} from './cursor-api.js';
import {
  isArchivedMember,
  isPaidSubscription,
  shouldProbeSubscriptionOnly,
  shouldReviveArchived,
  shouldSkipUsageRefresh,
} from './member-archive.js';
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
  resolveUsageEventsFetchWindow,
  prevCycleNeedsPreload,
  refreshPrevCycleSummaryFromLocal,
} from './usage-events-sync.js';
import { buildPreviousCycleReport } from './prev-cycle-report.js';
import { buildSubscriptionReport } from './subscription-report.js';
import { isFreePlan } from '../public/shared.js';
import { reportedUserId, sessionFromCookie, tokenExpiresAtIso } from './auth.js';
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
  sessionMatchesPassword,
  setSessionCookie,
} from './session-auth.js';
import {
  addMember,
  aggregateTeamUsageHoursInRange,
  aggregateUsageHoursInRange,
  aggregateUsageModelAccountsInRange,
  aggregateUsageModelsInRange,
  deleteHostActivitySince,
  deleteMember,
  findMemberByUserId,
  getAllMembersInternal,
  getConsoleUser,
  getMemberInternal,
  getUsageEventsMeta,
  markUsageEventsCatchup,
  loadAccountPresenceMap,
  initStore,
  countAppLogs,
  listAppLogs,
  listMembers,
  listMemberSessions,
  listUsageEvents,
  summarizeTeamUsageEventsInRange,
  summarizeUsageEventsInRange,
  pruneOperationalData,
  listBillingCycles,
  savePlanProbe,
  saveSyncResult,
  setMemberArchived,
  setMemberAssignedUsers,
  setUsagePercentHistory,
  toPublicMember,
  updateMember,
} from './store.js';
import { resolveDetailBillingCycles } from './member-billing-cycles.js';
import { attachAddedByLabels, backfillMemberAddedBy } from './member-added-by.js';
import { localDayStartMs, todayUsageReportFromRows, usage24hHourWindow, usage24hReportFromRows } from './usage-events.js';
import {
  archiveYesterdayPercents,
  msUntilNextLocalMidnight,
} from './usage-percent-history.js';
import {
  addSeatSession,
  enrichMemberSessions,
  enrichMembersSessions,
  probeMemberSeatTickets,
  recycleSeatForMemberHost,
  recycleSeatTicket,
  occupySeatForReportedHost,
  recycleSeatsForHostname,
  releaseAllStaleReservations,
  syncConsoleSessionFromMember,
} from './member-sessions.js';
import {
  canOperatorQueryHomeAccount,
  claimAccountSwitch,
  createAccountSwitch,
  finishAccountSwitch,
  getSwitchReport,
  attachNextSwitchLogs,
  countAccountSwitchLogs,
  listAccountSwitchLogs,
  recommendSwitchMember,
  recordHomeAccountRestore,
  resolveHomeAccountForHostname,
  sweepExpiredTickets,
  switchPrecheck,
} from './account-switch.js';
import {
  decideSwitchApproval,
  listApprovalsFor,
  needsSwitchApproval,
  requestSwitchApproval,
} from './switch-approval.js';
import {
  computerNextSlotAt,
  computerQuotaFields,
  computerUsageDevices,
  loadComputerUsage,
  resetComputerUsageCache,
} from './computer-quota.js';
import {
  applyPresenceDisplayNames,
  enrichMembersWithPresence,
  getMemberCapacity,
  hydratePresenceFromAppLog,
  listPresenceByUsername,
  recordAccountPresence,
  reconcilePresenceFromActivity,
  releaseLoggedOutPresence,
  removeMemberPresence,
  clearPresenceForMember,
  shouldApplyReportPresence,
} from './account-presence.js';
import { countLoginEvents, listLoginEvents, recordLoginEvent } from './login-log.js';
import { createApplication, lookupApplication, markApplication } from './applications.js';
import { verifyOperatorUsername } from './operator-proof.js';
import {
  buildPluginGate,
  forgetPluginClient,
  getPluginClientView,
  listPluginClientViews,
  normalizePluginVersion,
  recordPluginHeartbeat,
  recordPluginHookVerify,
  recordPluginInstall,
  recordPluginReport,
} from './plugin-clients.js';
import { recordPluginUpgrade } from './plugin-upgrade.js';
import { countReportEvents, listReportEvents, listReportEventsForStats, normalizeHookFire, recordReportEvent } from './report-log.js';
import { buildPresenceReport, PRESENCE_REPORT_DAYS } from './presence-report.js';
import { REPORT_EVENTS_MAX, cleanLogQuery } from './store-side-data.js';
import { pushSwitchApprovalNotice, runExpiringNotify, setupExpiringNotifySchedule } from './notify.js';
import { getPersonDetail } from './people.js';
import { dailyUserUsage, memberTurnUsage, recordTurnUsage, todayUsageByUser } from './turn-usage.js';
import {
  approveUser,
  authenticateUser,
  changeOwnPassword,
  completeGuideFor,
  markGuideSeenFor,
  createUser,
  getPublicUser,
  initUsers,
  isAdminUsername,
  listPublicUsers,
  mustChangePasswordFor,
  registerUser,
  rejectUser,
  removeUser,
  requestPasswordReset,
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

/**
 * 同一操作拆成多条时用 步骤 区分，便于按时间线追查卡在哪一步。
 * @param {string} action
 * @param {string} step
 * @param {Record<string, unknown>} [fields]
 */
async function logAppStep(action, step, fields = {}) {
  await writeAppLog(action, { 步骤: step, ...fields });
}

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
  '/reset.html',
  '/reset.js',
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
/** @type {ReturnType<typeof setInterval> | null} */
let switchSweepTimer = null;
/** 正在刷新的成员，避免上报与定时器重复拉同一账号。 */
const refreshingIds = new Set();
/** @type {Map<string, { untilMs: number, failCount: number }>} 账号级刷新 hold（进程内，重启清空） */
const refreshHoldById = new Map();
/** 用量快照全局并发上限：所有入口共用这一条队列。 */
const REFRESH_CONCURRENCY = 2;
let refreshSlotsUsed = 0;
/** @type {Array<() => void>} */
const refreshSlotWaiters = [];
/** 自动扫描进行中则跳过下一轮，避免两轮队列叠在一起。 */
let autoRefreshPassRunning = false;

/**
 * 占用一个刷新名额；满员时按到达顺序排队。
 */
async function acquireRefreshSlot() {
  if (refreshSlotsUsed < REFRESH_CONCURRENCY) {
    refreshSlotsUsed += 1;
    return;
  }
  await new Promise((resolve) => refreshSlotWaiters.push(resolve));
}

/**
 * 把名额交给下一位排队者；没人等才真正空出来。
 */
function releaseRefreshSlot() {
  const next = refreshSlotWaiters.shift();
  if (next) next();
  else refreshSlotsUsed -= 1;
}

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
 * 席位和本机账号只认该使用人已登记的插件主机，请求里自报的 hostname 不能改绑。
 * @param {string} operatorUsername
 * @param {unknown} requested
 */
async function operatorBoundHostname(operatorUsername, requested) {
  const plugin = await getPluginClientView(operatorUsername);
  const locked = String(plugin?.hostname || '').trim();
  if (locked) return locked;
  return String(requested || '').trim();
}

/**
 * 校验控制台 Cookie：账号仍有效且口令指纹匹配。给不走 requiresConsoleAuth 的下载口用。
 * @param {import('node:http').IncomingMessage} req
 */
async function readValidConsoleAccount(req) {
  const session = readSessionFromRequest(req);
  if (!session) return null;
  const account = await getConsoleUser(session.username);
  if (
    !account ||
    account.disabled ||
    account.pending ||
    !sessionMatchesPassword(session, account.passwordHash)
  ) {
    return null;
  }
  return account;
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
  // 脚本只许本站；进度条宽度仍走内联 style。本机桥和 blob 下载要单独放行。
  'Content-Security-Policy':
    "default-src 'self' blob:; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' http://127.0.0.1:3781 http://localhost:3781; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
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

  const active = members.filter((m) => !isArchivedMember(m));
  for (const m of active) {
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
    memberCount: active.length,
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
 * 临期/鉴权失败时换票并写回名册；每次真正打到换票（成功或失败）都落「续票」日志，冷却与未临期不记。
 * @param {string} id
 * @param {string} cookieValue
 * @param {{ force?: boolean, trigger?: string }} [opts]
 */
async function renewMemberCookie(id, cookieValue, opts = {}) {
  const member = await getMemberInternal(id);
  const force = opts.force === true;
  const logBase = {
    账号: memberLogLabel(member),
    触发: opts.trigger || (force ? '鉴权失败强制续票' : '临期主动续票'),
    原有效期: tokenExpiresAtIso(cookieValue) || undefined,
    票型: isDeviceBoundRefreshToken(member?.refreshToken) ? '设备绑定(session_rt_)' : undefined,
  };
  let next;
  try {
    next = await renewCookieIfNeeded(cookieValue, { force, refreshToken: member?.refreshToken });
  } catch (e) {
    await logAppStep('续票', '请求换票', logBase);
    await writeAppLog('续票', { ...logBase, 步骤: '完成', 结果: '失败', 错误: e?.message || String(e) });
    throw e;
  }
  // 冷却与未临期不打日志：刷新路径每次都会进来，记了会刷屏。
  if (!next) return cookieValue;
  await logAppStep('续票', '请求换票', logBase);
  if ('error' in next) {
    await writeAppLog('续票', { ...logBase, 步骤: '完成', 结果: '失败', 错误: next.error.message });
    return cookieValue;
  }
  if (!next.cookieValue || next.cookieValue === cookieValue) {
    await writeAppLog('续票', { ...logBase, 步骤: '完成', 结果: '未换票' });
    return cookieValue;
  }
  await logAppStep('续票', '写回名册', logBase);
  await updateMember(id, { sessionToken: next.cookieValue, refreshToken: next.refreshToken });
  await logAppStep('续票', '同步控制台票', logBase);
  await syncConsoleSessionFromMember(id);
  await writeAppLog('续票', {
    ...logBase,
    步骤: '完成',
    结果: '成功',
    新有效期: tokenExpiresAtIso(next.cookieValue) || undefined,
  });
  return next.cookieValue;
}

/**
 * 拉到快照后：落事件、本地校正、写同步结果。步骤日志跟刷新同一条时间线。
 * @param {string} id
 * @param {any} snapshot
 * @param {{ 账号: string, 来源: string, 触发?: string }} logBase
 */
async function persistRefreshSnapshot(id, snapshot, logBase) {
  const fetchedEvents = Array.isArray(snapshot._usageEvents) ? snapshot._usageEvents.length : 0;
  await logAppStep('刷新', '落库用量事件', { ...logBase, 拉取记录数: fetchedEvents });
  // 先落事件再存快照，避免 _usageEvents 进 last_snapshot。
  const persistedEvents = await persistSnapshotUsageEvents(id, snapshot);
  await logAppStep('刷新', '本地校正用量', {
    ...logBase,
    落库记录数: persistedEvents.upserted,
  });
  // 落库后按本地事件校正周期（纠正分页截断）；官方今日为空时再回填今日。
  try {
    // 增量拉事件后快照里的今日/周期可能偏低，强制用本地库重算。
    const filled = await fillSnapshotSpendFromLocalEvents(id, snapshot, { force: true });
    if (filled.filled && fetchedEvents === 0) {
      console.warn(
        '[usage-events] 官方事件为空，已用本地库回填',
        id,
        filled.reason,
        filled.todayTokens != null ? `tokens=${filled.todayTokens}` : '',
      );
    }
    await logAppStep('刷新', '本地回填完成', {
      ...logBase,
      回填: filled.filled ? filled.reason || '是' : '否',
    });
  } catch (fillErr) {
    console.warn('[usage-events] 本地回填失败', id, fillErr?.message || fillErr);
    await logAppStep('刷新', '本地回填失败', {
      ...logBase,
      错误: fillErr?.message || String(fillErr),
    });
  }
  await logAppStep('刷新', '保存用量快照', logBase);
  const result = await saveSyncResult(id, { snapshot });
  refreshHoldById.delete(id);
  return { fetchedEvents, persistedEvents, result };
}

/**
 * 只问套餐并落库；鉴权失败时强制续票再问一次。
 * @param {string} id
 * @param {string} cookieValue
 * @param {Record<string, unknown>} logBase
 */
async function probeMemberPlan(id, cookieValue, logBase) {
  const run = async (cookie) => {
    const probe = await fetchMemberSubscription(cookie);
    const saved = await savePlanProbe(id, probe);
    refreshHoldById.delete(id);
    return { ok: true, probe, cookieValue: cookie, result: saved };
  };
  try {
    await logAppStep('刷新', '探测订阅', logBase);
    return await run(cookieValue);
  } catch (e) {
    let probeErr = e;
    if (isCursorAuthFailure(probeErr)) {
      try {
        const renewed = await renewMemberCookie(id, cookieValue, { force: true });
        if (renewed && renewed !== cookieValue) {
          await logAppStep('刷新', '续票后探测订阅', logBase);
          return await run(renewed);
        }
      } catch (renewErr) {
        probeErr = renewErr || probeErr;
      }
    }
    const msg = probeErr?.message || String(probeErr);
    const latest = await getMemberInternal(id);
    noteRefreshFailure(id, probeErr, { auth: isCursorAuthFailure(probeErr) });
    if (isTransientCursorError(probeErr) && latest?.lastSnapshot) {
      await writeAppLog('刷新', {
        ...logBase,
        步骤: '完成',
        结果: '网络抖动(保留上次)',
        更新: '订阅探测失败，保留上次',
        错误: msg,
      });
      return { ok: false, result: latest ? toPublicMember(latest) : null };
    }
    const result = await savePlanProbe(id, { error: msg });
    await writeAppLog('刷新', {
      ...logBase,
      步骤: '完成',
      结果: '失败',
      更新: '订阅探测失败',
      错误: msg,
    });
    return { ok: false, result };
  }
}

/** @param {string} id @param {{ source?: string, trigger?: string }} [ctx] */
async function refreshOne(id, ctx = {}) {
  if (refreshingIds.has(id)) {
    const current = await getMemberInternal(id);
    await logAppStep('刷新', '跳过', {
      账号: current ? memberLogLabel(current) : id,
      来源: ctx.source || '未知',
      触发: ctx.trigger || undefined,
      原因: '同一账号正在刷新',
    });
    return current ? toPublicMember(current) : null;
  }
  refreshingIds.add(id);
  const source = ctx.source || '未知';
  const trigger = ctx.trigger || '';
  let label = id;
  let slotted = false;
  let skipSeatProbe = false;
  try {
    await acquireRefreshSlot();
    slotted = true;
    const member = await getMemberInternal(id);
    if (!member) throw new Error('成员不存在');
    label = memberLogLabel(member);
    const logBase = { 账号: label, 来源: source, 触发: trigger || undefined };
    await logAppStep('刷新', '开始', logBase);
    if (shouldSkipUsageRefresh(member) && source !== '添加账号') {
      skipSeatProbe = true;
      await writeAppLog('刷新', {
        ...logBase,
        步骤: '完成',
        结果: '跳过',
        更新: '票据失效，不刷新用量',
      });
      return toPublicMember(member);
    }
    let cookieValue = member.cookieValue;
    let tokenRenewed = false;
    try {
      // 临期一周内主动换票，避免休眠跨过 exp 后整批鉴权失败。
      const before = cookieValue;
      await logAppStep('刷新', '检查临期续票', logBase);
      cookieValue = await renewMemberCookie(id, cookieValue);
      tokenRenewed = cookieValue !== before;
      if (tokenRenewed) await logAppStep('刷新', '临期续票成功', logBase);
    } catch (renewErr) {
      // 主动换票失败不阻断：仍用旧票拉一次，鉴权失败再强制换。
      await logAppStep('刷新', '临期续票失败(继续用旧票)', {
        ...logBase,
        错误: renewErr?.message || String(renewErr),
      });
    }
    const latestForPlan = (await getMemberInternal(id)) || member;
    if (shouldProbeSubscriptionOnly(latestForPlan)) {
      const wasArchived = isArchivedMember(latestForPlan);
      const wasFree = isFreePlan(latestForPlan);
      const probed = await probeMemberPlan(id, cookieValue, logBase);
      if (!probed.ok) {
        skipSeatProbe = true;
        return probed.result;
      }
      cookieValue = probed.cookieValue;
      const afterProbe = (await getMemberInternal(id)) || latestForPlan;
      const revive = shouldReviveArchived(
        {
          ...afterProbe,
          archived: wasArchived,
          lastError: latestForPlan.lastError,
          planName: latestForPlan.planName,
          membershipType: latestForPlan.membershipType,
          lastSnapshot: latestForPlan.lastSnapshot,
        },
        probed.probe,
      );
      const upgradedFree = !wasArchived && wasFree && isPaidSubscription(probed.probe);
      if (revive) {
        await setMemberArchived(id, false);
        await logAppStep('刷新', '归档账号恢复订阅，重新入池', logBase);
      }
      if (!revive && !upgradedFree) {
        skipSeatProbe = true;
        await writeAppLog('刷新', {
          ...logBase,
          步骤: '完成',
          结果: '成功',
          更新: `仅探测订阅 ${probed.probe.planName || probed.probe.membershipType || ''}`.trim(),
        });
        return probed.result;
      }
      await logAppStep('刷新', '已恢复订阅，改拉用量', logBase);
    }
    try {
      await logAppStep('刷新', '拉取用量快照', logBase);
      const eventsWindow = await resolveUsageEventsFetchWindow(id);
      const snapshot = await fetchMemberSnapshotWithRetry(cookieValue, {
        eventsStartMs: eventsWindow.startMs,
      });
      const persisted = await persistRefreshSnapshot(id, snapshot, logBase);
      const eventsFailed = Array.isArray(snapshot?.warnings)
        && snapshot.warnings.some((w) => String(w).startsWith('用量事件'));
      if ((eventsWindow.catchup || !eventsWindow.watermark) && !eventsFailed) {
        await markUsageEventsCatchup(id);
      }
      const updateBits = ['用量快照'];
      if (tokenRenewed) updateBits.push('已续期 Token');
      if (persisted.fetchedEvents > 0 || persisted.persistedEvents.upserted > 0) {
        updateBits.push(
          `事件拉取 ${persisted.fetchedEvents} / 落库 ${persisted.persistedEvents.upserted}`,
        );
      }
      if (Array.isArray(snapshot?.warnings) && snapshot.warnings.length) {
        updateBits.push(`警告 ${snapshot.warnings.length} 项`);
      }
      await writeAppLog('刷新', {
        ...logBase,
        步骤: '完成',
        结果: '成功',
        更新: updateBits.join('；'),
        拉取记录数: persisted.fetchedEvents,
        落库记录数: persisted.persistedEvents.upserted,
        同步时间: persisted.result?.lastSyncedAt || snapshot?.syncedAt,
        可选接口警告:
          Array.isArray(snapshot?.warnings) && snapshot.warnings.length
            ? snapshot.warnings.join(' | ')
            : undefined,
      });
      // 刷新可能刚跨周期：异步预加载上个周期，不挡主路径
      queueMicrotask(() => {
        preloadPrevCycleForMemberId(id).catch(() => {});
      });
      return persisted.result;
    } catch (e) {
      let refreshErr = e;
      if (isCursorAuthFailure(refreshErr)) {
        // 更新票据可能赶在这次旧票刷新中途完成，失败不能把刚清掉的异常写回去
        const latest = await getMemberInternal(id);
        if (latest?.cookieValue && latest.cookieValue !== cookieValue) {
          await logAppStep('刷新', '票据已更新，改用新票重拉', logBase);
          try {
            cookieValue = latest.cookieValue;
            const eventsWindow = await resolveUsageEventsFetchWindow(id);
            const snapshot = await fetchMemberSnapshotWithRetry(cookieValue, {
              eventsStartMs: eventsWindow.startMs,
            });
            const persisted = await persistRefreshSnapshot(id, snapshot, logBase);
            const eventsFailed = Array.isArray(snapshot?.warnings)
              && snapshot.warnings.some((w) => String(w).startsWith('用量事件'));
            if ((eventsWindow.catchup || !eventsWindow.watermark) && !eventsFailed) {
              await markUsageEventsCatchup(id);
            }
            await writeAppLog('刷新', {
              ...logBase,
              步骤: '完成',
              结果: '成功',
              更新: `票据更新后重拉；用量快照；事件拉取 ${persisted.fetchedEvents} / 落库 ${persisted.persistedEvents.upserted}`,
              拉取记录数: persisted.fetchedEvents,
              落库记录数: persisted.persistedEvents.upserted,
              同步时间: persisted.result?.lastSyncedAt || snapshot?.syncedAt,
            });
            queueMicrotask(() => {
              preloadPrevCycleForMemberId(id).catch(() => {});
            });
            return persisted.result;
          } catch (retryErr) {
            refreshErr = retryErr;
          }
        }
      }
      if (isCursorAuthFailure(refreshErr)) {
        await logAppStep('刷新', '鉴权失败，强制续票', {
          ...logBase,
          错误: refreshErr?.message || String(refreshErr),
        });
        try {
          const renewed = await renewMemberCookie(id, cookieValue, { force: true });
          if (renewed && renewed !== cookieValue) {
            await logAppStep('刷新', '续票后重拉用量快照', logBase);
            const eventsWindow = await resolveUsageEventsFetchWindow(id);
            const snapshot = await fetchMemberSnapshotWithRetry(renewed, {
              eventsStartMs: eventsWindow.startMs,
            });
            const persisted = await persistRefreshSnapshot(id, snapshot, logBase);
            const eventsFailed = Array.isArray(snapshot?.warnings)
              && snapshot.warnings.some((w) => String(w).startsWith('用量事件'));
            if ((eventsWindow.catchup || !eventsWindow.watermark) && !eventsFailed) {
              await markUsageEventsCatchup(id);
            }
            await writeAppLog('刷新', {
              ...logBase,
              步骤: '完成',
              结果: '成功',
              更新: `鉴权失败后已续期 Token；用量快照；事件拉取 ${persisted.fetchedEvents} / 落库 ${persisted.persistedEvents.upserted}`,
              拉取记录数: persisted.fetchedEvents,
              落库记录数: persisted.persistedEvents.upserted,
              同步时间: persisted.result?.lastSyncedAt || snapshot?.syncedAt,
            });
            return persisted.result;
          }
        } catch (renewErr) {
          const msg = renewErr?.message || refreshErr?.message || String(refreshErr);
          noteRefreshFailure(id, renewErr || refreshErr, { auth: true });
          const result = await saveSyncResult(id, { error: msg });
          await writeAppLog('刷新', {
            ...logBase,
            步骤: '完成',
            结果: '失败',
            更新: 'Token 续期失败',
            错误: msg,
          });
          return result;
        }
      }
      const msg = refreshErr?.message || String(refreshErr);
      const keepSnapshot = isTransientCursorError(refreshErr) && Boolean(member.lastSnapshot);
      noteRefreshFailure(id, refreshErr, { auth: isCursorAuthFailure(refreshErr) });
      const result = await saveSyncResult(id, { error: msg, transient: keepSnapshot });
      await writeAppLog('刷新', {
        ...logBase,
        步骤: '完成',
        结果: keepSnapshot ? '网络抖动(保留上次)' : '失败',
        更新: keepSnapshot ? '保留上次快照' : '未更新',
        错误: msg,
      });
      return result;
    }
  } finally {
    // 席位票跟用量刷新同周期探活，吊销能在下一轮显示待补；失败不挡刷新结果
    try {
      if (skipSeatProbe) {
        await logAppStep('刷新', '跳过席位探活', { 账号: label, 来源: source, 触发: trigger || undefined });
      } else {
        await logAppStep('刷新', '探活席位票', { 账号: label, 来源: source, 触发: trigger || undefined });
        const probe = await probeMemberSeatTickets(id);
        for (const item of probe?.recycled || []) {
          await writeAppLog('回收票据', {
            步骤: '完成',
            操作者: '系统巡检',
            账号: label,
            票据: item.tokenKey,
            主机名: item.hostname || undefined,
            使用人: item.username || undefined,
            原因: item.reason,
            注销: item.logoutError || undefined,
          });
        }
        await logAppStep('刷新', '探活席位完成', {
          账号: label,
          来源: source,
          触发: trigger || undefined,
          探活: probe?.probed ?? 0,
          失效: probe?.dead ?? 0,
          回收: probe?.deleted || undefined,
        });
      }
    } catch (probeErr) {
      await logAppStep('刷新', '探活席位失败', {
        账号: label,
        来源: source,
        触发: trigger || undefined,
        错误: probeErr?.message || String(probeErr),
      });
    }
    if (slotted) releaseRefreshSlot();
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
  // 归档 / Free 只探测订阅：票据失效也要按周期再问，可能已经恢复
  if (shouldProbeSubscriptionOnly(member)) {
    return isMemberDueByInterval(member, intervalSec, nowMs);
  }
  // 鉴权失败等人工换票；自动扫描再打只会白烧 401。
  if (member.lastError && isCursorAuthFailure({ message: member.lastError })) return false;
  // 瞬时错误红条尽快再试，不必等满同步周期（仍受上方 hold 约束）
  if (member.lastError && isTransientCursorError({ message: member.lastError })) return true;
  return isMemberDueByInterval(member, intervalSec, nowMs);
}

/**
 * 只刷新到期账号（按 lastSyncedAt 错开），避免整点齐刷。
 * @param {number} [concurrency]
 * @param {{ trigger?: string }} [ctx]
 */
async function refreshDueMembers(concurrency = REFRESH_CONCURRENCY, ctx = {}) {
  const sec = getServerAutoRefreshSec();
  if (sec <= 0) return [];
  if (autoRefreshPassRunning) return [];
  autoRefreshPassRunning = true;
  try {
    return await refreshDueMembersPass(concurrency, ctx);
  } finally {
    autoRefreshPassRunning = false;
  }
}

/**
 * 到期账号按上次同步时间入队，由固定并发 worker 依次拉取。
 * @param {number} concurrency
 * @param {{ trigger?: string }} ctx
 */
async function refreshDueMembersPass(concurrency, ctx = {}) {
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
    步骤: '开始',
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
    步骤: '完成',
    触发: ctx.trigger || '定时扫描',
    完成: true,
    成功: ok,
    失败: fail,
    更新: `完成：成功 ${ok} / 失败 ${fail}`,
  });
  return results;
}

/** @param {number} [concurrency] @param {{ source?: string, trigger?: string }} [ctx] */
async function refreshAll(concurrency = REFRESH_CONCURRENCY, ctx = {}) {
  const members = (await getAllMembersInternal()).sort((a, b) => {
    const aTime = Date.parse(a.lastSyncedAt || '') || 0;
    const bTime = Date.parse(b.lastSyncedAt || '') || 0;
    return aTime - bTime;
  });
  await writeAppLog('全量刷新', {
    步骤: '开始',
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
    步骤: '完成',
    完成: true,
    成功: ok,
    失败: results.length - ok,
    更新: `完成：成功 ${ok} / 失败 ${results.length - ok}`,
  });
  return results;
}

/** 无人点切换时也要收回过期预留，避免看板一直显示「切换中」。 */
function setupSwitchSweepSchedule() {
  if (switchSweepTimer) {
    clearInterval(switchSweepTimer);
    switchSweepTimer = null;
  }
  const run = () => {
    sweepExpiredTickets()
      .then(() => releaseAllStaleReservations())
      .catch((e) => {
        console.error('切换预留扫尾失败:', e?.message || e);
      });
  };
  run();
  switchSweepTimer = setInterval(run, 60_000);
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
          writeAppLog('日志清理', {
            步骤: '完成',
            删除文件数: n,
            保留天数: days,
          }).catch(() => {});
        })
        .catch((e) => {
          console.error('日志清理失败:', e?.message || e);
          writeAppLog('日志清理', { 步骤: '失败', 错误: e?.message || String(e) }).catch(() => {});
        });
    },
    24 * 3600 * 1000,
  );
}

/**
 * 详情页近 24 小时 token 报表：读落库事件，不打 Cursor。
 * @param {string} memberId
 * @param {number} [nowMs]
 */
async function loadMemberUsage24h(memberId, nowMs = Date.now()) {
  const win = usage24hHourWindow(nowMs);
  const [summary, prevSummary, hourRows] = await Promise.all([
    summarizeUsageEventsInRange(memberId, win.startMs, win.endMs),
    summarizeUsageEventsInRange(memberId, win.prevStartMs, win.prevEndMs),
    aggregateUsageHoursInRange(memberId, win.startMs, win.endMs),
  ]);
  return usage24hReportFromRows({ summary, prevSummary, hourRows, startMs: win.startMs });
}

/**
 * 用各账号最新快照把「昨天」的周期累计%盖进历史，供今日对比与日用量图。
 */
async function archiveAllYesterdayUsagePercents() {
  const members = await getAllMembersInternal();
  await writeAppLog('额度日归档', { 步骤: '开始', 账号数: members.length });
  let n = 0;
  for (const m of members) {
    if (!m.lastSnapshot) continue;
    const next = archiveYesterdayPercents(m.usagePercentHistory, m.lastSnapshot);
    await setUsagePercentHistory(m.id, next);
    n += 1;
  }
  await writeAppLog('额度日归档', { 步骤: '完成', 账号数: n });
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
    archiveAllYesterdayUsagePercents().catch((e) => {
      console.error('额度日归档失败:', e?.message || e);
      writeAppLog('额度日归档', { 步骤: '失败', 错误: e?.message || String(e) }).catch(() => {});
    });
    usagePercentArchiveInterval = setInterval(
      () => {
        archiveAllYesterdayUsagePercents().catch((e) => {
          console.error('额度日归档失败:', e?.message || e);
          writeAppLog('额度日归档', { 步骤: '失败', 错误: e?.message || String(e) }).catch(() => {});
        });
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
  if (!member || isArchivedMember(member) || isFreePlan(member) || !prevCycleNeedsPreload(member)) {
    return null;
  }
  prevCyclePreloadingIds.add(id);
  try {
    await logAppStep('上个周期预加载', '开始', { 账号: memberLogLabel(member) });
    const data = await loadPreviousCycle(member);
    await writeAppLog('上个周期预加载', {
      步骤: '完成',
      账号: memberLogLabel(member),
      结果: data.source === 'cursor' || data.source === 'stored' ? '成功' : '本地兜底',
      来源: data.source,
      周期: `${data.startIso} → ${data.endIso}`,
      类型: data.cycleKind === 'weekly' ? '周订' : '月订',
    });
    return data;
  } catch (e) {
    await writeAppLog('上个周期预加载', {
      步骤: '完成',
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
    (m) =>
      !isArchivedMember(m) &&
      !isFreePlan(m) &&
      !prevCyclePreloadingIds.has(m.id) &&
      !refreshingIds.has(m.id) &&
      prevCycleNeedsPreload(m),
  );
  if (!due.length) return { due: 0, done: 0, results: [] };
  const batch = due.slice(0, 8);
  await writeAppLog('上个周期预加载', {
    步骤: '开始',
    触发: ctx.trigger || '定时扫描',
    到期账号数: due.length,
    更新: `开始预加载 ${batch.length} 个账号`,
  });
  for (const m of batch) prevCyclePreloadingIds.add(m.id);
  try {
    const result = await preloadDuePrevCycles(batch, { concurrency: 1, limit: batch.length });
    const ok = result.results.filter((r) => r.ok).length;
    await writeAppLog('上个周期预加载', {
      步骤: '完成',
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
    runPrevCyclePreloadPass({ trigger: '定时扫描' }).catch((e) => {
      console.error('上个周期预加载失败:', e?.message || e);
      writeAppLog('上个周期预加载', { 步骤: '失败', 错误: e?.message || String(e) }).catch(() => {});
    });
  }, PREV_CYCLE_PRELOAD_SCAN_MS);
  // 启动后稍晚跑一轮，避开与自动刷新抢 Cursor
  setTimeout(() => {
    runPrevCyclePreloadPass({ trigger: '启动补载' }).catch((e) => {
      console.error('上个周期预加载启动失败:', e?.message || e);
      writeAppLog('上个周期预加载', { 步骤: '失败', 触发: '启动补载', 错误: e?.message || String(e) }).catch(
        () => {},
      );
    });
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
  console.log(
    `服务端自动刷新：每账号周期 ${sec} 秒（扫描 ${AUTO_REFRESH_SCAN_SEC} 秒，并发 ${REFRESH_CONCURRENCY}）`,
  );
  autoRefreshTimer = setInterval(() => {
    refreshDueMembers(REFRESH_CONCURRENCY, { trigger: '定时扫描' }).catch((e) =>
      writeAppLog('自动刷新', { 结果: '异常', 错误: e?.message || String(e) }),
    );
  }, AUTO_REFRESH_SCAN_SEC * 1000);
  setTimeout(() => {
    refreshDueMembers(REFRESH_CONCURRENCY, { trigger: '启动补刷' }).catch((e) =>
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
 * 日志页带 page 时按页取；其它调用仍用原来的 limit。
 * @param {URL} url
 * @param {number} fallbackLimit
 * @param {number} [maxLimit]
 */
function readLogsPaging(url, fallbackLimit, maxLimit = 1000) {
  if (url.searchParams.has('page') || url.searchParams.has('pageSize')) {
    const pageSize = Math.min(100, Math.max(10, Number(url.searchParams.get('pageSize') || 20) || 20));
    const page = Math.max(1, Math.floor(Number(url.searchParams.get('page') || 1) || 1));
    return { paged: true, page, pageSize, limit: pageSize, offset: (page - 1) * pageSize };
  }
  const limit = Math.min(
    maxLimit,
    Math.max(1, Number(url.searchParams.get('limit') || fallbackLimit) || fallbackLimit),
  );
  return { paged: false, page: 1, pageSize: limit, limit, offset: 0 };
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {string} pathname
 */
function requiresConsoleAuth(pathname, method) {
  if (pathname === '/api/health') return false;
  if (pathname === '/api/auth/login' && method === 'POST') return false;
  if (pathname === '/api/auth/register' && method === 'POST') return false;
  if (pathname === '/api/auth/reset-password' && method === 'POST') return false;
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
    pathname === '/shared.js' ||
    pathname === '/guide.js'
  ) {
    return true;
  }
  return false;
}

/**
 * 管理员专属：报表 / 日志 / 用户 / 导出 / 改删名册。
 * OAuth 添加账号对所有登录用户开放。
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
  if (pathname === '/api/hook-verify-logs') return true;
  if (pathname === '/api/hook-fire-logs') return true;
  if (pathname === '/api/account-logs') return true;
  if (pathname === '/api/app-logs') return true;
  if (pathname === '/api/refresh-all' && method === 'POST') return true;
  if (pathname.match(/^\/api\/members\/[^/]+\/refresh$/) && method === 'POST') return true;
  if (pathname.match(/^\/api\/members\/[^/]+\/archive$/) && method === 'POST') return true;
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

/** 日志使用人跟切换操作者同一口径：用户名后附别名。 */
async function operatorAliasByUser() {
  return new Map(
    (await listPublicUsers()).map((u) => [
      String(u.username || '').toLowerCase(),
      String(u.alias || '').trim(),
    ]),
  );
}

/**
 * @param {unknown} username
 * @param {Map<string, string>} aliasByUser
 */
function formatLogOperatorLabel(username, aliasByUser) {
  const name = String(username || '').trim();
  if (!name) return '';
  const alias = aliasByUser.get(name.toLowerCase()) || '';
  return alias ? `${name}（${alias}）` : name;
}

const HOOK_FIRE_EVENTS = new Set(['sessionStart', 'workspaceOpen', 'stop', 'manual']);

/**
 * 日志搜索按使用人、别名和主机收窄；Hook 触发还可以按事件筛。
 * @param {URL} url
 * @param {string} [event]
 */
async function readLogSearch(url, event = '') {
  const q = cleanLogQuery(url.searchParams.get('q'));
  const fireEvent = HOOK_FIRE_EVENTS.has(event) ? event : '';
  if (!q && !fireEvent) return null;
  const users = [];
  if (q) {
    const needle = q.toLowerCase();
    for (const user of await listPublicUsers()) {
      const username = String(user.username || '').trim();
      const alias = String(user.alias || '').trim();
      if (!username) continue;
      if (username.toLowerCase().includes(needle) || alias.toLowerCase().includes(needle)) {
        users.push(username);
      }
    }
  }
  return { q, users, event: fireEvent };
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
        res.writeHead(302, { Location: loginRedirectUrl(url), ...SECURITY_HEADERS });
        res.end();
        return;
      }
      const account = await getConsoleUser(session.username);
      if (
        !account ||
        account.disabled ||
        account.pending ||
        !sessionMatchesPassword(session, account.passwordHash)
      ) {
        if (pathname.startsWith('/api/')) {
          return sendJson(res, 401, { error: '未登录', code: 'UNAUTHORIZED' });
        }
        res.writeHead(302, { Location: loginRedirectUrl(url), ...SECURITY_HEADERS });
        res.end();
        return;
      }
      req.consoleUser = account.username;
      if (
        pathname.startsWith('/api/') &&
        (await mustChangePasswordFor(account.username)) &&
        pathname !== '/api/auth/me' &&
        pathname !== '/api/auth/change-password' &&
        pathname !== '/api/auth/logout'
      ) {
        return sendJson(res, 403, { error: '请先修改密码', code: 'PASSWORD_CHANGE_REQUIRED' });
      }
      if (requiresAdmin(pathname, method)) {
        await assertAdmin(req);
      }
    }

    if (method === 'GET' && pathname === '/api/health') {
      const release = getAppRelease();
      return sendJson(res, 200, {
        ok: true,
        store: getStoreDriver(),
        agentAuth: isAccessKeyConfigured(),
        autoRefreshSec: getServerAutoRefreshSec(),
        version: release.version || null,
        releasedAt: release.releasedAt || null,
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
      await logAppStep('签发插件安装链', '开始', { 操作者: req.consoleUser });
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
        步骤: '完成',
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
        // 已登录管理员也可直接拉（面板调试）；改密后的旧 Cookie 不能再下安装包
        const account = await readValidConsoleAccount(req);
        if (
          !account ||
          !(await isAdminUsername(account.username)) ||
          (await mustChangePasswordFor(account.username))
        ) {
          await writeAppLog('下载插件', { 步骤: '拒绝', 原因: '安装令牌无效或已过期' });
          return sendJson(res, 401, { error: '安装令牌无效或已过期', code: 'INSTALL_TOKEN' });
        }
        const apiBaseUrl = getConfiguredPublicBaseUrl();
        await logAppStep('下载插件', '打包', { 操作者: account.username, 来源: '管理员会话' });
        const packed = await buildPatchedVsix({
          apiBaseUrl,
          operatorUsername: account.username,
        });
        await recordPluginInstall(account.username, packed);
        await writeAppLog('下载插件', {
          步骤: '完成',
          操作者: account.username,
          来源: '管理员会话',
          版本: packed.version,
        });
        return sendDownload(
          res,
          packed.buffer,
          packed.fileName,
          'application/octet-stream',
        );
      }
      await logAppStep('下载插件', '打包', { 操作者: row.operatorUsername, 来源: '安装令牌' });
      const packed = await buildPatchedVsix({
        apiBaseUrl: row.apiBaseUrl,
        operatorUsername: row.operatorUsername,
      });
      await recordPluginInstall(row.operatorUsername, packed);
      await writeAppLog('下载插件', {
        步骤: '完成',
        操作者: row.operatorUsername,
        来源: '安装令牌',
        版本: packed.version,
      });
      return sendDownload(res, packed.buffer, packed.fileName, 'application/octet-stream');
    }

    if (method === 'GET' && pathname === '/api/extension/install.ps1') {
      const token = String(url.searchParams.get('token') || '');
      const row = getInstallToken(token);
      if (!row) {
        await writeAppLog('下载安装脚本', { 步骤: '拒绝', 原因: '安装令牌无效或已过期' });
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
      await writeAppLog('下载安装脚本', {
        步骤: '完成',
        操作者: row.operatorUsername,
        版本: meta.version,
      });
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
        await writeAppLog('登录', {
          步骤: '完成',
          结果: '失败',
          用户: body?.username || undefined,
          IP: clientIpOf(req) || undefined,
          错误: '用户名或密码错误',
        });
        const err = new Error('用户名或密码错误');
        err.status = 401;
        throw err;
      }
      await logAppStep('登录', '签发会话', { 用户: user.username });
      const token = issueSessionToken(user.username, user.passwordHash);
      setSessionCookie(res, token);
      await writeAppLog('登录', {
        步骤: '完成',
        结果: '成功',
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
      await logAppStep('注册申请', '创建用户', { 用户: body?.username || undefined });
      const user = await registerUser({
        username: body?.username,
        password: body?.password,
      });
      await logAppStep('注册申请', '写入申请', { 用户: user.username });
      const application = await createApplication(user.username);
      await writeAppLog('注册申请', {
        步骤: '完成',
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

    if (method === 'POST' && pathname === '/api/auth/reset-password') {
      if (!allowAttempt(`reset:${peerIp(req)}`, 10, 10 * 60 * 1000)) {
        const err = new Error('申请过于频繁，请稍后再试');
        err.status = 429;
        throw err;
      }
      const body = await readBody(req);
      await logAppStep('重置密码', '提交', { 用户: body?.username || undefined });
      const user = await requestPasswordReset({
        username: body?.username,
        password: body?.password,
      });
      await writeAppLog('重置密码', {
        步骤: '完成',
        用户: user.username,
        IP: clientIpOf(req) || undefined,
      });
      return sendJson(res, 200, {
        ok: true,
        user,
        message: '密码已重置，请用新密码登录',
      });
    }

    if (method === 'POST' && pathname === '/api/auth/application-status') {
      const body = await readBody(req);
      const view = await lookupApplication(body?.token);
      if (!view) return sendJson(res, 404, { error: '未找到申请', status: 'unknown' });
      return sendJson(res, 200, view);
    }

    if (method === 'POST' && pathname === '/api/auth/logout') {
      const session = readSessionFromRequest(req);
      clearSessionCookie(res);
      await writeAppLog('退出', { 用户: session?.username || req.consoleUser || undefined });
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'GET' && pathname === '/api/auth/me') {
      const session = readSessionFromRequest(req);
      if (!session) return sendJson(res, 401, { error: '未登录', code: 'UNAUTHORIZED' });
      const account = await getConsoleUser(session.username);
      if (
        !account ||
        account.disabled ||
        account.pending ||
        !sessionMatchesPassword(session, account.passwordHash)
      ) {
        return sendJson(res, 401, { error: '未登录', code: 'UNAUTHORIZED' });
      }
      const me = await getPublicUser(account.username);
      if (!me) return sendJson(res, 401, { error: '未登录', code: 'UNAUTHORIZED' });
      const [extMeta, plugin] = await Promise.all([
        getExtensionBuildMeta(),
        getPluginClientView(me.username),
      ]);
      const latestPluginVersion = extMeta.version || null;
      const release = getAppRelease();
      return sendJson(res, 200, {
        username: me.username,
        role: me.role,
        mustChangePassword: await mustChangePasswordFor(me.username),
        guideCompleted: me.guideCompleted,
        guideSeen: me.guideSeen,
        expiringWithinDays: getExpiringWithinDays(),
        expiringWithinDaysWeekly: getExpiringWithinDaysWeekly(),
        blockSpeedingSwitch: getBlockSpeedingSwitch(),
        plugin,
        latestPluginVersion,
        pluginGate: buildPluginGate(plugin, latestPluginVersion),
        appVersion: release.version || null,
        appReleasedAt: release.releasedAt || null,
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
      await logAppStep('更新配置', '备份并写入', { 操作者: req.consoleUser, 文件: configPath });
      try {
        await copyFile(configPath, `${configPath}.bak`);
      } catch {
        /* 无旧文件可备份时忽略 */
      }
      await writeFile(configPath, text, 'utf8');
      await logAppStep('更新配置', '热重载', { 操作者: req.consoleUser });
      await reloadAppConfig();
      setupServerAutoRefresh();
      setupLogPruneSchedule();
      setupExpiringNotifySchedule();
      await writeAppLog('更新配置', {
        步骤: '完成',
        操作者: req.consoleUser,
        文件: configPath,
        需重启: restartKeys.length ? restartKeys.join('、') : undefined,
      });
      return sendJson(res, 200, {
        ok: true,
        blockSpeedingSwitch: getBlockSpeedingSwitch(),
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
      await logAppStep('改密', '开始', { 用户: session.username });
      const user = await changeOwnPassword(
        session.username,
        String(body?.password || ''),
        String(body?.currentPassword || ''),
      );
      const account = await getConsoleUser(session.username);
      if (account) setSessionCookie(res, issueSessionToken(account.username, account.passwordHash));
      await writeAppLog('改密', { 步骤: '完成', 用户: session.username });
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
      await writeAppLog('完成引导', { 用户: session.username });
      return sendJson(res, 200, { ok: true, user });
    }

    if (method === 'POST' && pathname === '/api/auth/guide-seen') {
      const session = readSessionFromRequest(req);
      if (!session) {
        const err = new Error('未登录');
        err.status = 401;
        throw err;
      }
      const body = await readBody(req);
      const user = await markGuideSeenFor(session.username, {
        feature: body?.feature,
        reset: Boolean(body?.reset),
      });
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
      // 上报记录仅管理员可见，非管理员不必查上报。
      const admin = await isAdminUsername(req.consoleUser);
      const detail = await getPersonDetail(personUsername, { includeReports: admin });
      if (!admin) detail.reports = null;
      return sendJson(res, 200, detail);
    }

    if (method === 'GET' && pathname === '/api/login-logs') {
      await assertAdmin(req);
      const paging = readLogsPaging(url, 200);
      const search = await readLogSearch(url);
      const aliasByUser = await operatorAliasByUser();
      const logs = (await listLoginEvents(paging.limit, paging.offset, search)).map((log) => ({
        ...log,
        operatorLabel: formatLogOperatorLabel(log.username, aliasByUser) || log.username || '—',
      }));
      if (!paging.paged) return sendJson(res, 200, { logs });
      return sendJson(res, 200, {
        logs,
        total: await countLoginEvents(search),
        page: paging.page,
        pageSize: paging.pageSize,
      });
    }

    if (method === 'GET' && pathname === '/api/report-logs') {
      await assertAdmin(req);
      const paging = readLogsPaging(url, 200);
      const search = await readLogSearch(url);
      const aliasByUser = await operatorAliasByUser();
      const logs = (await listReportEvents(paging.limit, paging.offset, search)).map((log) => ({
        ...log,
        operatorLabel: formatLogOperatorLabel(log.operatorUsername, aliasByUser) || null,
      }));
      if (!paging.paged) return sendJson(res, 200, { logs });
      return sendJson(res, 200, {
        logs,
        total: await countReportEvents(search),
        page: paging.page,
        pageSize: paging.pageSize,
      });
    }

    // 管理员手动测企微推送（无候选也会发一条说明）
    if (method === 'POST' && pathname === '/api/notify/test') {
      await assertAdmin(req);
      await logAppStep('企微推送测试', '开始', { 操作者: req.consoleUser });
      const result = await runExpiringNotify({ force: true });
      await writeAppLog('企微推送测试', {
        步骤: '完成',
        操作者: req.consoleUser,
        账号数: result.count,
        跳过: result.skipped || undefined,
      });
      return sendJson(res, 200, result);
    }

    if (method === 'POST' && pathname === '/api/users') {
      await assertAdmin(req);
      const body = await readBody(req);
      await logAppStep('创建用户', '开始', {
        操作者: req.consoleUser,
        用户: body?.username || undefined,
      });
      const user = await createUser({
        username: body?.username,
        password: body?.password,
        role: body?.role,
      });
      await writeAppLog('创建用户', {
        步骤: '完成',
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
        await logAppStep('重置密码', '开始', { 操作者: req.consoleUser, 用户: username });
        const user = await resetUserPassword(username, String(body?.password || ''));
        await writeAppLog('重置密码', { 步骤: '完成', 操作者: req.consoleUser, 用户: user.username });
        return sendJson(res, 200, { user });
      }
      if (method === 'POST' && suffix === '/approve') {
        await logAppStep('同意注册', '开始', { 操作者: req.consoleUser, 用户: username });
        const user = await approveUser(username);
        await markApplication(user.username, 'approved');
        await writeAppLog('同意注册', { 步骤: '完成', 操作者: req.consoleUser, 用户: user.username });
        return sendJson(res, 200, { user });
      }
      if (method === 'POST' && suffix === '/reject') {
        await logAppStep('拒绝注册', '开始', { 操作者: req.consoleUser, 用户: username });
        await markApplication(username, 'rejected');
        await forgetPluginClient(username);
        await rejectUser(username);
        await writeAppLog('拒绝注册', { 步骤: '完成', 操作者: req.consoleUser, 用户: username });
        return sendJson(res, 200, { ok: true });
      }
      if (method === 'PUT' && !suffix) {
        const body = await readBody(req);
        const patch = {};
        if (body?.role != null) patch.role = body.role;
        if (body?.disabled != null) patch.disabled = body.disabled;
        if (body?.alias != null) patch.alias = body.alias;
        await logAppStep('更新用户', '开始', { 操作者: req.consoleUser, 用户: username });
        const user = await updateUser(username, patch);
        await writeAppLog('更新用户', {
          步骤: '完成',
          操作者: req.consoleUser,
          用户: user.username,
          角色: user.role,
          禁用: user.disabled,
        });
        return sendJson(res, 200, { user });
      }
      if (method === 'DELETE' && !suffix) {
        await logAppStep('删除用户', '开始', { 操作者: req.consoleUser, 用户: username });
        await markApplication(username, 'removed');
        await forgetPluginClient(username);
        await removeUser(username);
        await writeAppLog('删除用户', { 步骤: '完成', 操作者: req.consoleUser, 用户: username });
        return sendJson(res, 200, { ok: true });
      }
    }

    if (method === 'GET' && pathname === '/api/switch-logs') {
      const paging = readLogsPaging(url, 100, 500);
      const search = await readLogSearch(url);
      let logs = await listAccountSwitchLogs({ limit: paging.limit, offset: paging.offset, search });
      if (paging.paged) logs = await attachNextSwitchLogs(logs);
      const aliasByUser = new Map(
        (await listPublicUsers()).map((u) => [
          String(u.username || '').toLowerCase(),
          String(u.alias || '').trim(),
        ]),
      );
      const mapped = logs.map((log) => {
        const username = String(log.operatorUsername || '').trim();
        const alias = aliasByUser.get(username.toLowerCase()) || '';
        return {
          ...log,
          operatorAlias: alias || null,
          operatorLabel: alias ? `${username}（${alias}）` : username || '—',
        };
      });
      if (!paging.paged) return sendJson(res, 200, { logs: mapped });
      return sendJson(res, 200, {
        logs: mapped,
        total: await countAccountSwitchLogs(search),
        page: paging.page,
        pageSize: paging.pageSize,
      });
    }

    if (method === 'GET' && pathname === '/api/refresh-logs') {
      await assertAdmin(req);
      const paging = readLogsPaging(url, 300);
      const search = await readLogSearch(url);
      const actions = ['刷新', '自动刷新', '全量刷新'];
      const logs = await listAppLogs(paging.limit, actions, paging.offset, '', search);
      if (!paging.paged) return sendJson(res, 200, { logs });
      return sendJson(res, 200, {
        logs,
        total: await countAppLogs(actions, '', search),
        page: paging.page,
        pageSize: paging.pageSize,
      });
    }

    if (method === 'GET' && pathname === '/api/account-logs') {
      await assertAdmin(req);
      const paging = readLogsPaging(url, 300);
      const search = await readLogSearch(url);
      const actions = ['添加账号', '续票'];
      const logs = await listAppLogs(paging.limit, actions, paging.offset, '', search);
      if (!paging.paged) return sendJson(res, 200, { logs });
      return sendJson(res, 200, {
        logs,
        total: await countAppLogs(actions, '', search),
        page: paging.page,
        pageSize: paging.pageSize,
      });
    }

    if (method === 'GET' && pathname === '/api/app-logs') {
      await assertAdmin(req);
      const paging = readLogsPaging(url, 500);
      const search = await readLogSearch(url);
      const logs = await listAppLogs(paging.limit, [], paging.offset, '', search);
      if (!paging.paged) return sendJson(res, 200, { logs });
      return sendJson(res, 200, {
        logs,
        total: await countAppLogs([], '', search),
        page: paging.page,
        pageSize: paging.pageSize,
      });
    }

    if (method === 'GET' && pathname === '/api/upgrade-logs') {
      await assertAdmin(req);
      const paging = readLogsPaging(url, 200);
      const search = await readLogSearch(url);
      const aliasByUser = await operatorAliasByUser();
      const logs = (await listAppLogs(paging.limit, ['插件升级'], paging.offset, '', search)).map((log) => ({
        ...log,
        operatorLabel: formatLogOperatorLabel(log.fields?.['操作者'], aliasByUser) || null,
      }));
      if (!paging.paged) return sendJson(res, 200, { logs });
      return sendJson(res, 200, {
        logs,
        total: await countAppLogs(['插件升级'], '', search),
        page: paging.page,
        pageSize: paging.pageSize,
      });
    }

    if (method === 'GET' && pathname === '/api/hook-fire-logs') {
      await assertAdmin(req);
      const paging = readLogsPaging(url, 200);
      const search = await readLogSearch(url, String(url.searchParams.get('event') || ''));
      const aliasByUser = await operatorAliasByUser();
      const logs = (await listAppLogs(paging.limit, ['Hook触发'], paging.offset, '', search)).map((log) => ({
        ...log,
        operatorLabel: formatLogOperatorLabel(log.fields?.['使用人'], aliasByUser) || null,
      }));
      if (!paging.paged) return sendJson(res, 200, { logs });
      return sendJson(res, 200, {
        logs,
        total: await countAppLogs(['Hook触发'], '', search),
        page: paging.page,
        pageSize: paging.pageSize,
      });
    }

    if (method === 'GET' && pathname === '/api/hook-verify-logs') {
      await assertAdmin(req);
      const paging = readLogsPaging(url, 200);
      const result = String(url.searchParams.get('result') || '');
      const hookCheck = result === 'ok' || result === 'fail' ? result : '';
      const search = await readLogSearch(url);
      const aliasByUser = await operatorAliasByUser();
      const logs = (await listAppLogs(paging.limit, ['Hook校验'], paging.offset, hookCheck, search)).map((log) => ({
        ...log,
        operatorLabel: formatLogOperatorLabel(log.fields?.['使用人'], aliasByUser) || null,
      }));
      if (!paging.paged) return sendJson(res, 200, { logs });
      return sendJson(res, 200, {
        logs,
        total: await countAppLogs(['Hook校验'], hookCheck, search),
        page: paging.page,
        pageSize: paging.pageSize,
      });
    }

    if (method === 'GET' && pathname === '/api/reports/subscriptions') {
      await assertAdmin(req);
      const members = applyPresenceDisplayNames(
        await enrichMembersWithPresence(await getAllMembersInternal()),
        new Map(
          (await listPublicUsers())
            .filter((user) => user.alias)
            .map((user) => [user.username.toLowerCase(), user.alias]),
        ),
      );
      /** @type {Record<string, any[]>} */
      const cyclesByMemberId = {};
      await Promise.all(
        members.map(async (m) => {
          cyclesByMemberId[m.id] = await listBillingCycles(m.id, { limit: 24 });
        }),
      );
      return sendJson(res, 200, buildSubscriptionReport(members, cyclesByMemberId));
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
      await logAppStep('上个周期预加载', '手动触发', { 操作者: req.consoleUser });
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

    if (method === 'GET' && pathname === '/api/reports/user-usage') {
      await assertAdmin(req);
      const [report, aliasByUser] = await Promise.all([
        dailyUserUsage(url.searchParams.get('date')),
        operatorAliasByUser(),
      ]);
      report.users = report.users.map((row) => ({
        ...row,
        operatorLabel: aliasByUser.get(row.username.toLowerCase()) || row.username,
      }));
      return sendJson(res, 200, report);
    }

    if (method === 'GET' && pathname === '/api/reports/presence') {
      await assertAdmin(req);
      const aliasByUser = await operatorAliasByUser();
      const report = buildPresenceReport(await listReportEventsForStats(), {
        days: PRESENCE_REPORT_DAYS,
        retainedMax: REPORT_EVENTS_MAX,
        plugins: await listPluginClientViews(),
      });
      const labelOf = (username) => formatLogOperatorLabel(username, aliasByUser) || username;
      return sendJson(res, 200, {
        ...report,
        users: report.users.map((row) => ({
          ...row,
          operatorLabel: labelOf(row.username),
        })),
        hosts: report.hosts.map((row) => ({
          ...row,
          operatorLabel: labelOf(row.username),
        })),
        anomalies: report.anomalies.map((row) => ({
          ...row,
          operatorLabel: row.username ? labelOf(row.username) : null,
        })),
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
        await writeAppLog('心跳', {
          步骤: '拒绝',
          使用人: body?.operatorUsername || undefined,
          主机名: body?.hostname || undefined,
          原因: reason,
        });
        return sendJson(res, 401, {
          error: `插件使用人校验失败（${reason}），请在看板重新安装插件`,
          code: 'OPERATOR_PROOF',
        });
      }
      const view = await recordPluginHeartbeat(operatorUsername, {
        version: body?.pluginVersion,
        build: body?.pluginBuild,
        hostname: body?.hostname,
        grokVersion: body?.grokVersion,
      });
      if (!view) {
        await writeAppLog('心跳', {
          步骤: '拒绝',
          使用人: operatorUsername,
          主机名: body?.hostname || undefined,
          原因: '尚未安装个性化插件',
        });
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
      await logAppStep('上报', '开始', {
        使用人: body?.operatorUsername || undefined,
        主机名: body?.hostname || undefined,
        userId: body?.userId || undefined,
      });
      // 号池 Token 只来自看板 OAuth：上报只认人续席位，旧插件带上来的 sessionToken / refreshToken 一律丢弃
      const userId = reportedUserId(body);
      await logAppStep('上报', '校验使用人', { 使用人: body?.operatorUsername || undefined });
      const { username: operatorUsername, reason: operatorReason } = await checkOperator(
        body?.operatorUsername,
        body?.operatorProof,
      );
      if (!operatorUsername) {
        await writeAppLog('上报', {
          步骤: '完成',
          结果: '失败',
          操作: '使用人校验失败',
          原因: operatorReason,
          主机名: body?.hostname || undefined,
        });
        return sendJson(res, 401, {
          error: `插件使用人校验失败（${operatorReason}），请在看板重新安装插件`,
          code: 'OPERATOR_PROOF',
        });
      }
      // 旧插件未登录时根本不会请求；新插件不带 userId 表示本机已退出，席位必须让出
      if (!userId) {
        const host = await operatorBoundHostname(operatorUsername, body?.hostname);
        const released = host ? await releaseLoggedOutPresence(host) : false;
        await writeAppLog('上报', {
          步骤: '完成',
          操作: '未登录让出席位',
          使用人: operatorUsername,
          主机名: host || undefined,
          结果: released ? '已让出' : '无需让出',
        });
        return sendJson(res, 200, { ok: true, left: true, released });
      }
      const pluginView = await recordPluginReport(operatorUsername, {
        version: body?.pluginVersion,
        build: body?.pluginBuild,
        hostname: body?.hostname,
        grokVersion: body?.grokVersion,
      });
      const droppedToken = body?.sessionToken || body?.refreshToken ? '已丢弃(旧插件)' : undefined;
      const host = String(pluginView?.hostname || body?.hostname || '').trim();
      // 切换后席位粘住；仅「切换完成之后才开始」的上报可改席位（旧插件无时间戳仍按上报）
      const applyPresence = host
        ? await shouldApplyReportPresence(host, body?.clientStartedAt)
        : false;
      await logAppStep('上报', '判断席位是否可改', {
        使用人: operatorUsername,
        主机名: host || undefined,
        可改席位: applyPresence,
      });
      const member = await findMemberByUserId(userId);
      // 上报已不在该号上：收回此主机占用的席位票，先探活再空闲或待补
      if (applyPresence && host) {
        await logAppStep('上报', '回收旧席位票', { 使用人: operatorUsername, 主机名: host });
        const recycled = await recycleSeatsForHostname(host, member ? { exceptMemberId: member.id } : {});
        await logAppStep('上报', '回收旧席位完成', {
          使用人: operatorUsername,
          主机名: host,
          回收数: recycled.length,
          标为待补: recycled.filter((r) => r.status === 'dead').length || undefined,
        });
      }
      if (!member) {
        if (applyPresence && host) {
          const prev = (await loadAccountPresenceMap())[host.toLowerCase()];
          if (prev?.memberId) await removeMemberPresence(prev.memberId, host);
        }
        await writeAppLog('上报', {
          步骤: '完成',
          账号: body?.email || userId,
          操作: '拒绝未入池账号',
          原因: '该 Grok Build 账号未在看板 OAuth 入池',
          携带Token: droppedToken,
          使用人: operatorUsername,
          主机名: body?.hostname || undefined,
          插件版本: body?.pluginVersion || undefined,
        });
        return sendJson(res, 404, {
          ok: false,
          error: '该 Grok Build 账号未入池，请在看板用 OAuth 添加',
          code: 'MEMBER_NOT_IN_POOL',
        });
      }
      if (applyPresence) {
        await logAppStep('上报', '写入席位', {
          账号: memberLogLabel(member),
          使用人: operatorUsername,
          主机名: host || undefined,
        });
        await recordAccountPresence({
          memberId: member.id,
          memberDisplayName: member.displayName,
          hostname: host,
          username: operatorUsername,
          label: operatorUsername || body?.displayName || host,
        });
        // 误让出后原票回空闲但仍记着本机，续席位时挂回原票，不能另领一路
        if (host) {
          await occupySeatForReportedHost(member.id, {
            hostname: host,
            username: operatorUsername,
          });
        }
      }
      await writeAppLog('上报', {
        步骤: '席位已处理',
        账号: memberLogLabel(member),
        操作: '续席位',
        携带Token: droppedToken,
        来源: member.source || undefined,
        使用人: operatorUsername,
        主机名: host || member.hostname || undefined,
        邮箱: body?.email || member.email || undefined,
        插件版本: body?.pluginVersion || undefined,
        插件构建: body?.pluginBuild || undefined,
        席位: applyPresence ? undefined : '保留切换(上报早于切换)',
      });
      let refreshed = toPublicMember(member);
      if (body?.refresh !== false) {
        const lastSyncMs = Date.parse(member.lastSyncedAt || '');
        const refreshSec = getServerAutoRefreshSec();
        // 自动刷新周期内已有快照时不再跟着重拉，避免多人上报把同一账号打到 429。
        if (
          refreshSec > 0 &&
          Number.isFinite(lastSyncMs) &&
          Date.now() - lastSyncMs < refreshSec * 1000
        ) {
          await logAppStep('上报', '跳过刷新用量', {
            账号: memberLogLabel(member),
            原因: '同步周期内已刷新',
          });
        } else {
          await logAppStep('上报', '上报后刷新用量', { 账号: memberLogLabel(member) });
          refreshed = (await refreshOne(member.id, { source: '上报', trigger: '上报后刷新' })) || refreshed;
        }
      }
      await writeAppLog('上报', {
        步骤: '完成',
        账号: memberLogLabel(member),
        使用人: operatorUsername,
        结果: refreshed?.lastError ? '刷新失败' : '成功',
        错误: refreshed?.lastError || undefined,
      });
      await recordReportEvent({
        operatorUsername,
        memberId: member.id,
        memberDisplayName: member.displayName,
        memberEmail: body?.email || member.email || null,
        hostname: host || null,
        hostRemark: String(body?.displayName || '').trim() || null,
        pluginVersion: String(body?.pluginVersion || '').trim() || null,
        pluginBuild: String(body?.pluginBuild || '').trim() || null,
        grokVersion: String(body?.grokVersion || '').trim() || null,
        errorLogs: body?.errorLogs,
        ok: !refreshed?.lastError,
        error: refreshed?.lastError || null,
      });
      // 上报路径顺带清超额审计行，控制表体积（席位不按时间过期）
      await pruneOperationalData({ appLogRetentionDays: getLogRetentionDays() }).catch(() => {});
      return sendJson(res, 200, {
        ok: true,
        created: false,
        member: refreshed,
        hostname: host || null,
        operatorVerified: true,
        operatorError: null,
      });
    }

    // IDE 每日首次上报后，本机自检 Hook 把结论送回来
    if (method === 'POST' && pathname === '/api/agent/hook-verify') {
      assertAccessKey(req);
      const body = await readBody(req);
      const { username: operatorUsername, reason } = await checkOperator(
        body?.operatorUsername,
        body?.operatorProof,
      );
      if (!operatorUsername) {
        await writeAppLog('Hook校验', {
          步骤: '拒绝',
          使用人: body?.operatorUsername || undefined,
          主机名: body?.hostname || undefined,
          原因: reason,
        });
        return sendJson(res, 401, {
          error: `插件使用人校验失败（${reason}），请在看板重新安装插件`,
          code: 'OPERATOR_PROOF',
        });
      }
      const sourceRaw = String(body?.source || '').trim();
      const source = sourceRaw === 'hook' || sourceRaw === 'ide' ? sourceRaw : 'ide';
      const view = await recordPluginHookVerify(operatorUsername, {
        ok: body?.ok === true,
        reason: body?.reason,
        detail: body?.detail,
        source,
      });
      if (!view) {
        return sendJson(res, 400, { error: '校验结论无效或尚未安装插件' });
      }
      // 已装的 0.2.60 未登录只报 Hook 校验，不会走让出席位；这里补上，免得幽灵占座
      if (body?.ok !== true && String(body?.reason || '').trim() === 'no_token') {
        const host = await operatorBoundHostname(operatorUsername, body?.hostname);
        if (host) await releaseLoggedOutPresence(host);
      }
      await writeAppLog('Hook校验', {
        使用人: operatorUsername,
        主机名: body?.hostname || view.hostname || undefined,
        来源: source === 'hook' ? 'Hook执行' : '每日检查',
        事件:
          String(body?.event || '')
            .replace(/[\r\n]/g, '')
            .trim()
            .slice(0, 40) || undefined,
        结果: body?.ok === true ? '通过' : '失败',
        原因: body?.reason || undefined,
        详情: body?.detail || undefined,
        插件版本: body?.pluginVersion || undefined,
        Grok版本: String(body?.grokVersion || '').trim().slice(0, 40) || undefined,
      });
      return sendJson(res, 200, { ok: true, hookVerify: view.hookVerify });
    }

    // Hook 每次触发都记一条，和上报、用量分开，方便看谁在什么时机跑了哪个版本
    if (method === 'POST' && pathname === '/api/agent/hook-fire') {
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
      const fire = normalizeHookFire(body);
      if (!fire) return sendJson(res, 400, { error: 'Hook 事件无效' });
      await writeAppLog('Hook触发', {
        使用人: operatorUsername,
        主机名: fire.hostname || undefined,
        事件: fire.event,
        插件版本: fire.pluginVersion || undefined,
        Grok版本: fire.grokVersion || undefined,
        邮箱: fire.email || undefined,
      });
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'POST' && pathname === '/api/agent/turn-usage') {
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
      if (!(await recordTurnUsage(operatorUsername, body?.hostname, body?.turns))) {
        return sendJson(res, 400, { error: '用量数据无效' });
      }
      return sendJson(res, 200, { ok: true });
    }

    // 无本地 home 备份时：按成员表首次上报 hostname 找回本机原账号
    if (method === 'GET' && pathname === '/api/agent/home-account') {
      assertAccessKey(req);
      const operatorUsername = await trustedOperatorName(
        req.headers['x-console-user'],
        req.headers['x-operator-proof'],
      );
      if (!operatorUsername) {
        await writeAppLog('查询本机账号', { 步骤: '拒绝', 原因: '插件使用人签名无效' });
        return sendJson(res, 401, { error: '插件使用人签名无效', code: 'OPERATOR_PROOF' });
      }
      const hostname = String(url.searchParams.get('hostname') || '').trim();
      if (!hostname) {
        const err = new Error('缺少 hostname');
        err.status = 400;
        throw err;
      }
      const plugin = await getPluginClientView(operatorUsername);
      const presence = (await loadAccountPresenceMap())[hostname.toLowerCase()];
      if (
        !canOperatorQueryHomeAccount(operatorUsername, hostname, {
          pluginHostname: plugin?.hostname,
          presenceUsername: presence?.username,
        })
      ) {
        await writeAppLog('查询本机账号', {
          步骤: '拒绝',
          操作者: operatorUsername,
          主机名: hostname,
          原因: '只能查询本机账号',
        });
        return sendJson(res, 403, { error: '只能查询本机账号' });
      }
      await logAppStep('查询本机账号', '开始', { 操作者: operatorUsername, 主机名: hostname });
      const home = await resolveHomeAccountForHostname(hostname);
      if (!home) {
        await writeAppLog('查询本机账号', { 步骤: '完成', 主机名: hostname, 结果: '未找到' });
        return sendJson(res, 200, { ok: true, found: false, hostname });
      }
      await writeAppLog('查询本机账号', {
        步骤: '完成',
        主机名: hostname,
        结果: '找到',
        账号: home.displayName || home.email || home.memberId,
      });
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
      const operatorUsername = await trustedOperatorName(
        body?.operatorUsername,
        body?.operatorProof,
      );
      if (!operatorUsername) {
        await writeAppLog('切换领取', { 步骤: '拒绝', 原因: '插件使用人签名无效' });
        return sendJson(res, 401, { error: '插件使用人签名无效', code: 'OPERATOR_PROOF' });
      }
      const claimHost = await operatorBoundHostname(operatorUsername, body?.hostname);
      await logAppStep('切换领取', '开始', {
        操作者: operatorUsername,
        主机名: claimHost || undefined,
        票据: body?.ticketId || undefined,
      });
      const claimed = await claimAccountSwitch({
        ticketId: body?.ticketId,
        hostname: claimHost,
        operatorUsername,
      });
      await writeAppLog('切换领取', {
        步骤: '完成',
        操作者: claimed.operatorUsername,
        账号: claimed.displayName,
        主机名: claimHost || undefined,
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
        await writeAppLog('插件自更新下载', { 步骤: '拒绝', 原因: '插件使用人签名无效' });
        return sendJson(res, 401, { error: '插件使用人签名无效', code: 'OPERATOR_PROOF' });
      }
      await logAppStep('插件自更新下载', '打包', { 操作者: operatorUsername });
      const packed = await buildPatchedVsix({
        apiBaseUrl,
        operatorUsername,
      });
      await recordPluginInstall(operatorUsername, packed);
      await writeAppLog('插件自更新下载', {
        步骤: '完成',
        操作者: operatorUsername,
        版本: packed.version,
      });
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
        await writeAppLog('插件升级', { 步骤: '拒绝', 原因: '插件使用人签名无效' });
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
        grokVersion: body?.grokVersion,
      });
      return sendJson(res, 200, { ok: true, fields });
    }

    if (method === 'POST' && pathname === '/api/agent/switch/result') {
      assertAccessKey(req);
      const body = await readBody(req);
      const operatorUsername = await trustedOperatorName(
        body?.operatorUsername,
        body?.operatorProof,
      );
      if (!operatorUsername) {
        await writeAppLog('切换结果', { 步骤: '拒绝', 原因: '插件使用人签名无效' });
        return sendJson(res, 401, { error: '插件使用人签名无效', code: 'OPERATOR_PROOF' });
      }
      const resultHost = await operatorBoundHostname(operatorUsername, body?.hostname);
      await logAppStep('切换结果', '开始', {
        操作者: operatorUsername,
        记录: body?.logId || undefined,
        主机名: resultHost || undefined,
        上报成功: body?.ok !== false,
      });
      const log = await finishAccountSwitch({
        logId: body?.logId,
        ok: body?.ok !== false,
        error: body?.error,
        hostname: resultHost,
        operatorUsername,
      });
      if (log.status === 'success') {
        await logAppStep('切换结果', '写入席位', {
          操作者: log.operatorUsername,
          账号: log.memberDisplayName || log.memberId,
          主机名: log.hostname || undefined,
        });
        await recordAccountPresence({
          memberId: log.memberId,
          memberDisplayName: log.memberDisplayName,
          hostname: log.hostname,
          username: log.operatorUsername,
          label: log.operatorUsername || log.hostname,
        });
      }
      await writeAppLog('切换结果', {
        步骤: '完成',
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
        await writeAppLog('恢复本机账号', { 步骤: '拒绝', 原因: '插件使用人签名无效' });
        return sendJson(res, 401, { error: '插件使用人签名无效', code: 'OPERATOR_PROOF' });
      }
      const restoreHost = await operatorBoundHostname(operatorUsername, body?.hostname);
      await logAppStep('恢复本机账号', '开始', {
        操作者: operatorUsername,
        主机名: restoreHost || undefined,
      });
      const log = await recordHomeAccountRestore({
        operatorUsername,
        hostname: restoreHost,
        email: body?.email,
        userId: body?.userId,
        memberId: body?.memberId,
        ok: body?.ok !== false,
        error: body?.error,
      });
      if (log.status === 'success' && log.memberId) {
        await logAppStep('恢复本机账号', '写入席位', {
          操作者: log.operatorUsername,
          账号: log.memberDisplayName || log.memberId,
        });
        await recordAccountPresence({
          memberId: log.memberId,
          memberDisplayName: log.memberDisplayName,
          hostname: log.hostname,
          username: log.operatorUsername,
          label: log.operatorUsername || log.hostname,
        });
      }
      if (log.status === 'success' && log.hostname) {
        await logAppStep('恢复本机账号', '回收旧席位票', { 主机名: log.hostname });
        await recycleSeatsForHostname(log.hostname, { exceptMemberId: log.memberId });
      }
      await writeAppLog('恢复本机账号', {
        步骤: '完成',
        操作者: log.operatorUsername,
        账号: log.memberDisplayName || log.memberEmail || log.memberId,
        主机名: log.hostname || undefined,
        结果: log.status,
        错误: log.status === 'failed' ? log.error || undefined : undefined,
      });
      await pruneOperationalData({ appLogRetentionDays: getLogRetentionDays() }).catch(() => {});
      return sendJson(res, 200, { ok: true, log });
    }

    if (method === 'GET' && pathname === '/api/usage/today') {
      const now = Date.now();
      const startMs = localDayStartMs(now);
      const endMs = now + 1;
      const allMembers = await listMembers();
      const freeIds = allMembers.filter((m) => isFreePlan(m) || isArchivedMember(m)).map((m) => m.id);
      const [summary, hourRows] = await Promise.all([
        summarizeTeamUsageEventsInRange(startMs, endMs, freeIds),
        aggregateTeamUsageHoursInRange(startMs, endMs, freeIds),
      ]);
      return sendJson(res, 200, {
        startMs,
        endMs,
        ...todayUsageReportFromRows({
          summary,
          hourRows,
          startMs,
          nowMs: now,
          accounts: summary.accounts,
        }),
      });
    }

    if (method === 'GET' && pathname === '/api/usage/today-models') {
      const now = Date.now();
      const startMs = localDayStartMs(now);
      const endMs = now + 1;
      const model = String(url.searchParams.get('model') || '').trim();
      const allMembers = await listMembers();
      const freeIds = allMembers.filter((m) => isFreePlan(m) || isArchivedMember(m)).map((m) => m.id);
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
              requests: r.requests,
            }))
            .filter((r) => r.tokens > 0),
        });
      }
      const models = await aggregateUsageModelsInRange(startMs, endMs, freeIds);
      return sendJson(res, 200, { startMs, endMs, models });
    }

    if (method === 'GET' && pathname === '/api/members') {
      const users = await listPublicUsers();
      const named = applyPresenceDisplayNames(
        await enrichMembersWithPresence(await listMembers()),
        new Map(
          users
            .filter((user) => user.alias)
            .map((user) => [user.username.toLowerCase(), user.alias]),
        ),
      );
      // 事件汇总与席位票互不依赖，并行做，避免列表先等完所有账号的事件再补席位
      const [eventMembers, sessionMembers] = await Promise.all([
        Promise.all(named.map((m) => enrichPublicMemberFromEvents(m).then((row) => row || m))),
        enrichMembersSessions(named),
      ]);
      const sessionsById = new Map(sessionMembers.map((m) => [m.id, m]));
      const computerUsage = await loadComputerUsage();
      const members = attachAddedByLabels(
        eventMembers.map((base) => {
          const m = { ...base, ...computerQuotaFields(computerUsage.get(base.id)) };
          const sess = sessionsById.get(m.id);
          if (!sess) return m;
          return {
            ...m,
            switchableTotal: sess.switchableTotal,
            switchableIdle: sess.switchableIdle,
            switchableOccupied: sess.switchableOccupied,
            switchableDead: sess.switchableDead,
            sessions: sess.sessions,
            consoleTokenKey: sess.consoleTokenKey,
          };
        }),
        users,
      );
      const recommended = recommendSwitchMember(members);
      return sendJson(res, 200, {
        members,
        summary: buildTeamSummary(members),
        recommendedSwitchId: recommended?.id || null,
        maxComputers24h: getMaxComputers24h(),
        seatLimits: getAccountUserLimits(),
      });
    }

    if (method === 'POST' && pathname === '/api/members/oauth/start') {
      if (!allowAttempt(`oauth-start:${peerIp(req)}`, 20, 10 * 60 * 1000)) {
        await writeAppLog('添加账号', {
          步骤: '拒绝',
          操作者: req.consoleUser,
          错误: '发起登录过于频繁',
        });
        return sendJson(res, 429, { error: '发起登录过于频繁，请稍后再试' });
      }
      const body = await readBody(req);
      const memberId = String(body?.memberId || '').trim();
      const rawPurpose = String(body?.purpose || '').trim();
      // 旧前端会传 batch；添加账号现在只开控制台这一路，席位之后逐路补
      const purpose = rawPurpose === 'seat' ? 'seat' : 'console';
      await logAppStep('添加账号', '发起 OAuth', {
        操作者: req.consoleUser,
        用途: purpose === 'seat' ? '添加票据' : '控制台登录',
        更新账号: memberId || undefined,
      });
      const login = startCursorOAuthLogin({
        displayName: body?.displayName,
        memberId: memberId || undefined,
        purpose,
        startedBy: req.consoleUser,
      });
      await writeAppLog('添加账号', {
        步骤: '等待浏览器确认',
        结果: '开始登录',
        来源: 'OAuth登录',
        操作者: req.consoleUser,
        更新账号: memberId || undefined,
        显示名: String(body?.displayName || '').trim() || undefined,
      });
      return sendJson(res, 200, {
        ...login,
        slotCount: 1,
        logins: [login],
      });
    }

    if (method === 'GET' && pathname === '/api/members/oauth/poll') {
      // 20 分钟窗口、约 2s 一次；放宽避免等浏览器时被限流
      if (!allowAttempt(`oauth-poll:${peerIp(req)}`, 400, 20 * 60 * 1000)) {
        return sendJson(res, 429, { error: '轮询过于频繁，请稍后再试' });
      }
      const loginId = String(url.searchParams.get('loginId') || '').trim();
      if (!loginId) throw new Error('缺少 loginId');
      const polled = await pollCursorOAuthLogin(loginId, req.consoleUser);
      // pending 每 2 秒一次不记；只记终态失败，便于排查「点了登录却没入池」
      if (polled.status === 'error' || polled.status === 'expired') {
        await writeAppLog('添加账号', {
          步骤: '完成',
          结果: '失败',
          来源: 'OAuth登录',
          操作者: req.consoleUser,
          错误: polled.error || polled.status,
        });
      }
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
        await logAppStep('添加账号', '登录完成，开始入池', {
          操作者: req.consoleUser,
          邮箱: got.email || undefined,
        });
        const displayName = String(got.displayName || '').trim() || got.email || 'Grok Build';
        const typedName = String(got.typedDisplayName || '').trim();
        const session = sessionFromCookie(got.cookieValue);
        const expiresAt = tokenExpiresAtIso(got.cookieValue);
        if (!expiresAt || Date.parse(expiresAt) <= Date.now()) {
          throw new Error('登录票据已过期，请重新确认登录');
        }
        if (isDeviceBoundRefreshToken(got.refreshToken)) {
          throw new Error('拿到的是设备绑定票据，不能入池，请重新 OAuth 登录');
        }
        let purpose = String(got.purpose || 'console');
        const existing =
          (got.memberId && (await getMemberInternal(got.memberId))) ||
          (session?.userId ? await findMemberByUserId(session.userId) : null);
        // 多路确认顺序不定：账号还没入池时，先到的一路当控制台票
        if (got.batchId) purpose = existing?.id ? 'seat' : 'console';
        let member;
        let created = false;
        let source;
        if (purpose === 'seat') {
          if (!existing?.id) throw new Error('请先添加账号再添加可使用票据');
          if (session?.userId && existing.userId !== session.userId) {
            throw new Error('添加票据时登录的不是当前账号');
          }
          member = existing;
          await logAppStep('添加账号', '探活并写入席位票', {
            操作者: req.consoleUser,
            账号: memberLogLabel(existing),
          });
          await addSeatSession(existing.id, {
            cookieValue: got.cookieValue,
            refreshToken: got.refreshToken,
          });
          source = 'OAuth添加票据';
        } else if (existing?.id) {
          // 控制台路：更新名册主票；仅用户填了显示名才改名
          await logAppStep('添加账号', '更新控制台票', {
            操作者: req.consoleUser,
            账号: memberLogLabel(existing),
          });
          /** @type {{ sessionToken: string, displayName?: string, refreshToken?: string }} */
          const patch = { sessionToken: got.cookieValue, refreshToken: got.refreshToken };
          if (typedName) patch.displayName = typedName;
          member = await updateMember(existing.id, patch);
          if (existing.archived) {
            member = await setMemberArchived(existing.id, false);
            await logAppStep('添加账号', '恢复归档账号', {
              操作者: req.consoleUser,
              账号: memberLogLabel(member),
            });
          }
          await syncConsoleSessionFromMember(existing.id);
          refreshHoldById.delete(existing.id);
          source = purpose === 'console' && got.batchId ? 'OAuth登录' : 'OAuth更新';
        } else {
          await logAppStep('添加账号', '新建名册', { 操作者: req.consoleUser, 显示名: displayName });
          member = await addMember({
            displayName,
            sessionToken: got.cookieValue,
            refreshToken: got.refreshToken,
            addedBy: req.consoleUser,
          });
          await syncConsoleSessionFromMember(member.id);
          created = true;
          source = 'OAuth登录';
        }
        await writeAppLog('添加账号', {
          步骤: '完成',
          账号: memberLogLabel(member),
          结果: '成功',
          来源: source,
          操作者: req.consoleUser,
          邮箱: got.email || undefined,
          票据有效至: expiresAt,
          票型: '可续期',
        });
        claim.consume();
        // 用量拉取可能数分钟；先回 done 关掉「等待登录」，后台再刷
        if (created || purpose !== 'seat') {
          await logAppStep('添加账号', '后台刷新用量', {
            账号: memberLogLabel(member),
            来源: source,
          });
          void refreshOne(member.id, {
            source: '添加账号',
            trigger: source,
          }).catch((e) => {
            console.warn('[oauth] 后台刷新失败', member.id, e?.message || e);
            writeAppLog('添加账号', {
              步骤: '后台刷新失败',
              账号: memberLogLabel(member),
              错误: e?.message || String(e),
            }).catch(() => {});
          });
        }
        return sendJson(res, created ? 201 : 200, {
          status: 'done',
          member: await enrichMemberSessions(toPublicMember(member)),
          email: got.email || null,
          created,
          purpose,
        });
      } catch (e) {
        claim.release();
        await writeAppLog('添加账号', {
          步骤: '入池失败',
          结果: '失败',
          操作者: req.consoleUser,
          错误: e?.message || String(e),
        });
        throw e;
      }
    }

    if (method === 'GET' && pathname === '/api/export/accounts') {
      const members = await getAllMembersInternal();
      await writeAppLog('导出账号', { 操作者: req.consoleUser, 账号数: members.length });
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

    if (method === 'GET' && pathname === '/api/switch-approvals') {
      return sendJson(
        res,
        200,
        await listApprovalsFor({
          username: String(req.consoleUser || ''),
          isAdmin: await isAdminUsername(req.consoleUser),
        }),
      );
    }

    const approvalMatch = pathname.match(/^\/api\/switch-approvals\/([^/]+)\/(approve|reject)$/);
    if (approvalMatch && method === 'POST') {
      const approve = approvalMatch[2] === 'approve';
      const { row, member } = await decideSwitchApproval(decodeURIComponent(approvalMatch[1]), {
        approve,
        reviewer: {
          username: String(req.consoleUser || ''),
          isAdmin: await isAdminUsername(req.consoleUser),
        },
      });
      await writeAppLog('使用审批', {
        步骤: approve ? '批准' : '拒绝',
        操作者: req.consoleUser,
        申请人: row.requester,
        账号: memberLogLabel(member),
      });
      await pushSwitchApprovalNotice({
        kind: row.status,
        row,
        member,
        actor: String(req.consoleUser || ''),
      });
      return sendJson(res, 200, { ok: true, status: row.status });
    }

    const deviceMatch = pathname.match(/^\/api\/members\/([^/]+)\/devices\/([^/]+)$/);
    if (deviceMatch && method === 'DELETE') {
      await assertAdmin(req);
      const id = decodeURIComponent(deviceMatch[1]);
      const hostname = decodeURIComponent(deviceMatch[2]).trim();
      const member = await getMemberInternal(id);
      if (!member) throw new Error('成员不存在');
      if (!hostname) throw new Error('缺少设备名');
      await deleteHostActivitySince(id, hostname, new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString());
      resetComputerUsageCache();
      await writeAppLog('删除使用记录', {
        步骤: '完成',
        操作者: req.consoleUser,
        账号: memberLogLabel(member),
        主机名: hostname,
      });
      return sendJson(res, 200, { ok: true });
    }

    const sessionRecycleMatch = pathname.match(/^\/api\/members\/([^/]+)\/sessions\/([^/]+)$/);
    if (sessionRecycleMatch && method === 'DELETE') {
      const id = decodeURIComponent(sessionRecycleMatch[1]);
      const sessionId = decodeURIComponent(sessionRecycleMatch[2]);
      const member = await getMemberInternal(id);
      if (!member) throw new Error('成员不存在');
      // 回收会注销会话让对方掉线，只允许录入该账号的人和管理员
      const isOwner =
        member.addedBy && String(member.addedBy).toLowerCase() === String(req.consoleUser).toLowerCase();
      if (!isOwner && !(await isAdminUsername(req.consoleUser))) {
        const err = new Error('只有账号录入人或管理员可以回收票据');
        err.status = 403;
        throw err;
      }
      await logAppStep('回收票据', '开始', {
        操作者: req.consoleUser,
        账号: memberLogLabel(member),
      });
      const recycled = await recycleSeatTicket(id, sessionId);
      if (recycled.occupiedHostname) {
        await removeMemberPresence(id, recycled.occupiedHostname);
      }
      await writeAppLog('回收票据', {
        步骤: '完成',
        操作者: req.consoleUser,
        账号: memberLogLabel(member),
        主机名: recycled.occupiedHostname || undefined,
      });
      return sendJson(res, 200, {
        ok: true,
        member: attachAddedByLabels(
          [await enrichMemberSessions(await enrichPublicMemberFromEvents(member))],
          await listPublicUsers(),
        )[0],
      });
    }

    const memberMatch = pathname.match(
      /^\/api\/members\/([^/]+)(\/refresh|\/usage-events|\/turn-usage|\/previous-cycle|\/cycle-range|\/user-rules|\/switch|\/presence|\/approval|\/assigned-users|\/archive)?$/,
    );
    if (memberMatch) {
      const id = decodeURIComponent(memberMatch[1]);
      const suffix = memberMatch[2] || '';

      if (method === 'DELETE' && suffix === '/presence') {
        await assertAdmin(req);
        const hostname = String(url.searchParams.get('hostname') || '').trim();
        if (!hostname) throw new Error('缺少 hostname');
        await logAppStep('移除使用人', '开始', {
          操作者: req.consoleUser,
          账号: id,
          主机名: hostname,
        });
        const removed = await removeMemberPresence(id, hostname);
        if (!removed) {
          const err = new Error('该使用人不在此账号席位上');
          err.status = 404;
          throw err;
        }
        await logAppStep('移除使用人', '回收席位票', { 账号: id, 主机名: hostname });
        await recycleSeatForMemberHost(id, hostname);
        await writeAppLog('移除使用人', {
          步骤: '完成',
          操作者: req.consoleUser,
          账号: id,
          主机名: hostname,
        });
        return sendJson(res, 200, { ok: true });
      }

      if (method === 'GET' && !suffix) {
        const member = await getMemberInternal(id);
        if (!member) throw new Error('成员不存在');
        // 设备与切换记录只在「用户&切换」页签展示，用量页不必等这两项。
        const wantRecords =
          url.searchParams.get('records') === '1' || url.searchParams.get('records') === 'true';
        const [publicUsers, computerUsage, switchLogs] = await Promise.all([
          listPublicUsers(),
          wantRecords ? loadComputerUsage() : Promise.resolve(null),
          wantRecords ? listAccountSwitchLogs({ limit: 500 }) : Promise.resolve([]),
        ]);
        const publicMember = attachAddedByLabels(
          [await enrichMemberSessions(await enrichPublicMemberFromEvents(member))],
          publicUsers,
        )[0];
        const userLabel = new Map(
          publicUsers.map((u) => [u.username.toLowerCase(), u.alias || u.username]),
        );
        const labelOf = (name) => userLabel.get(String(name || '').toLowerCase()) || name;
        const { activeUsers } = await getMemberCapacity(member);
        const namedUsers = applyPresenceDisplayNames(
          [{ ...publicMember, activeUsers }],
          new Map(
            publicUsers
              .filter((user) => user.alias)
              .map((user) => [user.username.toLowerCase(), user.alias]),
          ),
        )[0].activeUsers;
        publicMember.activeUsers = namedUsers;
        if (wantRecords && computerUsage) {
          const entry = computerUsage.get(id);
          const inUseHosts = new Set(
            activeUsers.map((u) => String(u.hostname || '').trim().toLowerCase()),
          );
          Object.assign(publicMember, computerQuotaFields(entry), {
            maxComputers24h: getMaxComputers24h(),
            computerNextSlotAt: computerNextSlotAt(entry),
            computerDevices24h: computerUsageDevices(entry, { inUseHosts }).map((d) => ({
              ...d,
              users: d.users.map(labelOf),
            })),
            switchLogs: switchLogs
              .filter((log) => log.memberId === id)
              .slice(0, 50)
              .map((log) => ({ ...log, operatorLabel: labelOf(log.operatorUsername) })),
          });
        }
        try {
          const rows = await listBillingCycles(id, { limit: 100 });
          publicMember.billingCycles = await resolveDetailBillingCycles(member, rows);
        } catch {
          publicMember.billingCycles = { current: null, previous: null, cycles: [] };
        }
        try {
          publicMember.usage24h = await loadMemberUsage24h(id);
        } catch {
          publicMember.usage24h = null;
        }
        return sendJson(res, 200, { member: publicMember });
      }

      if (method === 'GET' && suffix === '/turn-usage') {
        await assertAdmin(req);
        const aliasByUser = await operatorAliasByUser();
        const label = (row) => ({ ...row, operatorLabel: aliasByUser.get(row.username.toLowerCase()) || row.username });
        const turns = await memberTurnUsage(id);
        return sendJson(res, 200, {
          records: turns.map(label),
          todayUsers: todayUsageByUser(turns).map(label),
        });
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
          const meta = await getUsageEventsMeta(id);
          // 打开详情先读库；只有手动同步或库空才打 Cursor。
          if (forceSync || !meta.count) {
            if (forceSync) {
              await logAppStep('同步用量事件', '强制同步', {
                账号: memberLogLabel(member),
                操作者: req.consoleUser,
              });
            }
            const waitUntil = Date.now() + 30_000;
            while (refreshingIds.has(id) && Date.now() < waitUntil) {
              await new Promise((r) => setTimeout(r, 200));
            }
            const synced = await ensureMemberUsageEventsSynced(id, member.cookieValue, {
              force: forceSync || !meta.count,
            });
            if (forceSync || !synced.skipped) {
              await writeAppLog('同步用量事件', {
                步骤: '完成',
                账号: memberLogLabel(member),
                跳过: synced.skipped || undefined,
                拉取记录数: synced.fetched,
                落库记录数: synced.upserted,
              });
            }
          }
        } catch (syncErr) {
          // 上游 401 不能抛出去，否则详情页会把看板登录态清掉。
          console.warn('[usage-events] sync 失败', id, syncErr?.message || syncErr);
          syncError = syncErr?.message || String(syncErr);
          await writeAppLog('同步用量事件', {
            步骤: '失败',
            账号: memberLogLabel(member),
            错误: syncError,
          });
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
          await logAppStep('拉取用户规则', '开始', { 账号: memberLogLabel(member) });
          const rules = await fetchUserRules(member.cookieValue);
          await writeAppLog('拉取用户规则', { 步骤: '完成', 账号: memberLogLabel(member) });
          return sendJson(res, 200, { rules });
        } catch (e) {
          await writeAppLog('拉取用户规则', {
            步骤: '失败',
            账号: memberLogLabel(member),
            错误: e?.message || String(e),
          });
          // 上游 401 原样透传会被前端当成看板登录失效而跳登录页
          throw new Error(`拉取用户规则失败：${e?.message || e}`);
        }
      }

      if (method === 'POST' && suffix === '/refresh') {
        await assertAdmin(req);
        await logAppStep('刷新', '控制台单账号', { 账号: id, 操作者: req.consoleUser });
        const member = await refreshOne(id, { source: '控制台', trigger: '单账号刷新' });
        return sendJson(res, 200, { member });
      }
      if (method === 'POST' && suffix === '/archive') {
        await assertAdmin(req);
        const body = await readBody(req);
        const archived = body?.archived !== false;
        const existing = await getMemberInternal(id);
        if (!existing) throw new Error('成员不存在');
        const member = await setMemberArchived(id, archived);
        await writeAppLog(archived ? '归档账号' : '取消归档', {
          步骤: '完成',
          操作者: req.consoleUser,
          账号: memberLogLabel(member),
        });
        return sendJson(res, 200, { member });
      }
      if (method === 'POST' && suffix === '/approval') {
        const { member, who } = await switchPrecheck(id, String(req.consoleUser || ''));
        if (!needsSwitchApproval(member, who)) throw new Error('该账号无需审批，可直接使用');
        const { row, created } = await requestSwitchApproval(member.id, who.username);
        if (created) {
          await writeAppLog('使用审批', {
            步骤: '发起',
            操作者: req.consoleUser,
            账号: memberLogLabel(member),
            审批人: member.addedBy || '管理员',
          });
          await pushSwitchApprovalNotice({ kind: 'request', row, member });
        }
        return sendJson(res, 200, { ok: true, status: row.status, created });
      }

      if (suffix === '/assigned-users' && (method === 'GET' || method === 'PUT')) {
        const member = await getMemberInternal(id);
        if (!member) throw new Error('成员不存在');
        const isOwner =
          member.addedBy && String(member.addedBy).toLowerCase() === String(req.consoleUser).toLowerCase();
        if (!isOwner && !(await isAdminUsername(req.consoleUser))) {
          const err = new Error('只有账号录入人或管理员可以设置使用人');
          err.status = 403;
          throw err;
        }
        const options = (await listPublicUsers())
          .filter((u) => !u.disabled && !u.pending)
          .map((u) => ({ username: u.username, label: u.alias || u.username }));
        if (method === 'GET') {
          return sendJson(res, 200, { assignedUsers: member.assignedUsers || [], options });
        }
        const body = await readBody(req);
        const wanted = new Set(
          (Array.isArray(body?.usernames) ? body.usernames : [])
            .map((u) => String(u).trim().toLowerCase())
            .filter(Boolean),
        );
        const usernames = options.filter((u) => wanted.has(u.username.toLowerCase())).map((u) => u.username);
        if (usernames.length !== wanted.size) throw new Error('包含不存在或已禁用的用户');
        await setMemberAssignedUsers(id, usernames);
        await writeAppLog('设置使用人', {
          操作者: req.consoleUser,
          账号: memberLogLabel(member),
          使用人: usernames.length ? usernames.join('、') : '（取消指定）',
        });
        return sendJson(res, 200, { ok: true, assignedUsers: usernames });
      }

      if (method === 'POST' && suffix === '/switch') {
        await logAppStep('切换发起', '开始', { 操作者: req.consoleUser, 账号: id });
        const result = await createAccountSwitch({
          memberId: id,
          operatorUsername: String(req.consoleUser || ''),
          clientIp: clientIpOf(req),
        });
        await writeAppLog('切换发起', {
          步骤: '完成',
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
        const fields = Object.keys(body || {}).filter(
          (k) => !/token|cookie|password|secret/i.test(k),
        );
        await logAppStep('更新账号', '开始', { 操作者: req.consoleUser, 账号: id });
        const member = await updateMember(id, body);
        await writeAppLog('更新账号', {
          步骤: '完成',
          操作者: req.consoleUser,
          账号: memberLogLabel(member),
          字段: fields.length ? fields.join('、') : undefined,
        });
        return sendJson(res, 200, { member });
      }
      if (method === 'DELETE' && !suffix) {
        await assertAdmin(req);
        const existing = await getMemberInternal(id);
        await logAppStep('删除账号', '开始', {
          操作者: req.consoleUser,
          账号: existing ? memberLogLabel(existing) : id,
        });
        // 只从号池摘掉；席位一并清，不碰 Cursor/插件本机授权
        const cleared = await clearPresenceForMember(id);
        await deleteMember(id);
        await writeAppLog('删除账号', {
          步骤: '完成',
          操作者: req.consoleUser,
          账号: existing ? memberLogLabel(existing) : id,
          清席位: cleared || undefined,
        });
        return sendJson(res, 200, { ok: true, clearedPresence: cleared });
      }
    }

    if (method === 'POST' && pathname === '/api/refresh-all') {
      await logAppStep('全量刷新', '控制台触发', { 操作者: req.consoleUser });
      const members = await refreshAll(REFRESH_CONCURRENCY, { source: '控制台', trigger: '刷新用量' });
      return sendJson(res, 200, {
        members,
        summary: buildTeamSummary(members.map((m) => m || {}).filter(Boolean)),
      });
    }

    if (method === 'GET' || method === 'HEAD') {
      if (pathname === '/' || pathname === '/index.html') {
        if (!readSessionFromRequest(req)) {
          res.writeHead(302, { Location: loginRedirectUrl(url), ...SECURITY_HEADERS });
          res.end();
          return;
        }
      }
      const rel = pathname === '/' ? '/index.html' : pathname;
      if (!PUBLIC_STATIC.has(rel) && requiresConsoleAuth(rel, method) && !readSessionFromRequest(req)) {
        res.writeHead(302, { Location: loginRedirectUrl(url), ...SECURITY_HEADERS });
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
    const status = caughtHttpStatus(e);
    const urlPath = String(req.url || '').split('?')[0];
    if (urlPath.startsWith('/api/') && urlPath !== '/api/health') {
      await writeAppLog('接口失败', {
        方法: req.method || 'GET',
        路径: urlPath,
        状态: status,
        操作者: req.consoleUser || undefined,
        IP: clientIpOf(req) || undefined,
        错误: e?.message || String(e),
      }).catch(() => {});
    }
    sendJson(res, status, { error: e?.message || String(e), code: e?.code });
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
await logAppStep('启动', '存储已打开', { 存储: getStoreDriver() });
await initUsers();
await logAppStep('启动', '控制台账号已就绪');
const addedByFilled = await backfillMemberAddedBy().catch((e) => {
  console.warn('[members] 回填录入人失败:', e?.message || e);
  writeAppLog('启动', { 步骤: '回填录入人失败', 错误: e?.message || String(e) }).catch(() => {});
  return 0;
});
if (addedByFilled) {
  console.log(`[members] 已回填录入人 ${addedByFilled} 个`);
  await logAppStep('启动', '回填录入人', { 账号数: addedByFilled });
}
await hydratePresenceFromAppLog();
await logAppStep('启动', '席位日志回填完成');
// 席位以库为准：启动时用切换/上报审计把归属纠正写回，之后靠插件上报与人工维护
const presenceReconciled = await reconcilePresenceFromActivity().catch((e) => {
  console.warn('[presence] 纠正写库失败:', e?.message || e);
  writeAppLog('启动', { 步骤: '纠正席位失败', 错误: e?.message || String(e) }).catch(() => {});
  return 0;
});
if (presenceReconciled) {
  console.log(`[presence] 已纠正写库 ${presenceReconciled} 条席位`);
  await logAppStep('启动', '纠正席位', { 条数: presenceReconciled });
}
setupServerAutoRefresh();
setupPrevCyclePreloadSchedule();
setupLogPruneSchedule();
setupUsagePercentArchiveSchedule();
setupExpiringNotifySchedule();
setupSwitchSweepSchedule();

server.listen(PORT, HOST, async () => {
  const release = getAppRelease();
  console.log(`cursor-team-usage → http://${HOST}:${PORT}`);
  console.log(
    `版本：${release.version || '未知'}${release.releasedAt ? `（${release.releasedAt}）` : ''}`,
  );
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
    步骤: '完成',
    地址: `http://${HOST}:${PORT}`,
    存储: getStoreDriver(),
    出站代理: httpProxyInfo.enabled
      ? httpProxyInfo.httpsProxy || httpProxyInfo.httpProxy
      : '直连',
    自动刷新秒: getServerAutoRefreshSec(),
    日志保留天: getLogRetentionDays(),
    插件鉴权: isAccessKeyConfigured() ? '已启用' : '未配置',
    版本: release.version || undefined,
    发版日期: release.releasedAt || undefined,
  });
});
