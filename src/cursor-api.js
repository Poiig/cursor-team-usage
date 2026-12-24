/**
 * Cursor 用量客户端。
 * 用每人一份会话 cookie 调用 cursor.com 非官方 dashboard / Connect 接口，
 * 拉取计划、请求额度、花费上限与账单周期用量。
 */

import {
  buildCookieValue,
  decodeJwtPayload,
  jwtFromCookie,
  sessionFromCookie,
  userIdFromSub,
} from './auth.js';
import { isSyntheticEventId as isSyntheticEventIdFromUsage } from './usage-events.js';
import { writeAppLog } from './app-log.js';

/** 与桌面端 / 看板页同一类 UA，避免自定义标识被当成脚本流量。 */
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Cursor/2.0.0 Chrome/132.0.0.0 Electron/34.0.0 Safari/537.36';
/** 与 OpenUsage 一致：单页尽量大，减少 get-filtered-usage-events 往返。 */
const PAGE_SIZE = 1000;
/** 单次拉取页数上限；过小会把重度账号周期截成不足，tokens/模型严重偏低。 */
const MAX_PAGES = 500;
/** 翻页间隔：正常打开用量页不会连打下一页。 */
export const USAGE_EVENTS_PAGE_GAP_MS = 400;
/** 快照里多接口之间的间隔，避免一次 Promise.all 齐打。 */
export const SNAPSHOT_API_BATCH_GAP_MS = 250;
/** 快照接口每批并行数。 */
export const SNAPSHOT_API_BATCH_SIZE = 2;
/** 与 OpenUsage 一致：Cursor 桌面 OAuth client，JWT 自身兼作 refresh_token。 */
const CURSOR_OAUTH_CLIENT_ID = 'KbZUR41cY7W6zRSdpSUJ7I7mLYBKOCmB';
/** 到期前一周主动换票，避免机器休眠跨过 exp。 */
export const CURSOR_REFRESH_LEAD_MS = 7 * 86400000;
/** 提前续票失败后的冷却，避免每轮刷新都打 /oauth/token。 */
const EARLY_RENEW_HOLD_MS = 15 * 60 * 1000;
/** Retry-After 账号级上限（对齐 OpenUsage 最长约 1 小时）。 */
export const CURSOR_RETRY_AFTER_CAP_MS = 60 * 60 * 1000;
/** 单次请求内对 Retry-After 的等待上限，更长的交给账号级退避。 */
const INLINE_RETRY_AFTER_CAP_MS = 10 * 1000;

/** @type {Map<string, number>} userId → 提前续票冷却截止 */
const earlyRenewHoldUntil = new Map();

/** cursor.com 看板请求：补齐 Chromium/Cursor 会带的头，降低被当成脚本流量的概率。 */
const BROWSER_HEADERS = {
  Accept: '*/*',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  Origin: 'https://cursor.com',
  Referer: 'https://cursor.com/dashboard?tab=usage',
  'User-Agent': USER_AGENT,
  'sec-ch-ua': '"Chromium";v="132", "Google Chrome";v="132", "Not_A Brand";v="24"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Windows"',
  'sec-fetch-dest': 'empty',
  'sec-fetch-mode': 'cors',
  'sec-fetch-site': 'same-origin',
};

/** api2.cursor.sh Connect 请求：桌面端同样带 JSON Accept 与 Cursor UA。 */
const CURSOR_CONNECT_HEADERS = {
  Accept: 'application/json',
  'User-Agent': USER_AGENT,
};

/** @param {number} ms */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const TRANSIENT_ERROR_RE =
  /UND_ERR_(CONNECT|HEADERS|BODY)_TIMEOUT|UND_ERR_SOCKET|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|EAI_AGAIN|EPIPE|ENOTFOUND|fetch failed|请求超时|terminated|other side closed|socket hang up|AbortError|TimeoutError|aborted due to timeout/i;

/**
 * 短暂网络/限流失败：可重试，且有旧快照时不要写成看板上的红条。
 * 401/403 是会话问题，不算短暂。
 */
export function isTransientCursorError(error) {
  if (!error) return false;
  if (error.retryable === true) return true;
  const status = Number(error.status);
  if (status === 408 || status === 425 || status === 429 || status >= 500) return true;
  const code = String(error.code || error.cause?.code || '');
  const msg = String(error.message || error);
  return TRANSIENT_ERROR_RE.test(code) || TRANSIENT_ERROR_RE.test(msg);
}

/**
 * 会话被 Cursor 拒绝（登出/吊销/假 Token）。本机 JWT 未过期仍可能如此。
 * @param {any} error
 */
export function isCursorAuthFailure(error) {
  if (!error) return false;
  const status = Number(error.status);
  if (status === 401 || status === 403) return true;
  const msg = String(error.message || error);
  return /not_authenticated|HTTP 40[13]|会话鉴权失效|会话已失效/i.test(msg);
}

/**
 * 把 Headers / 普通对象收成可展开的头表。
 * @param {HeadersInit | undefined} headers
 * @returns {Record<string, string>}
 */
function headerMap(headers) {
  if (!headers) return {};
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    return Object.fromEntries(headers.entries());
  }
  return { ...headers };
}

/**
 * 按目标主机补浏览器或 Cursor 桌面端头；调用方已写的 Cookie / Authorization 优先。
 * @param {string} url
 * @param {HeadersInit | undefined} headers
 */
export function mergeCursorClientHeaders(url, headers) {
  const current = headerMap(headers);
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {
    return current;
  }
  const base =
    host === 'cursor.com' || host.endsWith('.cursor.com')
      ? BROWSER_HEADERS
      : host === 'cursor.sh' || host.endsWith('.cursor.sh')
        ? CURSOR_CONNECT_HEADERS
        : null;
  return base ? { ...base, ...current } : current;
}

/**
 * 工厂函数按批并行，批间留间隔，降低突发请求密度。
 * @template T
 * @param {Array<() => Promise<T>>} factories
 * @param {{ batchSize?: number, gapMs?: number }} [opts]
 * @returns {Promise<T[]>}
 */
export async function settleInBatches(factories, opts = {}) {
  const batchSize = Math.max(1, Number(opts.batchSize) || SNAPSHOT_API_BATCH_SIZE);
  const gapMs = Math.max(0, Number(opts.gapMs) || SNAPSHOT_API_BATCH_GAP_MS);
  /** @type {T[]} */
  const out = [];
  for (let i = 0; i < factories.length; i += batchSize) {
    if (i > 0 && gapMs > 0) await sleep(gapMs);
    const chunk = factories.slice(i, i + batchSize);
    out.push(...(await Promise.all(chunk.map((fn) => fn()))));
  }
  return out;
}

/**
 * 看板对外的 HTTP 状态。Cursor 上游 401 若原样返回，详情页会把人踢回登录页。
 * @param {any} e
 */
export function caughtHttpStatus(e) {
  const msg = String(e?.message || e || '');
  const status = Number(e?.status) || (/不存在/.test(msg) ? 404 : 400);
  if (status !== 401 && status !== 403) return status;
  const code = e?.code;
  if (code === 'UNAUTHORIZED' || code === 'OPERATOR_PROOF' || code === 'INSTALL_TOKEN') return status;
  if (status === 403 && /管理员/.test(msg)) return status;
  if (status === 401 && /用户名或密码错误|未登录/.test(msg)) return status;
  if (/not_authenticated|cursor\.com|api2\.cursor|HTTP 40[13]|会话鉴权/.test(msg)) return 400;
  return status;
}

/** 网络抖动和服务端错误可重试；429 交给账号 hold，立刻再打会加重限流。 */
function isRetryableError(error) {
  if (Number(error?.status) === 429) return false;
  return isTransientCursorError(error);
}

/** Cursor 限流：快照里的用量事件不能当空结果吞掉。 */
export function isCursorRateLimited(error) {
  if (Number(error?.status) === 429) return true;
  return /HTTP 429|Rate limit exceeded/i.test(String(error?.message || error || ''));
}

/** 连接超时要多等一会儿，250ms 时对端往往还没恢复。 */
function retryDelayMs(error, attempt) {
  if (error?.retryAfterMs) {
    return Math.min(error.retryAfterMs, INLINE_RETRY_AFTER_CAP_MS);
  }
  const slow = /TIMEOUT|ETIMEDOUT|ENETUNREACH|UND_ERR_CONNECT|AbortError|aborted/i.test(
    String(error?.code || error?.cause?.code || error?.name || error?.message || ''),
  );
  // 6.80 到 cursor.com 偶发连不上，多歇一会再撞
  if (attempt === 0) return slow ? 1500 : 250;
  if (attempt === 1) return slow ? 4000 : 750;
  return slow ? 6000 : 1500;
}

/**
 * 单次带超时请求。
 * @param {string} url
 * @param {RequestInit} options
 * @param {number} timeoutMs
 */
async function fetchJsonOnce(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...options,
      headers: mergeCursorClientHeaders(url, options?.headers),
      signal: controller.signal,
    });
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
    if (!res.ok) {
      const detail = data?.message || data?.error;
      // 部分接口把错误包成对象返回，String() 会变成 [object Object]；展开后截断，避免整段响应体进日志
      const reason =
        typeof detail === 'string' ? detail : detail ? JSON.stringify(detail).slice(0, 300) : '';
      const err = new Error(
        reason ? `${reason} (HTTP ${res.status}): ${url}` : `HTTP ${res.status}: ${url}`,
      );
      err.status = res.status;
      const retryAfter = Number(res.headers.get('retry-after'));
      if (Number.isFinite(retryAfter) && retryAfter > 0) {
        // 完整 Retry-After 留给账号级 hold；单次请求内最多干等 INLINE 上限
        err.retryAfterMs = Math.min(retryAfter * 1000, CURSOR_RETRY_AFTER_CAP_MS);
      }
      throw err;
    }
    return data;
  } catch (e) {
    if (e?.name === 'AbortError') {
      const err = new Error(`请求超时: ${url}`);
      err.retryable = true;
      throw err;
    }
    // fetch 的网络层异常只报笼统的 fetch failed / terminated，真实原因（ECONNRESET、连接超时等）在 cause 里
    if (e instanceof TypeError && e.cause) {
      const cause = e.cause;
      const err = new Error(`${e.message} (${cause.code || cause.message || cause.name}): ${url}`, {
        cause,
      });
      err.retryable = true;
      throw err;
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Cursor 接口统一重试：首次失败后 250ms、750ms 退避。参考 OpenUsage：
 * 认证失败只在能刷新 Token 时才重试；本服务没有 refresh 流程，因此 401/403 直接返回。
 * @param {string} url
 * @param {RequestInit} options
 * @param {number} [timeoutMs]
 */
async function fetchJson(url, options, timeoutMs = 20000) {
  // 3 次尝试：应对 6.80→cursor.com 偶发连接超时
  const maxRetries = 3;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchJsonOnce(url, options, timeoutMs);
    } catch (error) {
      if (attempt >= maxRetries || !isRetryableError(error)) throw error;
      const delayMs = retryDelayMs(error, attempt);
      await writeAppLog('Cursor接口', {
        步骤: '重试',
        次数: attempt + 1,
        等待毫秒: delayMs,
        地址: url,
        错误: error?.message || String(error),
      });
      await sleep(delayMs);
    }
  }
}

/**
 * @param {unknown} v
 * @returns {number | null}
 */
function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Stripe customerBalance：负值表示预付余额（美分），正值是欠款忽略。
 * @param {any} stripeBody
 */
export function stripePrepaidCents(stripeBody) {
  const balance = num(stripeBody?.customerBalance);
  if (balance == null || balance >= 0) return 0;
  return Math.abs(balance);
}

/**
 * usage-summary 的 onDemand 桶：个人优先，不可用再回退 team。
 * @param {any} bucket
 * @param {'individual' | 'team'} source
 */
export function parseOnDemandBucket(bucket, source) {
  if (!bucket || typeof bucket !== 'object') return null;
  const usedCents = num(bucket.used) ?? 0;
  const limitCents = num(bucket.limit);
  const remainingCents = num(bucket.remaining);
  // 有上限或已花费才算可用；空壳 individual 不能挡住 team 回退。
  if (!((limitCents != null && limitCents > 0) || usedCents > 0)) return null;
  return {
    enabled: Boolean(bucket.enabled) || usedCents > 0,
    usedCents,
    limitCents,
    remainingCents,
    source,
  };
}

/**
 * GetCurrentPeriodUsage.spendLimitUsage → On-demand。
 * spend 与 limit 必须同预算（individual / pooled），对齐 OpenUsage #1661。
 * @param {any} spendLimitUsage
 */
export function resolveOnDemandFromSpendLimit(spendLimitUsage) {
  if (!spendLimitUsage || typeof spendLimitUsage !== 'object') return null;
  const individualLimit = num(spendLimitUsage.individualLimit);
  const pooledLimit = num(spendLimitUsage.pooledLimit) ?? 0;
  const pooledUsed = num(spendLimitUsage.pooledUsed) ?? 0;
  const limitType = String(spendLimitUsage.limitType || '').toLowerCase();
  const isTeamByShape = limitType === 'team' || pooledLimit > 0;
  const hasTeamSpend = isTeamByShape || pooledUsed > 0;

  /** @type {number} */
  let limit;
  /** @type {string[]} */
  let spentKeys;
  /** @type {string | null} */
  let remainingKey;
  /** @type {'individual' | 'team'} */
  let source;

  if (individualLimit != null) {
    limit = individualLimit;
    spentKeys = hasTeamSpend ? ['individualUsed'] : ['individualUsed', 'totalSpend'];
    remainingKey = 'individualRemaining';
    source = 'individual';
  } else if (pooledLimit > 0) {
    limit = pooledLimit;
    spentKeys = ['pooledUsed'];
    remainingKey = 'pooledRemaining';
    source = 'team';
  } else {
    limit = 0;
    spentKeys = ['individualUsed', 'pooledUsed', 'totalSpend'];
    remainingKey = null;
    source = isTeamByShape ? 'team' : 'individual';
  }

  const reported = spentKeys.map((k) => num(spendLimitUsage[k])).filter((n) => n != null);
  const remaining = remainingKey ? num(spendLimitUsage[remainingKey]) : null;
  let usedCents = 0;
  const positive = reported.find((n) => n > 0);
  if (positive != null) usedCents = positive;
  else {
    const inferred = remaining != null ? Math.max(0, limit - remaining) : 0;
    usedCents = inferred > 0 ? inferred : (reported[0] ?? 0);
  }

  if (!(limit > 0) && !(usedCents > 0)) return null;
  return {
    enabled: true,
    usedCents,
    limitCents: limit > 0 ? limit : null,
    remainingCents: remaining,
    source,
  };
}

/**
 * period 的 spendLimitUsage 优先；否则用 summary（含 team 回退）。
 * @param {ReturnType<typeof resolveOnDemandFromSpendLimit> | null | undefined} periodOd
 * @param {ReturnType<typeof parseOnDemandBucket> | null | undefined} summaryOd
 */
export function preferOnDemand(periodOd, summaryOd) {
  if (periodOd && ((periodOd.limitCents ?? 0) > 0 || (periodOd.usedCents ?? 0) > 0)) {
    return periodOd;
  }
  return summaryOd || periodOd || null;
}

/**
 * 信用赠额 + Stripe 预付 → 剩余可用 Credits（美元）。
 * @param {any} creditGrants GetCreditGrantsBalance 响应
 * @param {number} stripeBalanceCents
 */
export function combineCredits(creditGrants, stripeBalanceCents = 0) {
  const hasCreditGrants = creditGrants?.hasCreditGrants === true;
  const grantTotalCents = hasCreditGrants ? (num(creditGrants.totalCents) ?? 0) : 0;
  const grantUsedCents = hasCreditGrants ? (num(creditGrants.usedCents) ?? 0) : 0;
  const hasValidGrantData = hasCreditGrants && grantTotalCents > 0;
  const stripe = Math.max(0, Number(stripeBalanceCents) || 0);
  const combinedTotalCents = (hasValidGrantData ? grantTotalCents : 0) + stripe;
  const remainingCents = Math.max(
    0,
    combinedTotalCents - (hasValidGrantData ? grantUsedCents : 0),
  );
  if (combinedTotalCents <= 0 && !hasValidGrantData) return null;
  return {
    remainingDollars: Math.round((remainingCents / 100) * 100) / 100,
    totalCents: combinedTotalCents,
    usedCents: hasValidGrantData ? grantUsedCents : 0,
  };
}

/**
 * 统一账号（Cursor+X+Grok）Credits：GetComplatCreditBalance.usdRemainingCents。
 * @param {any} body
 */
export function complatCreditsFromBalance(body) {
  if (!body || typeof body !== 'object') return null;
  const remaining = num(body.usdRemainingCents);
  if (remaining == null) return null;
  const remainingCents = Math.max(0, remaining);
  return {
    remainingDollars: Math.round((remainingCents / 100) * 100) / 100,
    totalCents: remainingCents,
    usedCents: 0,
    source: 'complat',
  };
}

/**
 * dashboard Additional usage（统一账号月度超额，从 credits 扣）。
 * limitCents===0 视为关闭；无上限时仍展示已用金额（可为 $0）。
 * @param {any} status v2/usage-status 响应
 */
export function parseAdditionalUsage(status) {
  if (!status || typeof status !== 'object') return null;
  if (String(status.availability || 'available') !== 'available') return null;
  const monthly = status.monthlyUsage;
  if (!monthly || typeof monthly !== 'object') return null;
  if (monthly.additionalUsageOff === true) return null;
  // limitCents 缺省=无上限；显式 0=关闭。不能用 num(null)（Number(null)===0）。
  if (monthly.limitCents === 0 || monthly.limitCents === '0') return null;
  const limitCents =
    monthly.limitCents == null || monthly.limitCents === ''
      ? null
      : num(monthly.limitCents);
  if (limitCents === 0) return null;
  const usedCents = Math.max(0, num(monthly.usedCents) ?? 0);
  if (limitCents == null) {
    return {
      enabled: true,
      usedCents,
      limitCents: null,
      remainingCents: null,
      source: 'additional',
      resetsAt: typeof monthly.resetsAt === 'string' ? monthly.resetsAt : null,
      periodStart: typeof monthly.periodStart === 'string' ? monthly.periodStart : null,
    };
  }
  if (!(limitCents > 0)) return null;
  return {
    enabled: true,
    usedCents,
    limitCents,
    remainingCents: Math.max(0, limitCents - usedCents),
    source: 'additional',
    resetsAt: typeof monthly.resetsAt === 'string' ? monthly.resetsAt : null,
    periodStart: typeof monthly.periodStart === 'string' ? monthly.periodStart : null,
  };
}

const ORG_MEMBERSHIP_TYPES = new Set(['enterprise', 'team']);

/**
 * 展示用套餐名：org 席位 membership 优先于 GetPlanInfo 仍写的 Pro。
 * @param {string | null | undefined} planInfoName
 * @param {string | null | undefined} membershipType
 */
export function resolvePlanDisplayName(planInfoName, membershipType) {
  const membership = String(membershipType || '')
    .trim()
    .toLowerCase();
  const planInfo = String(planInfoName || '').trim();
  const planLower = planInfo.toLowerCase();
  if (
    membership &&
    ORG_MEMBERSHIP_TYPES.has(membership) &&
    (!planInfo || planLower === 'pro' || planLower === 'pro plan')
  ) {
    return membership;
  }
  return planInfo || membership || null;
}

/**
 * planUsage 不可用时，Enterprise/Team 回退 /api/usage 请求额度。
 * @param {{ totalPercentUsed?: number | null, autoPercentUsed?: number | null, apiPercentUsed?: number | null, planLimitDollars?: number | null }} planMeters
 * @param {string | null | undefined} membershipOrPlan
 */
export function shouldUseRequestBasedFallback(planMeters, membershipOrPlan) {
  const hasPercent = planMeters?.totalPercentUsed != null;
  const hasModels =
    planMeters?.autoPercentUsed != null || planMeters?.apiPercentUsed != null;
  const hasLimit =
    planMeters?.planLimitDollars != null && planMeters.planLimitDollars > 0;
  if (hasPercent || hasModels || hasLimit) return false;
  const name = String(membershipOrPlan || '')
    .trim()
    .toLowerCase();
  return name === 'enterprise' || name === 'team' || name === '';
}

/**
 * Today/Spend 美元只计官方按量（USAGE_BASED）；Included/Free 计 $0，token 仍累计。
 * 无 kind 的旧行：有 chargedCents 仍计（兼容缺字段）。
 * @param {{ kind?: string, chargedCents?: number | null }} e
 */
export function isUsageBasedCharge(e) {
  const kind = String(e?.kind || '');
  if (/ERRORED|FREE|INCLUDED|CUSTOM_SUBSCRIPTION/i.test(kind)) return false;
  if (/USAGE_BASED|ON_?DEMAND/i.test(kind)) return true;
  if (!kind) return e?.chargedCents != null && Number(e.chargedCents) > 0;
  return false;
}

/** @param {{ kind?: string, chargedCents?: number | null }} e */
export function eventBilledCents(e) {
  if (!isUsageBasedCharge(e)) return 0;
  const cents = num(e?.chargedCents);
  return cents != null && cents > 0 ? cents : 0;
}

/**
 * 用 refresh_token（通常即当前 JWT）换新 access_token。
 * @param {string} refreshToken
 */
export async function refreshCursorAccessToken(refreshToken) {
  const token = String(refreshToken || '').trim();
  if (!token) throw new Error('缺少 refresh_token');
  const data = await fetchJson('https://api2.cursor.sh/oauth/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': USER_AGENT,
    },
    body: JSON.stringify({
      grant_type: 'refresh_token',
      client_id: CURSOR_OAUTH_CLIENT_ID,
      refresh_token: token,
    }),
  });
  if (data?.shouldLogout === true) {
    const err = new Error('会话已失效，需重新登录');
    err.status = 401;
    throw err;
  }
  const accessToken = data?.access_token;
  if (!accessToken || typeof accessToken !== 'string') {
    throw new Error('刷新 Token 未返回 access_token');
  }
  return {
    accessToken,
    refreshToken:
      typeof data.refresh_token === 'string' && data.refresh_token
        ? data.refresh_token
        : accessToken,
  };
}

/**
 * 已过期或进入临期窗口时换票并拼回 cookie；无需换或冷却中返回 null。
 * 提前续票失败且 JWT 未过期时进入冷却，保留旧票（对齐 OpenUsage early renewal hold）；
 * 非强制续票失败返回 { error } 供调用方落日志，强制续票失败直接抛出。
 * @param {string} cookieValue
 * @param {{ force?: boolean, leadMs?: number, refreshToken?: string | null }} [opts]
 * @returns {Promise<null | { cookieValue: string, refreshToken: string } | { error: Error }>}
 */
export async function renewCookieIfNeeded(cookieValue, opts = {}) {
  const session = sessionFromCookie(cookieValue);
  const jwt = jwtFromCookie(cookieValue);
  if (!session || !jwt) return null;
  const payload = decodeJwtPayload(jwt);
  const expMs = Number(payload?.exp) * 1000;
  const leadMs = opts.leadMs ?? CURSOR_REFRESH_LEAD_MS;
  const due =
    opts.force === true ||
    !Number.isFinite(expMs) ||
    expMs - Date.now() <= leadMs;
  if (!due) return null;
  if (!opts.force) {
    const holdUntil = earlyRenewHoldUntil.get(session.userId);
    if (holdUntil && holdUntil > Date.now()) return null;
  }
  try {
    const refreshWith = String(opts.refreshToken || jwt).trim() || jwt;
    // session_rt_ 绑定登录那台机器的 DPoP 私钥，看板换票必定 invalid_dpop_proof
    if (isDeviceBoundRefreshToken(refreshWith)) {
      throw new Error('设备绑定票据（session_rt_）看板无法续期，请用 OAuth 重新登录');
    }
    const tokens = await refreshCursorAccessToken(refreshWith);
    const newPayload = decodeJwtPayload(tokens.accessToken);
    const userId = newPayload?.sub
      ? userIdFromSub(String(newPayload.sub))
      : session.userId;
    earlyRenewHoldUntil.delete(session.userId);
    return {
      cookieValue: buildCookieValue(userId, tokens.accessToken),
      refreshToken: tokens.refreshToken,
    };
  } catch (error) {
    if (opts.force) throw error;
    if (Number.isFinite(expMs) && expMs > Date.now()) {
      // 设备绑定票据重试必败，冷却拉到 6 小时，免得每 15 分钟记一条续票失败
      const holdMs = isDeviceBoundRefreshToken(opts.refreshToken) ? 6 * 3600_000 : EARLY_RENEW_HOLD_MS;
      earlyRenewHoldUntil.set(session.userId, Date.now() + holdMs);
    }
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }
}

/**
 * 新版 Grok Build IDE 登录发的 refresh：只有持有本机 DPoP 私钥的 IDE 能换票，不能入池外借。
 * @param {unknown} refreshToken
 */
export function isDeviceBoundRefreshToken(refreshToken) {
  return String(refreshToken || '').startsWith('session_rt_');
}

/**
 * 向 Cursor 注销一张号池长票。IDE 点 Sign Out 走同一接口；票已失效视为注销成功。
 * 设备绑定票要本机 DPoP 私钥，看板注销不了。
 * @param {string} cookieValue
 * @param {{ refreshToken?: string | null }} [opts]
 */
export async function logoutCursorSession(cookieValue, opts = {}) {
  if (isDeviceBoundRefreshToken(opts.refreshToken) || isDeviceBoundRefreshToken(jwtFromCookie(cookieValue))) {
    const err = new Error('设备绑定票据看板无法注销，请在原登录机器上退出');
    err.status = 400;
    throw err;
  }
  const jwt = jwtFromCookie(cookieValue);
  if (!jwt) {
    const err = new Error('会话 Token 无效，无法注销');
    err.status = 400;
    throw err;
  }
  try {
    await fetchJson('https://api2.cursor.sh/auth/logout', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${jwt}`,
        'Content-Type': 'application/json',
        'x-cursor-client-type': 'desktop',
        'User-Agent': USER_AGENT,
      },
      // 该接口拒收空 body
      body: '{}',
    });
  } catch (e) {
    if (isCursorAuthFailure(e)) return;
    throw e;
  }
}

/** 毫秒时间戳 → ISO；非法则 null。 */
function msToIso(v) {
  const n = num(v);
  if (n == null || n <= 0) return null;
  const d = new Date(n);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** The X Subscription：included 额度按周重置。 */
export function isWeeklyIncludedUsage(period) {
  return String(period || '') === 'INCLUDED_USAGE_PERIOD_WEEKLY';
}

/**
 * 账单周期重置日：从周期起始日加一个月，并夹紧到目标月天数。
 * @param {string | undefined} startOfCycleIso
 */
export function computeResetIso(startOfCycleIso) {
  if (!startOfCycleIso) return undefined;
  const start = new Date(startOfCycleIso);
  if (Number.isNaN(start.getTime())) return undefined;
  const reset = new Date(start);
  const day = reset.getDate();
  reset.setDate(1);
  reset.setMonth(reset.getMonth() + 1);
  const daysInTargetMonth = new Date(reset.getFullYear(), reset.getMonth() + 1, 0).getDate();
  reset.setDate(Math.min(day, daysInTargetMonth));
  return reset.toISOString();
}

/**
 * 付费账期起点：GetPlanInfo 只给 billingCycleEnd，按 UTC 整月倒推并夹紧到目标月天数。
 * 周额度窗不能拿来当账期起点。
 * @param {string | null | undefined} endIso
 */
export function subscriptionCycleStartIso(endIso) {
  if (!endIso) return null;
  const end = new Date(endIso);
  if (Number.isNaN(end.getTime())) return null;
  const start = new Date(end);
  const day = start.getUTCDate();
  start.setUTCDate(1);
  start.setUTCMonth(start.getUTCMonth() - 1);
  const daysInTargetMonth = new Date(
    Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0),
  ).getUTCDate();
  start.setUTCDate(Math.min(day, daysInTargetMonth));
  return start.toISOString();
}

/**
 * 解析 /api/usage 的请求额度桶（形态未文档化，缺字段时返回 null）。
 * @param {any} data
 */
export function parseQuotaResponse(data) {
  if (!data || typeof data !== 'object') return null;
  let best = null;
  for (const [key, v] of Object.entries(data)) {
    if (!v || typeof v !== 'object') continue;
    if (!('numRequests' in v) && !('maxRequestUsage' in v)) continue;
    const quota = {
      used: num(v.numRequests) ?? num(v.numRequestsTotal) ?? 0,
      limit: num(v.maxRequestUsage),
    };
    if (key === 'gpt-4') {
      best = quota;
      break;
    }
    if (!best || (best.limit == null && quota.limit != null)) best = quota;
  }
  if (!best) return null;
  if (typeof data.startOfMonth === 'string') {
    best.startOfCycleIso = data.startOfMonth;
    best.resetIso = computeResetIso(data.startOfMonth);
  }
  return best;
}

/**
 * 缺官方 billingCycleEnd 时的估窗：保留官方起点时刻，终点按 +1 月估。
 * 不再用「自然月 1 号 0 点 → 今天 23:59」（会污染 cycleHistory，出现「月订只有 20 天」）。
 * @param {{ startOfCycleIso?: string } | null | undefined} quota
 * @returns {{ start: number, end: number, inferred: true } | null}
 */
export function billingCycleWindow(quota) {
  if (!quota?.startOfCycleIso) return null;
  const start = new Date(quota.startOfCycleIso);
  if (Number.isNaN(start.getTime())) return null;
  const end = new Date(start.getTime());
  end.setUTCMonth(end.getUTCMonth() + 1);
  return { start: start.getTime(), end: end.getTime(), inferred: true };
}

/**
 * 从事件行提取实际计费（分）。字符串按美元、数字按分处理。
 * @param {any} e
 */
function pickChargedCents(e) {
  if (e.chargedCents != null) return num(e.chargedCents);
  const asDollars = (v) => {
    if (v == null || v === '' || v === '-') return null;
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    const m = String(v).match(/([\d.]+)/);
    if (!m) return null;
    const parsed = parseFloat(m[1]);
    return Number.isFinite(parsed) ? Math.round(parsed * 100 * 1000) / 1000 : null;
  };
  return asDollars(e.usageBasedCosts) ?? asDollars(e.requestsCosts);
}

/**
 * 把 Cursor 原始 kind 映射成官方用量页 Type 文案（Included / Free / On-Demand）。
 * @param {string | undefined} kind
 */
export function usageKindLabel(kind) {
  const k = String(kind || '');
  if (!k) return '—';
  if (/FREE/i.test(k)) return 'Free';
  // The X Subscription 周池内调用
  if (/INCLUDED|CUSTOM_SUBSCRIPTION/i.test(k)) return 'Included';
  if (/USAGE_BASED|ON_?DEMAND|ERRORED/i.test(k)) return 'On-Demand';
  return k.replace(/^USAGE_EVENT_KIND_/, '').replaceAll('_', ' ');
}

/** 官方事件 id：新字段 usageEventId，旧字段 id / eventId。 */
function eventIdFromRaw(e) {
  const raw = e?.usageEventId ?? e?.id ?? e?.eventId;
  if (raw != null && String(raw) !== '' && String(raw) !== 'null') return String(raw);
  return `${e?.timestamp ?? 0}-${e?.model ?? e?.modelIntent ?? 'unknown'}`;
}

/**
 * Cost 列：套餐内/免费显示文案；按量计费显示美元。
 * @param {{ kind?: string, chargedCents?: number | null }} e
 */
export function usageCostLabel(e) {
  const type = usageKindLabel(e.kind);
  if (type === 'Included' || type === 'Free') return type;
  if (e.chargedCents != null && Number(e.chargedCents) > 0) {
    return `$${(Number(e.chargedCents) / 100).toFixed(2)}`;
  }
  return type === '—' ? '—' : type;
}

/**
 * 单次请求总 token（input + output + cache read），对齐官方 Tokens 列口径。
 * @param {{ inputTokens?: number, outputTokens?: number, cacheReadTokens?: number }} e
 */
export function eventTotalTokens(e) {
  return (e.inputTokens || 0) + (e.outputTokens || 0) + (e.cacheReadTokens || 0);
}

/**
 * 校验会话并拿到账号邮箱/姓名，用于成员卡片身份展示。
 * @param {{ cookieValue: string }} session
 */
export async function fetchMe(session) {
  const data = await fetchJson('https://cursor.com/api/auth/me', {
    method: 'GET',
    headers: {
      ...BROWSER_HEADERS,
      Cookie: `WorkosCursorSessionToken=${session.cookieValue}`,
    },
  });
  return { email: data?.email, name: data?.name };
}

/**
 * 套餐类型（pro / free 等）。
 * @param {{ cookieValue: string }} session
 */
export async function fetchStripeProfile(session) {
  const data = await fetchJson('https://cursor.com/api/auth/stripe', {
    method: 'GET',
    headers: {
      ...BROWSER_HEADERS,
      Cookie: `WorkosCursorSessionToken=${session.cookieValue}`,
    },
  });
  return {
    membershipType: String(
      data?.membershipType ?? data?.individualMembershipType ?? 'unknown',
    ).toLowerCase(),
    daysRemainingOnTrial: num(data?.daysRemainingOnTrial),
    teamId: num(data?.teamId),
    isTeamMember: Boolean(data?.isTeamMember),
    customerBalance: num(data?.customerBalance),
    stripePrepaidCents: stripePrepaidCents(data),
  };
}

/**
 * 只问套餐，不拉用量/事件。归档号与 Free 用这个判断有没有重新订阅。
 * stripe 鉴权失败会抛出，便于把票据失效写回 lastError。
 * @param {string} cookieValue
 */
export async function fetchMemberSubscription(cookieValue) {
  const session = sessionFromCookie(cookieValue);
  if (!session) throw new Error('会话 Token 格式无效');
  const stripe = await fetchStripeProfile(session);
  const planInfo = await fetchPlanInfo(session);
  const membershipType = stripe.membershipType;
  return {
    membershipType,
    planName: resolvePlanDisplayName(planInfo?.planName, membershipType),
  };
}

/**
 * Connect RPC 信用赠额余额（可选；企业座常无字段）。
 * @param {{ cookieValue: string }} session
 */
export async function fetchCreditGrantsBalance(session) {
  const jwt = jwtFromCookie(session.cookieValue);
  if (!jwt) return null;
  try {
    const data = await fetchJson(
      'https://api2.cursor.sh/aiserver.v1.DashboardService/GetCreditGrantsBalance',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${jwt}`,
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'User-Agent': USER_AGENT,
        },
        body: '{}',
      },
    );
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

/**
 * 当前周期 included/premium 请求额度。
 * @param {{ cookieValue: string, userId: string }} session
 */
export async function fetchPlanQuota(session) {
  const data = await fetchJson(
    `https://cursor.com/api/usage?user=${encodeURIComponent(session.userId)}`,
    {
      method: 'GET',
      headers: {
        ...BROWSER_HEADERS,
        Cookie: `WorkosCursorSessionToken=${session.cookieValue}`,
      },
    },
  );
  return parseQuotaResponse(data);
}

/**
 * 按量计费硬上限（美元）；未设置时返回 null。
 * @param {{ cookieValue: string }} session
 */
export async function fetchHardLimit(session) {
  const data = await fetchJson('https://cursor.com/api/dashboard/get-hard-limit', {
    method: 'POST',
    headers: {
      ...BROWSER_HEADERS,
      'Content-Type': 'application/json',
      Cookie: `WorkosCursorSessionToken=${session.cookieValue}`,
    },
    body: '{}',
  });
  const limit = num(data?.hardLimit);
  return limit != null && limit > 0 ? limit : null;
}

/**
 * 拉取账单窗口内的用量事件，用于汇总花费与请求数。
 * @param {{ cookieValue: string }} session
 * @param {number} startMs
 * @param {number} endMs
 */
export async function fetchDashboardUsage(session, startMs, endMs) {
  const events = [];
  const seenIds = new Set();
  let page = 1;

  for (; page <= MAX_PAGES; page++) {
    const data = await fetchJson('https://cursor.com/api/dashboard/get-filtered-usage-events', {
      method: 'POST',
      headers: {
        ...BROWSER_HEADERS,
        'Content-Type': 'application/json',
        Cookie: `WorkosCursorSessionToken=${session.cookieValue}`,
      },
      body: JSON.stringify({
        teamId: 0,
        startDate: String(startMs),
        endDate: String(endMs),
        page,
        pageSize: PAGE_SIZE,
      }),
    });

    const batch = data.usageEventsDisplay || data.usageEvents || data.events || [];
    let added = 0;
    for (const e of batch) {
      const key = eventIdFromRaw(e);
      if (seenIds.has(key)) continue;
      seenIds.add(key);
      const tu = e.tokenUsage || null;
      const inputTokens = tu ? num(tu.inputTokens) ?? num(tu.input_tokens) ?? 0 : 0;
      const outputTokens = tu ? num(tu.outputTokens) ?? num(tu.output_tokens) ?? 0 : 0;
      const cacheReadTokens = tu
        ? num(tu.cacheReadTokens) ??
          num(tu.cache_read_tokens) ??
          num(tu.cacheReadInputTokens) ??
          0
        : 0;
      const cacheWriteTokens = tu
        ? num(tu.cacheWriteTokens) ??
          num(tu.cache_write_tokens) ??
          num(tu.cacheCreationInputTokens) ??
          0
        : 0;
      const kind = e.kind || e.usageEventKind || '';
      const row = {
        id: key,
        timestamp: e.timestamp ?? e.timestampEpoch ?? 0,
        model: e.model || e.modelIntent || 'unknown',
        kind,
        kindLabel: usageKindLabel(kind),
        isTokenBasedCall: Boolean(e.isTokenBasedCall),
        chargedCents: pickChargedCents(e),
        tokenCents: tu ? num(tu.totalCents) : null,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
      };
      row.totalTokens = eventTotalTokens(row);
      row.costLabel = usageCostLabel(row);
      events.push(row);
      added++;
    }

    // 分页参数未文档化：若整页都是已见 id，停止以免重复累计。
    if (batch.length && added === 0) break;

    const total = num(data.totalUsageEventsCount);
    const hasNext =
      data.pagination?.hasNextPage ??
      (total != null ? page * PAGE_SIZE < total : batch.length === PAGE_SIZE);
    if (!batch.length || !hasNext) break;
    await sleep(USAGE_EVENTS_PAGE_GAP_MS);
  }

  return events;
}

/**
 * 把事件汇总成周期指标：花费、请求数、token、模型分布。
 * @param {Array<{ chargedCents: number | null, tokenCents: number | null, model: string, isTokenBasedCall: boolean, inputTokens?: number, outputTokens?: number, cacheReadTokens?: number, cacheWriteTokens?: number }>} events
 */
export function summarizeEvents(events) {
  let billedCents = 0;
  let tokenValueCents = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  /** @type {Record<string, number>} */
  const byModel = {};

  for (const e of events) {
    billedCents += eventBilledCents(e);
    if (e.tokenCents != null) tokenValueCents += e.tokenCents;
    inputTokens += e.inputTokens || 0;
    outputTokens += e.outputTokens || 0;
    cacheReadTokens += e.cacheReadTokens || 0;
    cacheWriteTokens += e.cacheWriteTokens || 0;
    const modelTokens =
      (e.inputTokens || 0) +
      (e.outputTokens || 0) +
      (e.cacheReadTokens || 0) +
      (e.cacheWriteTokens || 0) ||
      Number(e.totalTokens) ||
      0;
    if (modelTokens > 0) {
      const model = String(e.model || 'unknown');
      byModel[model] = (byModel[model] || 0) + modelTokens;
    }
  }

  const totalTokens = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
  // 当前周期模型全部保留，前端滚动展示；截断会导致 Claude/GPT 等被挤掉。
  const topModels = Object.entries(byModel)
    .sort((a, b) => b[1] - a[1])
    .map(([model, tokens]) => ({ model, tokens }));

  return {
    requestCount: events.length,
    billedDollars: Math.round((billedCents / 100) * 100) / 100,
    tokenValueDollars: Math.round((tokenValueCents / 100) * 100) / 100,
    totalTokens,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    topModels,
  };
}

/**
 * 拉取个人/团队仪表盘的结构化用量百分比与账单周期。
 * 字段见 individualUsage.plan.totalPercentUsed / autoPercentUsed / apiPercentUsed。
 * @param {{ cookieValue: string }} session
 */
export async function fetchUsageSummary(session) {
  const data = await fetchJson('https://cursor.com/api/usage-summary', {
    method: 'GET',
    headers: {
      ...BROWSER_HEADERS,
      Cookie: `WorkosCursorSessionToken=${session.cookieValue}`,
    },
  });
  return parseUsageSummary(data);
}

/**
 * Connect RPC GetCurrentPeriodUsage（Bearer JWT），用于周期内详细用量。
 * 与 usage-summary 互补；优先补全 totalPercentUsed。
 * @param {{ cookieValue: string }} session
 */
export async function fetchCurrentPeriodUsage(session) {
  const jwt = jwtFromCookie(session.cookieValue);
  if (!jwt) return null;
  try {
    const data = await fetchJson(
      'https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${jwt}`,
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'User-Agent': USER_AGENT,
        },
        body: '{}',
      },
    );
    return parsePeriodUsage(data);
  } catch {
    return null;
  }
}

/**
 * @param {any} data
 */
export function parseUsageSummary(data) {
  if (!data || typeof data !== 'object') return null;
  const individual = data.individualUsage || {};
  const team = data.teamUsage || {};
  const plan = individual.plan || {};
  const totalPercentUsed = num(plan.totalPercentUsed);
  const autoPercentUsed = num(plan.autoPercentUsed);
  const apiPercentUsed = num(plan.apiPercentUsed);
  const planUsedCents = num(plan.used);
  const planLimitCents = num(plan.limit);
  const planRemainingCents = num(plan.remaining);
  const onDemand =
    parseOnDemandBucket(individual.onDemand, 'individual') ||
    parseOnDemandBucket(team.onDemand, 'team');

  return {
    membershipType: data.membershipType ? String(data.membershipType).toLowerCase() : undefined,
    billingCycleStart: typeof data.billingCycleStart === 'string' ? data.billingCycleStart : undefined,
    billingCycleEnd: typeof data.billingCycleEnd === 'string' ? data.billingCycleEnd : undefined,
    limitType: data.limitType ? String(data.limitType) : undefined,
    isUnlimited: Boolean(data.isUnlimited),
    displayMessage: data.autoModelSelectedDisplayMessage || data.namedModelSelectedDisplayMessage,
    totalPercentUsed,
    autoPercentUsed,
    apiPercentUsed,
    planUsedCents,
    planLimitCents,
    planRemainingCents,
    planBreakdown: plan.breakdown
      ? {
          included: num(plan.breakdown.included) ?? 0,
          bonus: num(plan.breakdown.bonus) ?? 0,
          total: num(plan.breakdown.total) ?? 0,
        }
      : null,
    onDemand,
  };
}

/**
 * @param {any} data
 */
export function parsePeriodUsage(data) {
  if (!data || typeof data !== 'object') return null;
  const planUsage = data.planUsage || {};
  return {
    totalPercentUsed: num(planUsage.totalPercentUsed),
    autoPercentUsed: num(planUsage.autoPercentUsed),
    apiPercentUsed: num(planUsage.apiPercentUsed),
    planUsedCents: num(planUsage.totalSpend),
    planLimitCents: num(planUsage.limit),
    includedSpendCents: num(planUsage.includedSpend),
    bonusSpendCents: num(planUsage.bonusSpend),
    displayMessage: data.displayMessage || data.autoModelSelectedDisplayMessage,
    billingCycleStartMs: num(data.billingCycleStart),
    billingCycleEndMs: num(data.billingCycleEnd),
    enabled: data.enabled !== false,
    onDemand: resolveOnDemandFromSpendLimit(data.spendLimitUsage),
  };
}

/**
 * 合并 usage-summary 与 Connect RPC，得到看板主进度条用的百分比。
 * 周订阅（The X Subscription）优先 period：usage-summary 常仍给月窗与 0%。
 * @param {ReturnType<typeof parseUsageSummary>} summary
 * @param {ReturnType<typeof parsePeriodUsage>} period
 * @param {{ weekly?: boolean, includedUsageResetsAt?: string | null }} [opts]
 */
export function mergePlanMeters(summary, period, opts = {}) {
  const weekly = opts.weekly === true;
  const pick = (sVal, pVal) => (weekly ? (pVal ?? sVal) : (sVal ?? pVal));

  const totalPercentUsed = pick(summary?.totalPercentUsed, period?.totalPercentUsed) ?? null;
  const autoPercentUsed = pick(summary?.autoPercentUsed, period?.autoPercentUsed) ?? null;
  const apiPercentUsed = pick(summary?.apiPercentUsed, period?.apiPercentUsed) ?? null;
  const planUsedCents = summary?.planUsedCents ?? period?.planUsedCents ?? null;
  const planLimitCents = summary?.planLimitCents ?? period?.planLimitCents ?? null;

  let planSpendPercent = null;
  if (planLimitCents != null && planLimitCents > 0 && planUsedCents != null) {
    planSpendPercent = Math.min(100, Math.round((planUsedCents / planLimitCents) * 1000) / 10);
  }

  let billingCycleStart = summary?.billingCycleStart;
  let billingCycleEnd = summary?.billingCycleEnd;
  if (weekly) {
    const periodStart = msToIso(period?.billingCycleStartMs);
    const periodEnd = msToIso(period?.billingCycleEndMs);
    if (periodStart && periodEnd) {
      billingCycleStart = periodStart;
      billingCycleEnd = periodEnd;
    } else if (opts.includedUsageResetsAt) {
      const endMs = Date.parse(opts.includedUsageResetsAt);
      if (Number.isFinite(endMs)) {
        billingCycleEnd = opts.includedUsageResetsAt;
        billingCycleStart = new Date(endMs - 7 * 86400000).toISOString();
      }
    }
  }

  return {
    membershipType: summary?.membershipType,
    totalPercentUsed:
      totalPercentUsed != null ? Math.round(totalPercentUsed * 10) / 10 : null,
    autoPercentUsed: autoPercentUsed != null ? Math.round(autoPercentUsed * 10) / 10 : null,
    apiPercentUsed: apiPercentUsed != null ? Math.round(apiPercentUsed * 10) / 10 : null,
    planUsedDollars: planUsedCents != null ? Math.round((planUsedCents / 100) * 100) / 100 : null,
    planLimitDollars: planLimitCents != null ? Math.round((planLimitCents / 100) * 100) / 100 : null,
    planSpendPercent,
    displayMessage: summary?.displayMessage || period?.displayMessage || null,
    billingCycleStart,
    billingCycleEnd,
    onDemand: preferOnDemand(period?.onDemand, summary?.onDemand),
    planBreakdown: summary?.planBreakdown || null,
    includedUsagePeriod: weekly ? 'INCLUDED_USAGE_PERIOD_WEEKLY' : null,
  };
}

/**
 * 事件时间戳统一成毫秒。
 * @param {unknown} timestamp
 */
export function eventTimestampMs(timestamp) {
  const n = Number(timestamp);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n < 1e12 ? n * 1000 : n;
}

/**
 * 本地日历日 yyyy-MM-dd。
 * @param {number} ms
 */
export function localDayKey(ms) {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * @param {number} [nowMs]
 */
function localDayBounds(nowMs = Date.now()) {
  const start = new Date(nowMs);
  start.setHours(0, 0, 0, 0);
  const todayStart = start.getTime();
  const yesterdayStart = todayStart - 86400000;
  const last30Start = todayStart - 29 * 86400000;
  return { todayStart, yesterdayStart, last30Start, todayKey: localDayKey(todayStart), yesterdayKey: localDayKey(yesterdayStart) };
}

/**
 * 指定本地日按模型汇总 tokens（与日花费同一口径，含 cache write）。
 * @param {Array<{ timestamp?: unknown, model?: string, inputTokens?: number, outputTokens?: number, cacheReadTokens?: number, cacheWriteTokens?: number }>} events
 * @param {string} dayKey yyyy-MM-dd
 * @param {number} [limit] 保留前 N 名；≤0 表示不截断
 * @returns {Array<{ model: string, tokens: number }>}
 */
export function topModelsByTokens(events, dayKey, limit = 8) {
  /** @type {Record<string, number>} */
  const byModel = {};
  const filterDay = dayKey ? String(dayKey) : '';
  for (const e of events) {
    const ts = eventTimestampMs(e.timestamp);
    if (!ts) continue;
    if (filterDay && localDayKey(ts) !== filterDay) continue;
    const tokens =
      (e.inputTokens || 0) +
      (e.outputTokens || 0) +
      (e.cacheReadTokens || 0) +
      (e.cacheWriteTokens || 0) ||
      Number(e.totalTokens) ||
      0;
    if (tokens <= 0) continue;
    const model = String(e.model || 'unknown');
    byModel[model] = (byModel[model] || 0) + tokens;
  }
  const ranked = Object.entries(byModel).sort((a, b) => b[1] - a[1]);
  // 看板要把各账号加总，截断会漏掉单账号用量靠后的模型。
  const picked = limit > 0 ? ranked.slice(0, limit) : ranked;
  return picked.map(([model, tokens]) => ({ model, tokens }));
}

/**
 * 按本地日汇总花费与 token，供 Today / Yesterday / Last 30 Days。
 * $ 只计 USAGE_BASED（对齐 Cursor Usage 页 / OpenUsage）；token 计全部事件。
 * @param {Array<{ timestamp?: unknown, kind?: string, model?: string, chargedCents: number | null, tokenCents: number | null, inputTokens?: number, outputTokens?: number, cacheReadTokens?: number, cacheWriteTokens?: number }>} events
 * @param {number} [nowMs]
 */
export function aggregateSpendPeriods(events, nowMs = Date.now()) {
  const { todayKey, yesterdayKey, last30Start } = localDayBounds(nowMs);
  /** @type {Record<string, { dollars: number, tokens: number, requests: number }>} */
  const byDay = {};

  for (const e of events) {
    const ts = eventTimestampMs(e.timestamp);
    if (!ts || ts < last30Start) continue;
    const key = localDayKey(ts);
    const tokens =
      (e.inputTokens || 0) +
      (e.outputTokens || 0) +
      (e.cacheReadTokens || 0) +
      (e.cacheWriteTokens || 0);
    const dollars = eventBilledCents(e) / 100;

    if (!byDay[key]) byDay[key] = { dollars: 0, tokens: 0, requests: 0 };
    byDay[key].dollars += dollars;
    byDay[key].tokens += tokens;
    byDay[key].requests += 1;
  }

  const round = (n) => Math.round(n * 100) / 100;
  const pick = (key) => {
    const row = byDay[key];
    if (!row || (row.tokens <= 0 && row.dollars <= 0 && row.requests <= 0)) return null;
    return {
      dollars: round(row.dollars),
      tokens: row.tokens,
      requests: row.requests,
      estimated: true,
    };
  };

  let last30Dollars = 0;
  let last30Tokens = 0;
  let last30Requests = 0;
  for (const row of Object.values(byDay)) {
    last30Dollars += row.dollars;
    last30Tokens += row.tokens;
    last30Requests += row.requests;
  }

  // 近 30 个本地日完整序列（含 0），详情页柱状图用，避免断档。
  const daily = [];
  for (let i = 29; i >= 0; i--) {
    const ms = localDayBounds(nowMs).todayStart - i * 86400000;
    const key = localDayKey(ms);
    const row = byDay[key];
    daily.push({
      date: key,
      dollars: round(row?.dollars || 0),
      tokens: row?.tokens || 0,
      requests: row?.requests || 0,
    });
  }

  return {
    today: pick(todayKey),
    yesterday: pick(yesterdayKey),
    last30:
      last30Tokens > 0 || last30Dollars > 0
        ? {
            dollars: round(last30Dollars),
            tokens: last30Tokens,
            requests: last30Requests,
            estimated: true,
          }
        : null,
    daily,
    // 当日按模型 tokens。不截断，否则团队按模型加总会漏掉单账号第 9 名以后的模型。
    todayModels: topModelsByTokens(events, todayKey, 0),
  };
}

/**
 * Grok Bot 周额度（GetSandUsageStatus）。
 * @param {{ cookieValue: string }} session
 */
export async function fetchGrokBotUsage(session) {
  const jwt = jwtFromCookie(session.cookieValue);
  if (!jwt) return null;
  try {
    const data = await fetchJson(
      'https://api2.cursor.sh/aiserver.v1.DashboardService/GetSandUsageStatus',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${jwt}`,
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'User-Agent': USER_AGENT,
        },
        body: '{}',
      },
    );
    if (data?.usesPooledEnterpriseAllowance === true) return null;
    if (data?.hasNonZeroIncludedLimit === false || data?.includedLimitZero === true) return null;
    const usagePercent = num(data?.usagePercent);
    if (usagePercent == null || usagePercent < 0) return null;
    return {
      usagePercent: Math.round(usagePercent * 10) / 10,
      resetsAt: typeof data.nextResetTimestampUtc === 'string' ? data.nextResetTimestampUtc : null,
      periodStart: typeof data.currentPeriodStart === 'string' ? data.currentPeriodStart : null,
      // The X Subscription 与 Cursor 周池合一，勿再单独画 Grok Bot 行
      isUnified: data?.isUnified === true,
      cursorPlanName: data?.cursorPlanName ? String(data.cursorPlanName) : null,
    };
  } catch {
    return null;
  }
}

/**
 * 计划展示名（如 Pro+）。
 * @param {{ cookieValue: string }} session
 */
export async function fetchPlanInfo(session) {
  const jwt = jwtFromCookie(session.cookieValue);
  if (!jwt) return null;
  try {
    const data = await fetchJson(
      'https://api2.cursor.sh/aiserver.v1.DashboardService/GetPlanInfo',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${jwt}`,
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'User-Agent': USER_AGENT,
        },
        body: '{}',
      },
    );
    const info = data?.planInfo || {};
    return {
      planName: info.planName ? String(info.planName) : null,
      includedAmountCents: num(info.includedAmountCents),
      price: info.price ? String(info.price) : null,
      includedUsagePeriod: info.includedUsagePeriod ? String(info.includedUsagePeriod) : null,
      includedUsageResetsAt: msToIso(info.includedUsageResetsAt),
      // 付费账期结束；周订的 includedUsageResetsAt 是额度周窗，不是这个
      billingCycleEnd: msToIso(info.billingCycleEnd),
      // Cursor+X+Grok 合并账号：Credits / Additional usage 走另一套接口
      isMerged: data?.isMerged === true,
    };
  } catch {
    return null;
  }
}

/**
 * 统一账号预付 Credits（GetComplatCreditBalance）。
 * @param {{ cookieValue: string }} session
 */
export async function fetchComplatCreditBalance(session) {
  const jwt = jwtFromCookie(session.cookieValue);
  if (!jwt) return null;
  try {
    const data = await fetchJson(
      'https://api2.cursor.sh/aiserver.v1.DashboardService/GetComplatCreditBalance',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${jwt}`,
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'User-Agent': USER_AGENT,
        },
        body: '{}',
      },
    );
    return complatCreditsFromBalance(data);
  } catch {
    return null;
  }
}

/**
 * 账号在 Grok Build 云端的 User Rules。后端把用户规则存在 Knowledge Base 里，接口名看不出是规则；
 * 与其他接口不同，这里失败直接抛错，让下载按钮能提示真实原因。
 * @param {string} cookieValue
 * @returns {Promise<Array<{ id: string, title: string, content: string, createdAt: string | null }>>}
 */
export async function fetchUserRules(cookieValue) {
  const jwt = jwtFromCookie(cookieValue);
  if (!jwt) throw new Error('会话 Token 格式无效');
  const data = await fetchJson('https://api2.cursor.sh/aiserver.v1.AiService/KnowledgeBaseList', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${jwt}`,
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'User-Agent': USER_AGENT,
    },
    body: '{}',
  });
  return (data?.allResults || []).map((r) => ({
    id: String(r.id ?? ''),
    title: String(r.title ?? ''),
    content: String(r.knowledge ?? ''),
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : null,
  }));
}

/**
 * 组装面板 metric lines，供前端逐行渲染。
 * @param {{
 *   planMeters: ReturnType<typeof mergePlanMeters>,
 *   meters: Record<string, number | null | undefined>,
 *   quota?: { used: number, limit: number | null } | null,
 *   grokBot?: { usagePercent: number, resetsAt?: string | null, isUnified?: boolean } | null,
 *   credits?: { remainingDollars: number } | null,
 *   isMerged?: boolean,
 *   requestBasedFallback?: boolean,
 *   spend?: (ReturnType<typeof aggregateSpendPeriods> & {
 *     last30Label?: string,
 *     cycle?: { dollars?: number, tokens?: number, requests?: number } | null,
 *     cycleLabel?: string,
 *   }) | null,
 *   window?: { resetIso?: string },
 * }} input
 */
export function buildOpenUsagePanelLines(input) {
  /** @type {Array<Record<string, unknown>>} */
  const lines = [];
  const pm = input.planMeters || {};
  const resetsAt = input.window?.resetIso || pm.billingCycleEnd || null;
  const weekly = pm.includedUsagePeriod === 'INCLUDED_USAGE_PERIOD_WEEKLY';
  const isMerged = input.isMerged === true;
  // 周池或统一账号：单一 included 池，不拆 Models / Grok Bot
  const singleIncludedPool = weekly || isMerged;

  const pushPercent = (label, used) => {
    if (used == null || !Number.isFinite(used)) return;
    lines.push({
      type: 'progress',
      label,
      used,
      limit: 100,
      format: 'percent',
      resetsAt,
    });
  };

  if (singleIncludedPool) {
    // The X：Weekly usage；统一 Ultra：Total usage（对齐 OpenUsage）
    pushPercent(weekly && !isMerged ? 'Weekly usage' : 'Total usage', pm.totalPercentUsed);
  } else if (
    input.requestBasedFallback &&
    input.quota?.limit != null &&
    input.quota.limit > 0
  ) {
    // Enterprise/Team planUsage 不可用：用 /api/usage 请求数充当 Total + Requests
    for (const label of ['Total usage', 'Requests']) {
      lines.push({
        type: 'progress',
        label,
        used: input.quota.used,
        limit: input.quota.limit,
        format: 'count',
        suffix: 'requests',
        resetsAt,
      });
    }
    pushPercent('Grok Build Models', pm.autoPercentUsed);
    pushPercent('Other Models', pm.apiPercentUsed);
  } else {
    // 展示顺序：Total → Grok Build Models → Other Models → Grok → On-demand → Credits → spend
    if (pm.totalPercentUsed != null) {
      pushPercent('Total usage', pm.totalPercentUsed);
    } else if (input.quota?.limit != null && input.quota.limit > 0) {
      lines.push({
        type: 'progress',
        label: 'Total usage',
        used: input.quota.used,
        limit: input.quota.limit,
        format: 'count',
        suffix: 'requests',
        resetsAt,
      });
    }

    pushPercent('Grok Build Models', pm.autoPercentUsed);
    pushPercent('Other Models', pm.apiPercentUsed);

    // 统一周池账号的 Grok Bot 与主用量同池，不再单独一行
    if (input.grokBot?.usagePercent != null && !input.grokBot.isUnified) {
      lines.push({
        type: 'progress',
        label: 'Grok Bot usage',
        used: input.grokBot.usagePercent,
        limit: 100,
        format: 'percent',
        resetsAt: input.grokBot.resetsAt || null,
      });
    }
  }

  const od = pm.onDemand;
  const odLabel = od?.source === 'team' ? 'Team Spend' : 'On-demand';
  if (od && (od.enabled || (od.usedCents ?? 0) > 0) && od.limitCents != null && od.limitCents > 0) {
    const used = (od.usedCents ?? 0) / 100;
    const limit = od.limitCents / 100;
    lines.push({
      type: 'progress',
      label: odLabel,
      used: Math.round(used * 100) / 100,
      limit: Math.round(limit * 100) / 100,
      format: 'dollars',
      resetsAt: od.resetsAt || resetsAt,
    });
  } else if (od && od.enabled && od.limitCents == null) {
    // 无月度上限的 Additional usage：即使 $0 也展示（对齐 OpenUsage）
    const dollars = Math.round(((od.usedCents || 0) / 100) * 100) / 100;
    lines.push({
      type: 'values',
      label: odLabel,
      dollars,
      tokens: null,
      text: `$${dollars.toFixed(2)}`,
    });
  } else if (od && (od.enabled || (od.usedCents ?? 0) > 0) && (od.usedCents ?? 0) > 0) {
    lines.push({
      type: 'values',
      label: odLabel,
      dollars: Math.round(((od.usedCents || 0) / 100) * 100) / 100,
      tokens: null,
      text: `$${((od.usedCents || 0) / 100).toFixed(2)}`,
    });
  }

  const credits = input.credits;
  if (credits && Number.isFinite(credits.remainingDollars)) {
    lines.push({
      type: 'values',
      label: 'Credits',
      dollars: credits.remainingDollars,
      text: `$${Number(credits.remainingDollars).toFixed(2)} left`,
    });
  }

  const fmtCell = (row) => {
    if (!row) return { text: 'No data', dollars: null, tokens: null, requests: null };
    const tokens = row.tokens ?? 0;
    const requests = row.requests ?? 0;
    // 与前端 formatTokens 一致：万 / 亿
    let tokenLabel;
    if (tokens >= 1e8) {
      const v = tokens / 1e8;
      tokenLabel = `${v >= 100 ? v.toFixed(0) : v.toFixed(2).replace(/\.?0+$/, '')}亿`;
    } else if (tokens >= 1e4) {
      const v = tokens / 1e4;
      tokenLabel = `${v >= 100 ? v.toFixed(0) : v.toFixed(1).replace(/\.0$/, '')}万`;
    } else {
      tokenLabel = String(Math.round(tokens));
    }
    const parts = [`$${Number(row.dollars || 0).toFixed(2)}`, tokenLabel];
    return {
      text: parts.join(' · '),
      dollars: row.dollars,
      tokens: row.tokens,
      requests,
    };
  };

  lines.push({
    type: 'spend-row',
    label: 'Spend',
    today: fmtCell(input.spend?.today),
    yesterday: fmtCell(input.spend?.yesterday),
    last30: fmtCell(input.spend?.last30),
    // Last 30 Days 固定近 30 自然日；当前周期单独一格（周订=有效周窗，非日历周）
    last30Label: input.spend?.last30Label || 'Last 30 Days',
    cycle: fmtCell(input.spend?.cycle),
    cycleLabel: input.spend?.cycleLabel || currentCycleSpendLabel(weekly),
    estimated: true,
  });

  return lines;
}

/**
 * Connect RPC 聚合用量（按模型 token / 花费），事件列表为空时补周期 token。
 * @param {{ cookieValue: string }} session
 * @param {number} startMs
 * @param {number} endMs
 */
export async function fetchAggregatedUsageEvents(session, startMs, endMs) {
  const jwt = jwtFromCookie(session.cookieValue);
  if (!jwt) return null;
  try {
    const data = await fetchJson(
      'https://api2.cursor.sh/aiserver.v1.DashboardService/GetAggregatedUsageEvents',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${jwt}`,
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'User-Agent': USER_AGENT,
        },
        body: JSON.stringify({
          startDate: String(startMs),
          endDate: String(endMs),
        }),
      },
    );
    const aggregations = Array.isArray(data?.aggregations) ? data.aggregations : [];
    if (!aggregations.length && num(data?.totalInputTokens) == null) return null;
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    /** @type {Array<{ model: string, tokens: number, costCents: number }>} */
    const topModels = [];
    for (const row of aggregations) {
      const input = num(row.inputTokens) ?? 0;
      const output = num(row.outputTokens) ?? 0;
      const cacheRead = num(row.cacheReadTokens) ?? 0;
      const costCents = num(row.totalCents) ?? 0;
      inputTokens += input;
      outputTokens += output;
      cacheReadTokens += cacheRead;
      topModels.push({
        model: String(row.modelIntent || row.model || 'unknown'),
        tokens: input + output + cacheRead,
        costCents,
      });
    }
    if (!aggregations.length) {
      inputTokens = num(data.totalInputTokens) ?? 0;
      outputTokens = num(data.totalOutputTokens) ?? 0;
      cacheReadTokens = num(data.totalCacheReadTokens) ?? 0;
    }
    const totalTokens = inputTokens + outputTokens + cacheReadTokens;
    const billedCents = num(data.totalCostCents) ?? topModels.reduce((s, m) => s + m.costCents, 0);
    topModels.sort((a, b) => b.tokens - a.tokens);
    return {
      requestCount: aggregations.length,
      billedDollars: Math.round((billedCents / 100) * 100) / 100,
      tokenValueDollars: Math.round((billedCents / 100) * 100) / 100,
      totalTokens,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens: 0,
      topModels: topModels.map(({ model, tokens }) => ({ model, tokens })),
    };
  } catch {
    return null;
  }
}

/**
 * The X Subscription：周池状态（grok.com Usage 同源，走 cursor.com v2）。
 * @param {{ cookieValue: string }} session
 */
export async function fetchV2UsageStatus(session) {
  const data = await fetchJson(
    'https://cursor.com/api/dashboard/v2/usage-status?scope=user',
    {
      method: 'GET',
      headers: {
        ...BROWSER_HEADERS,
        Cookie: `WorkosCursorSessionToken=${session.cookieValue}`,
      },
    },
  );
  const weekly = data?.weeklyIncludedUsage || null;
  const usedCents = weekly ? (num(weekly.usedCents) ?? 0) : null;
  const budgetCents = weekly ? (num(weekly.budgetCents) ?? 0) : null;
  const percent =
    budgetCents != null && budgetCents > 0 && usedCents != null
      ? Math.round((usedCents / budgetCents) * 1000) / 10
      : null;
  return {
    usedCents,
    budgetCents,
    percent,
    periodStart:
      weekly && typeof weekly.periodStart === 'string' ? weekly.periodStart : null,
    resetsAt: weekly && typeof weekly.resetsAt === 'string' ? weekly.resetsAt : null,
    additionalUsageOff: Boolean(data?.monthlyUsage?.additionalUsageOff),
    additionalUsage: parseAdditionalUsage(data),
  };
}

/**
 * v2 billing item → 看板事件行（含 token 明细）。
 * @param {any} item
 */
export function billingItemToEvent(item) {
  if (!item || typeof item !== 'object') return null;
  const usage = item.usage || {};
  const inputTokens = num(usage['prompt-text-tokens']) ?? 0;
  const outputTokens = num(usage['completion-text-tokens']) ?? 0;
  const cacheReadTokens = num(usage['cached-prompt-text-tokens']) ?? 0;
  const cacheWriteTokens = num(usage['cache-write-text-tokens']) ?? 0;
  const totalFromFields = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
  const totalTokens = num(item.totalTokens) ?? totalFromFields;
  const usageType = String(item.usageType || '').toLowerCase();
  const kind =
    usageType === 'included'
      ? 'USAGE_EVENT_KIND_INCLUDED'
      : usageType === 'credit' || usageType === 'on_demand' || usageType === 'ondemand'
        ? 'USAGE_EVENT_KIND_USAGE_BASED'
        : `USAGE_EVENT_KIND_${String(item.usageType || 'CUSTOM').toUpperCase()}`;
  const contracted = num(item?.pricing?.contracted) ?? 0;
  const chargedCents = contracted > 0 ? Math.round(contracted * 10000) / 100 : 0;
  const model = String(item?.displayExtras?.model || item?.model || 'unknown');
  const ts = Date.parse(item.eventTime || '');
  const row = {
    id: String(item.billingItemId || `${item.eventTime}-${model}`),
    timestamp: Number.isFinite(ts) ? ts : 0,
    model,
    kind,
    kindLabel: usageKindLabel(kind),
    isTokenBasedCall: item.hasTokenMeters !== false,
    chargedCents: chargedCents > 0 ? chargedCents : 0,
    tokenCents: null,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    product: item.product ? String(item.product) : null,
  };
  row.totalTokens = totalTokens || eventTotalTokens(row);
  row.costLabel = usageCostLabel(row);
  return row;
}

/**
 * The X 账单明细（grok.com Usage events 同源）。
 * @param {{ cookieValue: string }} session
 * @param {string} startIso
 * @param {string} endIso
 * @param {{ pageSize?: number, maxPages?: number }} [opts]
 */
export async function fetchV2BillingItems(session, startIso, endIso, opts = {}) {
  // 官方上限 500；加大页长减少翻页次数，降低 429。
  const pageSize = Math.min(500, Math.max(1, Number(opts.pageSize) || 500));
  const maxPages = Math.min(MAX_PAGES, Math.max(1, Number(opts.maxPages) || MAX_PAGES));
  /** @type {ReturnType<typeof billingItemToEvent>[]} */
  const events = [];
  let cursor = '';
  for (let page = 0; page < maxPages; page++) {
    const qs = new URLSearchParams({
      scope: 'user',
      startTime: startIso,
      endTime: endIso,
      pageSize: String(pageSize),
    });
    if (cursor) qs.set('cursor', cursor);
    const data = await fetchJson(
      `https://cursor.com/api/dashboard/v2/query-billing-items?${qs}`,
      {
        method: 'GET',
        headers: {
          ...BROWSER_HEADERS,
          Cookie: `WorkosCursorSessionToken=${session.cookieValue}`,
        },
      },
    );
    // 个人号常见：200 + missing_team_id，没有可翻页的明细。
    if (String(data?.availability || '') === 'missing_team_id') return events;
    const batch = Array.isArray(data?.data) ? data.data : [];
    for (const item of batch) {
      const row = billingItemToEvent(item);
      if (row) events.push(row);
    }
    if (!data?.pagination?.hasMore || !data?.pagination?.nextCursor) break;
    cursor = String(data.pagination.nextCursor);
    if (!batch.length) break;
    await sleep(USAGE_EVENTS_PAGE_GAP_MS);
  }
  return events;
}

/**
 * 按日 / 按模型 token（Tokens per day 图同源）。
 * @param {{ cookieValue: string }} session
 * @param {string} startIso
 * @param {string} endIso
 * @param {string[]} [groupBy]
 */
export async function fetchV2DailyUsage(session, startIso, endIso, groupBy = ['model']) {
  const data = await fetchJson('https://cursor.com/api/dashboard/v2/query-daily-usage', {
    method: 'POST',
    headers: {
      ...BROWSER_HEADERS,
      'Content-Type': 'application/json',
      Cookie: `WorkosCursorSessionToken=${session.cookieValue}`,
    },
    body: JSON.stringify({
      scope: 'user',
      startTime: startIso,
      endTime: endIso,
      groupBy,
    }),
  });
  const series = Array.isArray(data?.series) ? data.series : [];
  /** @type {Array<{ model: string, tokens: number }>} */
  const topModels = series
    .map((s) => ({
      model: String(s?.dimensions?.model || 'unknown'),
      tokens: num(s?.totalTokens) ?? 0,
    }))
    .filter((m) => m.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens);
  /** @type {Map<string, { date: string, tokens: number, dollars: number, requests: number }>} */
  const dailyMap = new Map();
  /** @type {Map<string, Map<string, number>>} */
  const modelsByDayMap = new Map();
  for (const s of series) {
    const model = String(s?.dimensions?.model || 'unknown');
    for (const p of s?.points || []) {
      const day = String(p.dayStartTime || '').slice(0, 10);
      if (!day) continue;
      const tokens = num(p.tokens) ?? 0;
      const prev = dailyMap.get(day) || { date: day, tokens: 0, dollars: 0, requests: 0 };
      prev.tokens += tokens;
      dailyMap.set(day, prev);
      if (tokens > 0) {
        const dayModels = modelsByDayMap.get(day) || new Map();
        dayModels.set(model, (dayModels.get(model) || 0) + tokens);
        modelsByDayMap.set(day, dayModels);
      }
    }
  }
  /** @type {Record<string, Array<{ model: string, tokens: number }>>} */
  const modelsByDay = {};
  for (const [day, byModel] of modelsByDayMap) {
    modelsByDay[day] = [...byModel.entries()]
      .map(([model, tokens]) => ({ model, tokens }))
      .sort((a, b) => b.tokens - a.tokens);
  }
  return {
    totalTokens: num(data?.totalTokens) ?? topModels.reduce((s, m) => s + m.tokens, 0),
    totalIncludedTokens: num(data?.totalIncludedTokens) ?? null,
    topModels,
    daily: [...dailyMap.values()].sort((a, b) => a.date.localeCompare(b.date)),
    modelsByDay,
  };
}

/**
 * 从 v2 日用量里取某一本地日的模型 tokens 排行。
 * @param {{ modelsByDay?: Record<string, Array<{ model: string, tokens: number }>> } | null | undefined} dailyUsage
 * @param {string} dayKey
 * @param {number} [limit]
 */
export function topModelsForLocalDay(dailyUsage, dayKey, limit = 8) {
  const rows = dailyUsage?.modelsByDay?.[String(dayKey || '')] || [];
  if (!rows.length) return [];
  return limit > 0 ? rows.slice(0, limit) : rows;
}

/**
 * 把 v2 日用量按账单有效窗（订阅起点→min(现在, 重置日)）聚合成模型排行。
 * 避免用近 30 天全窗 topModels 冒充当前周期（周订尤其容易串）。
 * @param {{ modelsByDay?: Record<string, Array<{ model: string, tokens: number }>> } | null | undefined} dailyUsage
 * @param {number} startMs
 * @param {number} endMs
 * @param {number} [limit]
 * @returns {{ topModels: Array<{ model: string, tokens: number }>, totalTokens: number }}
 */
export function topModelsFromDailyUsageInRange(dailyUsage, startMs, endMs, limit = 8) {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    return { topModels: [], totalTokens: 0 };
  }
  const startKey = localDayKey(startMs);
  const endKey = localDayKey(endMs);
  /** @type {Record<string, number>} */
  const byModel = {};
  let totalTokens = 0;
  for (const [day, rows] of Object.entries(dailyUsage?.modelsByDay || {})) {
    if (day < startKey || day > endKey) continue;
    for (const r of rows || []) {
      const tokens = Number(r.tokens) || 0;
      if (tokens <= 0) continue;
      const model = String(r.model || 'unknown');
      byModel[model] = (byModel[model] || 0) + tokens;
      totalTokens += tokens;
    }
  }
  const ranked = Object.entries(byModel).sort((a, b) => b[1] - a[1]);
  const picked = limit > 0 ? ranked.slice(0, limit) : ranked;
  return {
    topModels: picked.map(([model, tokens]) => ({ model, tokens })),
    totalTokens,
  };
}

/**
 * 当前周期 spend 格标签：周订（xAI / The X）用「本周」，否则「当前周期」。
 * @param {boolean} weekly
 */
export function currentCycleSpendLabel(weekly) {
  return weekly ? '本周' : '当前周期';
}

/** @param {unknown} id */
export function isSyntheticEventId(id) {
  return isSyntheticEventIdFromUsage(id);
}

/**
 * 同笔调用指纹（多面板 / legacy+v2 去重用）。
 * @param {any} e
 */
export function eventFingerprint(e) {
  const ts = eventTimestampMs(e?.timestamp);
  const model = String(e?.model || 'unknown');
  const tokens =
    (e?.inputTokens || 0) +
      (e?.outputTokens || 0) +
      (e?.cacheReadTokens || 0) +
      (e?.cacheWriteTokens || 0) ||
    Number(e?.totalTokens) ||
    0;
  return `${ts}|${model}|${Math.round(tokens)}`;
}

/**
 * 多源事件按 id 合并，再按指纹去重（优先保留真实 UUID、token 更全的行）。
 * @param {...Array<any | null | undefined>} lists
 */
export function mergeUsageEventsById(...lists) {
  /** @type {Map<string, any>} */
  const byId = new Map();
  const score = (e) =>
    (e?.inputTokens || 0) +
    (e?.outputTokens || 0) +
    (e?.cacheReadTokens || 0) +
    (e?.cacheWriteTokens || 0) +
    (e?.totalTokens || 0);
  const prefer = (a, b) => {
    const aSyn = isSyntheticEventId(a?.id);
    const bSyn = isSyntheticEventId(b?.id);
    if (aSyn !== bSyn) return aSyn ? b : a;
    return score(a) >= score(b) ? a : b;
  };
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const e of list) {
      if (!e) continue;
      const id = String(e.id || '');
      if (!id) continue;
      const prev = byId.get(id);
      byId.set(id, prev ? prefer(prev, e) : e);
    }
  }
  const rows = [...byId.values()];
  const realFingerprints = new Set(
    rows.filter((e) => !isSyntheticEventId(e?.id)).map((e) => eventFingerprint(e)),
  );
  // 仅清理与真实 UUID 对应的旧版伪 ID。两个真实 UUID 即使时间、模型、token 相同也不能合并。
  return rows
    .filter(
      (e) =>
        !isSyntheticEventId(e?.id) || !realFingerprints.has(eventFingerprint(e)),
    )
    .sort(
    (a, b) => eventTimestampMs(b.timestamp) - eventTimestampMs(a.timestamp),
  );
}

/**
 * legacy 明细 + v2 billing-items 合并拉取，避免周池/部分账号漏事件。
 * @param {{ cookieValue: string }} session
 * @param {number} startMs
 * @param {number} endMs
 */
export async function fetchUsageEventsMerged(session, startMs, endMs) {
  const startIso = new Date(startMs).toISOString();
  const endIso = new Date(Math.max(endMs, startMs)).toISOString();
  // 串行拉两路，避免和刷新其它接口叠成突发请求。
  /** @type {any[]} */
  let legacy = [];
  /** @type {any[]} */
  let billing = [];
  /** @type {Error | null} */
  let legacyErr = null;
  /** @type {Error | null} */
  let billingErr = null;
  try {
    legacy = await fetchDashboardUsage(session, startMs, endMs);
  } catch (e) {
    legacyErr = e instanceof Error ? e : new Error(String(e));
  }
  try {
    billing = await fetchV2BillingItems(session, startIso, endIso, { maxPages: MAX_PAGES });
  } catch (e) {
    billingErr = e instanceof Error ? e : new Error(String(e));
  }
  // 任一路失败都不落半套，否则 watermark 前移后漏掉的事件补不回来。
  if (legacyErr || billingErr) throw legacyErr || billingErr;
  return mergeUsageEventsById(legacy, billing);
}

/**
 * 事件列表 → spend 单元格（本周 / 周期汇总）。
 * @param {Array<{ kind?: string, chargedCents?: number | null, tokenCents?: number | null, inputTokens?: number, outputTokens?: number, cacheReadTokens?: number, cacheWriteTokens?: number }>} events
 */
export function spendCellFromEvents(events) {
  if (!Array.isArray(events) || !events.length) return null;
  let dollars = 0;
  let tokens = 0;
  for (const e of events) {
    const t =
      (e.inputTokens || 0) +
      (e.outputTokens || 0) +
      (e.cacheReadTokens || 0) +
      (e.cacheWriteTokens || 0);
    tokens += t;
    dollars += eventBilledCents(e) / 100;
  }
  return {
    dollars: Math.round(dollars * 100) / 100,
    tokens,
    requests: events.length,
    estimated: true,
  };
}

/**
 * 按本地近 N 天拉取官方同款用量事件；支持 page/pageSize，详情表首屏可快速出数。
 * @param {string} cookieValue
 * @param {{ days?: number, page?: number, pageSize?: number }} [opts]
 */
export async function fetchMemberUsageEvents(cookieValue, opts = {}) {
  const session = sessionFromCookie(cookieValue);
  if (!session) throw new Error('会话 Token 格式无效');
  const days = Math.min(90, Math.max(1, Number(opts.days) || 30));
  const page = Math.max(1, Number(opts.page) || 1);
  const pageSize = Math.min(100, Math.max(10, Number(opts.pageSize) || 50));
  const end = Date.now();
  const start = end - days * 86400000;

  const data = await fetchJson('https://cursor.com/api/dashboard/get-filtered-usage-events', {
    method: 'POST',
    headers: {
      ...BROWSER_HEADERS,
      'Content-Type': 'application/json',
      Cookie: `WorkosCursorSessionToken=${session.cookieValue}`,
    },
    body: JSON.stringify({
      teamId: 0,
      startDate: String(start),
      endDate: String(end),
      page,
      pageSize,
    }),
  });

  const batch = data.usageEventsDisplay || data.usageEvents || data.events || [];
  const events = batch.map((e) => {
    const tu = e.tokenUsage || null;
    const inputTokens = tu ? num(tu.inputTokens) ?? num(tu.input_tokens) ?? 0 : 0;
    const outputTokens = tu ? num(tu.outputTokens) ?? num(tu.output_tokens) ?? 0 : 0;
    const cacheReadTokens = tu
      ? num(tu.cacheReadTokens) ??
        num(tu.cache_read_tokens) ??
        num(tu.cacheReadInputTokens) ??
        0
      : 0;
    const cacheWriteTokens = tu
      ? num(tu.cacheWriteTokens) ??
        num(tu.cache_write_tokens) ??
        num(tu.cacheCreationInputTokens) ??
        0
      : 0;
    const kind = e.kind || e.usageEventKind || '';
    const row = {
      id: eventIdFromRaw(e),
      timestamp: e.timestamp ?? e.timestampEpoch ?? 0,
      model: e.model || e.modelIntent || 'unknown',
      kind,
      kindLabel: usageKindLabel(kind),
      isTokenBasedCall: Boolean(e.isTokenBasedCall),
      chargedCents: pickChargedCents(e),
      tokenCents: tu ? num(tu.totalCents) : null,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
    };
    row.totalTokens = eventTotalTokens(row);
    row.costLabel = usageCostLabel(row);
    return row;
  });

  const total = num(data.totalUsageEventsCount);
  const hasNext =
    data.pagination?.hasNextPage ??
    (total != null ? page * pageSize < total : batch.length === pageSize);

  return {
    days,
    start,
    end,
    page,
    pageSize,
    total: total ?? events.length,
    hasNext: Boolean(hasNext && batch.length > 0),
    events,
  };
}

/**
 * 整次快照外层再重试：单接口已重试仍可能整组 Promise.all 一起失败。
 * @param {string} cookieValue
 */
export async function fetchMemberSnapshotWithRetry(cookieValue, opts = {}) {
  const maxRetries = 2;
  const authRetryDelayMs = opts.authRetryDelayMs ?? 3000;
  let authRetried = false;
  let lastError;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchMemberSnapshot(cookieValue, opts);
    } catch (e) {
      lastError = e;
      // Cursor 偶发对有效会话回 401，隔几秒再试一次，免得一次抖动就强制续票并标红
      if (!authRetried && isCursorAuthFailure(e)) {
        authRetried = true;
        await writeAppLog('Cursor接口', {
          步骤: '快照鉴权重试',
          等待毫秒: authRetryDelayMs,
          错误: e?.message || String(e),
        });
        await sleep(authRetryDelayMs);
        continue;
      }
      if (attempt >= maxRetries || !isTransientCursorError(e) || isCursorRateLimited(e)) throw e;
      const delayMs = retryDelayMs(e, attempt);
      await writeAppLog('Cursor接口', {
        步骤: '快照重试',
        次数: attempt + 1,
        等待毫秒: delayMs,
        错误: e?.message || String(e),
      });
      await sleep(delayMs);
    }
  }
  throw lastError;
}

/**
 * 对单个成员做完整刷新：面板指标 + 周期事件。
 * @param {string} cookieValue
 * @param {{ eventsStartMs?: number }} [opts] 有本地 watermark 时从增量起点拉事件，避免每轮重扫 30/90 天。
 */
export async function fetchMemberSnapshot(cookieValue, opts = {}) {
  const session = sessionFromCookie(cookieValue);
  if (!session) throw new Error('会话 Token 格式无效');

  const warnings = [];
  const optional = async (label, promise, fallback) => {
    try {
      return await promise;
    } catch (error) {
      warnings.push(`${label}: ${error?.message || String(error)}`);
      await writeAppLog('Cursor接口', {
        步骤: '可选接口失败',
        接口: label,
        错误: error?.message || String(error),
      });
      return fallback;
    }
  };

  // 先拿 planInfo：isMerged 决定 Credits / Additional usage 走哪套接口
  const planInfo = await optional('计划信息', fetchPlanInfo(session), null);
  const isMerged = planInfo?.isMerged === true;

  const planFallback = {
    membershipType: 'unknown',
    daysRemainingOnTrial: null,
    teamId: null,
    isTeamMember: false,
    customerBalance: null,
    stripePrepaidCents: 0,
  };
  // 每批 2 个、批间留间隔：官网也不会一次齐开八个接口。
  const [me, plan, quota, hardLimit, usageSummary, periodUsage, grokBot, creditGrants, complatCredits] =
    await settleInBatches(
      [
        () => fetchMe(session),
        () => optional('套餐', fetchStripeProfile(session), planFallback),
        () => optional('请求额度', fetchPlanQuota(session), null),
        () => optional('按量上限', fetchHardLimit(session), null),
        () => optional('用量摘要', fetchUsageSummary(session), null),
        () => fetchCurrentPeriodUsage(session),
        () => (isMerged ? Promise.resolve(null) : fetchGrokBotUsage(session)),
        () =>
          isMerged
            ? Promise.resolve(null)
            : optional('积分余额', fetchCreditGrantsBalance(session), null),
        () =>
          isMerged
            ? optional('统一积分', fetchComplatCreditBalance(session), null)
            : Promise.resolve(null),
      ],
      { batchSize: SNAPSHOT_API_BATCH_SIZE, gapMs: SNAPSHOT_API_BATCH_GAP_MS },
    );

  const credits = isMerged
    ? complatCredits
    : combineCredits(creditGrants, plan?.stripePrepaidCents || 0);

  const weekly = isWeeklyIncludedUsage(planInfo?.includedUsagePeriod);
  let planMeters = mergePlanMeters(usageSummary, periodUsage, {
    weekly,
    includedUsageResetsAt: planInfo?.includedUsageResetsAt,
  });

  // 周池或统一账号：v2 usage-status 补百分比 / Additional usage
  const v2Status =
    weekly || isMerged
      ? await optional('用量状态', fetchV2UsageStatus(session), null)
      : null;
  if (weekly && v2Status?.percent != null) {
    planMeters = {
      ...planMeters,
      totalPercentUsed: v2Status.percent,
      autoPercentUsed: v2Status.percent,
      billingCycleStart: v2Status.periodStart || planMeters.billingCycleStart,
      billingCycleEnd: v2Status.resetsAt || planMeters.billingCycleEnd,
      weeklyUsedCents: v2Status.usedCents,
      weeklyBudgetCents: v2Status.budgetCents,
    };
  }
  if (isMerged) {
    // 统一账号 Extra Usage = dashboard Additional usage，不用 spendLimitUsage
    planMeters = {
      ...planMeters,
      onDemand: v2Status?.additionalUsage || null,
      autoPercentUsed: null,
      apiPercentUsed: null,
    };
  }

  /** @type {{ start: number, end: number, inferred?: boolean } | null} */
  let window = null;
  if (planMeters.billingCycleStart && planMeters.billingCycleEnd) {
    const start = new Date(planMeters.billingCycleStart).getTime();
    const end = new Date(planMeters.billingCycleEnd).getTime();
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
      window = { start, end, inferred: false };
    }
  }
  if (!window) {
    window = billingCycleWindow(
      quota ||
        (planMeters.billingCycleStart
          ? { startOfCycleIso: planMeters.billingCycleStart }
          : null),
    );
  }
  // 仍无窗：用近 30 日拉事件，但不写成「账单周期」（避免假月订进 history）
  const { last30Start } = localDayBounds();
  if (!window) {
    window = { start: last30Start, end: Date.now() + 1, inferred: true };
  }
  const defaultStart = Math.min(window.start, last30Start);
  const hintedStart = Number(opts.eventsStartMs);
  // 有 watermark 时只拉增量；周期/近 30 日数字由落库后本地汇总回填。
  const fetchStart =
    Number.isFinite(hintedStart) && hintedStart > 0
      ? Math.max(defaultStart, hintedStart)
      : defaultStart;
  const fetchEnd = Math.max(Date.now(), Math.min(window.end, Date.now()));
  /** @type {any[]} */
  let allEvents = [];
  try {
    allEvents = await fetchUsageEventsMerged(session, fetchStart, fetchEnd);
  } catch (error) {
    // 429 必须冒泡：吞掉会把刷新标成功，自动扫描继续打，限流更重。
    if (isCursorRateLimited(error)) throw error;
    warnings.push(`用量事件: ${error?.message || String(error)}`);
    await writeAppLog('Cursor接口', {
      步骤: '可选接口失败',
      接口: '用量事件',
      错误: error?.message || String(error),
    });
  }

  const authFailures = warnings.filter((warning) =>
    /not_authenticated|HTTP 40[13]/i.test(warning),
  );
  if (authFailures.length >= 3) {
    throw new Error(
      `会话鉴权失效：${authFailures
        .map((warning) => warning.split(': ')[0])
        .join('、')}返回未认证，请更新 Token`,
    );
  }

  const cycleEvents = allEvents.filter((e) => {
    const ts = eventTimestampMs(e.timestamp);
    return ts === 0 || (ts >= window.start && ts <= window.end);
  });
  let usage = summarizeEvents(cycleEvents);
  // 有效窗：订阅起点 → min(现在, 重置/到期)；周订不得按日历周外推。
  const cycleEndMs = Math.min(window.end, Date.now());

  const dailyStartIso = new Date(fetchStart).toISOString();
  const dailyEndIso = new Date(fetchEnd + 86400000).toISOString();
  const dailyUsage = await optional(
    '日用量',
    fetchV2DailyUsage(session, dailyStartIso, dailyEndIso, ['model']),
    null,
  );
  // 官方按日聚合无分页截断；事件列表再全也可能漏。周期模型/tokens 取二者更大者。
  if (dailyUsage?.modelsByDay) {
    const fromDaily = topModelsFromDailyUsageInRange(dailyUsage, window.start, cycleEndMs, 0);
    if (
      fromDaily.topModels.length &&
      (fromDaily.totalTokens > usage.totalTokens || !usage.topModels.length)
    ) {
      usage = {
        ...usage,
        topModels: fromDaily.topModels,
        totalTokens: fromDaily.totalTokens,
      };
    }
  }
  if (usage.totalTokens === 0 && usage.requestCount === 0) {
    const agg = await optional(
      '聚合用量',
      fetchAggregatedUsageEvents(session, window.start, cycleEndMs),
      null,
    );
    if (agg && (agg.totalTokens > 0 || agg.requestCount > 0)) usage = agg;
  }

  const spend = aggregateSpendPeriods(allEvents);
  if (dailyUsage?.daily?.length) {
    // 用 v2 日 token 补 spend.daily 里缺 token 的日期
    const byDate = new Map((spend.daily || []).map((d) => [d.date, { ...d }]));
    for (const d of dailyUsage.daily) {
      const prev = byDate.get(d.date) || { date: d.date, dollars: 0, tokens: 0, requests: 0 };
      if (!prev.tokens && d.tokens) prev.tokens = d.tokens;
      byDate.set(d.date, prev);
    }
    spend.daily = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  }
  const { todayKey } = localDayBounds();
  // 今日排行只认「今天」；禁止用整窗 / 周期 topModels 冒充今日。
  let todayModels = topModelsByTokens(allEvents, todayKey, 8);
  if (!todayModels.length) {
    todayModels = topModelsForLocalDay(dailyUsage, todayKey, 8);
  }
  spend.todayModels = todayModels;
  spend.todayModelsFallback = false;

  // Last 30 Days 始终近 30 日；当前周期另格（周订=本周有效窗内用量）。
  spend.last30Label = 'Last 30 Days';
  let cycleCell = spendCellFromEvents(cycleEvents);
  if (cycleCell && usage.totalTokens > (cycleCell.tokens || 0)) {
    cycleCell = { ...cycleCell, tokens: usage.totalTokens };
  } else if (!cycleCell && usage.totalTokens > 0) {
    cycleCell = {
      dollars: usage.billedDollars || 0,
      tokens: usage.totalTokens,
      requests: usage.requestCount || cycleEvents.length || 0,
      estimated: true,
    };
  }
  spend.cycle = cycleCell;
  spend.cycleLabel = currentCycleSpendLabel(weekly);

  const quotaPercent =
    quota?.limit != null && quota.limit > 0
      ? Math.min(100, Math.round((quota.used / quota.limit) * 1000) / 10)
      : null;
  const spendPercent =
    hardLimit != null && hardLimit > 0
      ? Math.min(100, Math.round((usage.billedDollars / hardLimit) * 1000) / 10)
      : null;
  const primaryPercent = planMeters.totalPercentUsed ?? quotaPercent ?? spendPercent;

  const windowMeta = {
    startIso: new Date(window.start).toISOString(),
    endIso: new Date(window.end).toISOString(),
    resetIso: planMeters.billingCycleEnd || quota?.resetIso,
    // fallback / 近 30 日估窗：不得当作真实订阅周期写入 cycleHistory
    source: window.inferred ? 'fallback' : 'billing',
  };

  const membershipType = planMeters.membershipType || plan.membershipType;
  const displayPlanName = resolvePlanDisplayName(planInfo?.planName, membershipType);
  const requestBasedFallback = shouldUseRequestBasedFallback(
    planMeters,
    membershipType || displayPlanName,
  );
  const grokForPanel =
    isMerged && grokBot ? { ...grokBot, isUnified: true } : grokBot;

  const panelLines = buildOpenUsagePanelLines({
    planMeters,
    meters: { primaryPercent, quotaPercent, spendPercent },
    quota,
    grokBot: grokForPanel,
    credits,
    isMerged,
    requestBasedFallback,
    spend,
    window: windowMeta,
  });

  return {
    userId: session.userId,
    email: me.email,
    name: me.name,
    plan: {
      ...plan,
      membershipType,
      planName: displayPlanName,
      price: planInfo?.price || null,
      includedUsagePeriod: planInfo?.includedUsagePeriod || null,
      isMerged,
      // 账期与 window 周额度窗分开：临期仍看 window.resetIso
      subscriptionCycleEnd: planInfo?.billingCycleEnd || null,
      subscriptionCycleStart: subscriptionCycleStartIso(planInfo?.billingCycleEnd),
    },
    quota,
    hardLimit,
    planMeters,
    grokBot: grokForPanel,
    credits,
    spend,
    panelLines,
    window: windowMeta,
    usage,
    warnings,
    meters: {
      primaryPercent,
      totalPercentUsed: planMeters.totalPercentUsed,
      autoPercentUsed: planMeters.autoPercentUsed,
      apiPercentUsed: planMeters.apiPercentUsed,
      planSpendPercent: planMeters.planSpendPercent,
      quotaPercent,
      spendPercent,
      weeklyUsedCents: planMeters.weeklyUsedCents ?? null,
      weeklyBudgetCents: planMeters.weeklyBudgetCents ?? null,
    },
    syncedAt: new Date().toISOString(),
    // 仅刷新路径落库用，勿写入 last_snapshot（体量大）。
    _usageEvents: allEvents,
  };
}
