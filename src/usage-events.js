/**
 * Usage events 落库与增量同步的共享常量 / 纯函数（无 IO，便于单测）。
 */

export const USAGE_EVENTS_RETENTION_DAYS = 90;
/** 有 watermark 时回拨，避免边界漏事件。 */
export const USAGE_EVENTS_OVERLAP_MS = 2 * 60 * 60 * 1000;
/** 详情页判定本地缓存过期、需再 sync 的阈值。 */
export const USAGE_EVENTS_STALE_MS = 30 * 60 * 1000;
/** 刚同步过就不再打 Cursor，避免详情页/上报叠在刷新后面撞 429。 */
export const USAGE_EVENTS_MIN_SYNC_MS = 60 * 1000;
/** 补拉间隔：覆盖迟到、时间戳偏旧的事件，避免报表漏数。 */
export const USAGE_EVENTS_CATCHUP_MS = 24 * 60 * 60 * 1000;
/** 补拉窗口天数，对齐报表常用的近 30 日。 */
export const USAGE_EVENTS_CATCHUP_DAYS = 30;

/**
 * 事件时间戳统一成毫秒。
 * @param {unknown} timestamp
 */
export function eventTsMs(timestamp) {
  const n = Number(timestamp);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n < 1e12 ? n * 1000 : n;
}

/**
 * 本地日历日 0 点（毫秒）。
 * @param {number} [nowMs]
 */
export function localDayStartMs(nowMs = Date.now()) {
  const d = new Date(nowMs);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * 列表筛选起点：按本地日历日，含今天。
 * days=1 → 今天 0 点；days=7 → 含今天共 7 个自然日（从 6 天前 0 点起）。
 * @param {number} days
 * @param {number} [nowMs]
 */
export function usageEventsRangeStartMs(days, nowMs = Date.now()) {
  const n = Math.min(90, Math.max(1, Number(days) || 7));
  const todayStart = localDayStartMs(nowMs);
  return todayStart - (n - 1) * 86400000;
}

/**
 * 增量拉取窗口：无库数据拉近 90 天；有则从 watermark 回拨 overlap。
 * catchup 时拉近 30 日，补迟到事件。
 * @param {number | null | undefined} watermarkMs
 * @param {number} [nowMs]
 * @param {{ catchup?: boolean }} [opts]
 * @returns {{ startMs: number, endMs: number }}
 */
export function computeUsageEventsSyncWindow(watermarkMs, nowMs = Date.now(), opts = {}) {
  const endMs = nowMs;
  const fullStart = nowMs - USAGE_EVENTS_RETENTION_DAYS * 86400000;
  if (opts.catchup) {
    return {
      startMs: Math.max(fullStart, nowMs - USAGE_EVENTS_CATCHUP_DAYS * 86400000),
      endMs,
    };
  }
  if (watermarkMs == null || !Number.isFinite(watermarkMs) || watermarkMs <= 0) {
    return { startMs: fullStart, endMs };
  }
  return {
    startMs: Math.max(fullStart, Number(watermarkMs) - USAGE_EVENTS_OVERLAP_MS),
    endMs,
  };
}

/**
 * 是否需要强制/过期触发 sync。
 * @param {{ count?: number, syncedAt?: string | null }} meta
 * @param {number} [nowMs]
 */
export function usageEventsNeedSync(meta, nowMs = Date.now()) {
  if (!meta || !meta.count) return true;
  if (!meta.syncedAt) return true;
  const t = Date.parse(meta.syncedAt);
  if (!Number.isFinite(t)) return true;
  return nowMs - t >= USAGE_EVENTS_STALE_MS;
}

/**
 * 距上次成功落库是否仍在最短间隔内。
 * @param {{ count?: number, syncedAt?: string | null }} meta
 * @param {number} [nowMs]
 */
export function usageEventsRecentlySynced(meta, nowMs = Date.now()) {
  if (!meta?.count || !meta.syncedAt) return false;
  const t = Date.parse(meta.syncedAt);
  return Number.isFinite(t) && nowMs - t < USAGE_EVENTS_MIN_SYNC_MS;
}

/**
 * 是否该做 30 日补拉。库空时走 90 日全量，不必再标补拉。
 * @param {{ count?: number, catchupAt?: string | null }} meta
 * @param {number} [nowMs]
 */
export function usageEventsNeedCatchup(meta, nowMs = Date.now()) {
  if (!meta?.count) return false;
  const t = Date.parse(meta.catchupAt || '');
  if (!Number.isFinite(t)) return true;
  return nowMs - t >= USAGE_EVENTS_CATCHUP_MS;
}

/**
 * 官方偶发返回小数 cents（如 209.52），PG INTEGER 会拒收；落库前取整。
 * @param {unknown} v
 * @returns {number | null}
 */
function intOrNull(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.round(n);
}

/**
 * @param {unknown} v
 * @returns {number}
 */
function intOrZero(v) {
  const n = intOrNull(v);
  return n == null ? 0 : Math.max(0, n);
}

/** 旧路径 `${timestamp}-${model}` 伪 id；与真实 UUID 并存时会双记。 */
export function isSyntheticEventId(id) {
  return /^\d{10,}-/.test(String(id || ''));
}

/**
 * API/快照事件 → 落库行形状（字段齐全、便于 upsert）。
 * @param {any} e
 * @param {string} [syncedAt]
 */
export function normalizeUsageEventForStore(e, syncedAt = new Date().toISOString()) {
  const ts = eventTsMs(e?.timestamp ?? e?.ts_ms ?? e?.tsMs);
  const rawId = e?.usageEventId ?? e?.id ?? e?.event_id ?? e?.eventId;
  const id = String(
    rawId != null && String(rawId) !== '' && String(rawId) !== 'null'
      ? rawId
      : `${ts}-${e?.model ?? 'unknown'}`,
  );
  const chargedRaw = e?.chargedCents ?? e?.charged_cents;
  const tokenRaw = e?.tokenCents ?? e?.token_cents;
  const inputTokens = intOrZero(e?.inputTokens ?? e?.input_tokens);
  const outputTokens = intOrZero(e?.outputTokens ?? e?.output_tokens);
  const cacheReadTokens = intOrZero(e?.cacheReadTokens ?? e?.cache_read_tokens);
  const cacheWriteTokens = intOrZero(e?.cacheWriteTokens ?? e?.cache_write_tokens);
  const totalTokens =
    intOrZero(e?.totalTokens ?? e?.total_tokens) ||
    inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
  return {
    eventId: id,
    tsMs: ts,
    model: String(e?.model || 'unknown'),
    kind: String(e?.kind || ''),
    kindLabel: String(e?.kindLabel || e?.kind_label || ''),
    isTokenBased: Boolean(e?.isTokenBasedCall ?? e?.is_token_based),
    chargedCents: intOrNull(chargedRaw),
    tokenCents: intOrNull(tokenRaw),
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens,
    costLabel: String(e?.costLabel ?? e?.cost_label ?? ''),
    syncedAt,
  };
}

/**
 * 落库前按指纹去重；多面板 / legacy+v2 同笔不同 id 只留一条（优先真实 UUID）。
 * @param {any[]} events
 * @param {string} [syncedAt]
 */
export function dedupeNormalizedUsageEvents(events, syncedAt = new Date().toISOString()) {
  /** @type {Map<string, ReturnType<typeof normalizeUsageEventForStore>>} */
  const byId = new Map();
  for (const raw of Array.isArray(events) ? events : []) {
    const e = normalizeUsageEventForStore(raw, syncedAt);
    if (!e.eventId || !e.tsMs) continue;
    byId.set(e.eventId, e);
  }
  const rows = [...byId.values()];
  const realFingerprints = new Set(
    rows
      .filter((e) => !isSyntheticEventId(e.eventId))
      .map((e) => `${e.tsMs}|${e.model}|${e.totalTokens}`),
  );
  // 只在同指纹已有真实 UUID 时删除旧版伪 ID；真实 UUID 即使字段相同也可能是两次独立请求，必须全部保留。
  return rows.filter(
    (e) =>
      !isSyntheticEventId(e.eventId) ||
      !realFingerprints.has(`${e.tsMs}|${e.model}|${e.totalTokens}`),
  );
}

/**
 * 库行 → 前端/API 事件形状（与旧 fetchMemberUsageEvents 字段对齐）。
 * @param {any} row
 */
export function usageEventFromStoreRow(row) {
  return {
    id: String(row.event_id ?? row.eventId),
    timestamp: Number(row.ts_ms ?? row.tsMs) || 0,
    model: row.model || 'unknown',
    kind: row.kind || '',
    kindLabel: row.kind_label ?? row.kindLabel ?? '',
    isTokenBasedCall: Boolean(row.is_token_based ?? row.isTokenBased),
    chargedCents: row.charged_cents ?? row.chargedCents ?? null,
    tokenCents: row.token_cents ?? row.tokenCents ?? null,
    inputTokens: Number(row.input_tokens ?? row.inputTokens) || 0,
    outputTokens: Number(row.output_tokens ?? row.outputTokens) || 0,
    cacheReadTokens: Number(row.cache_read_tokens ?? row.cacheReadTokens) || 0,
    cacheWriteTokens: Number(row.cache_write_tokens ?? row.cacheWriteTokens) || 0,
    totalTokens: Number(row.total_tokens ?? row.totalTokens) || 0,
    costLabel: row.cost_label ?? row.costLabel ?? '',
  };
}

/** 与 summarizeEvents / spendCellFromEvents 同一套 token 加总（不含 total_tokens 回退）。 */
export const SQL_EVENT_TOKEN_PARTS =
  '(COALESCE(input_tokens,0)+COALESCE(output_tokens,0)+COALESCE(cache_read_tokens,0)+COALESCE(cache_write_tokens,0))';

/** 模型分布：分项为 0 时回退 total_tokens，对齐 summarizeEvents。 */
export const SQL_EVENT_MODEL_TOKENS = `CASE WHEN ${SQL_EVENT_TOKEN_PARTS} > 0 THEN ${SQL_EVENT_TOKEN_PARTS} ELSE COALESCE(total_tokens,0) END`;

/**
 * 与 eventBilledCents 同口径。FREE 会命中 FREE_CREDIT，INCLUDED 会命中 INCLUDED_IN_PRO。
 */
export const SQL_EVENT_BILLED_CENTS = `CASE
  WHEN UPPER(COALESCE(kind, '')) LIKE '%ERRORED%'
    OR UPPER(COALESCE(kind, '')) LIKE '%FREE%'
    OR UPPER(COALESCE(kind, '')) LIKE '%INCLUDED%'
    OR UPPER(COALESCE(kind, '')) LIKE '%CUSTOM_SUBSCRIPTION%'
  THEN 0
  WHEN UPPER(COALESCE(kind, '')) LIKE '%USAGE_BASED%'
    OR UPPER(COALESCE(kind, '')) LIKE '%ON_DEMAND%'
    OR UPPER(COALESCE(kind, '')) LIKE '%ONDEMAND%'
  THEN CASE WHEN COALESCE(charged_cents, 0) > 0 THEN charged_cents ELSE 0 END
  WHEN COALESCE(kind, '') = '' AND COALESCE(charged_cents, 0) > 0 THEN charged_cents
  ELSE 0
END`;

const round2 = (n) => Math.round(n * 100) / 100;

/**
 * 把库内窗口汇总收成 summarizeEvents + spendCellFromEvents 的形状，供回填复用。
 * @param {any} totals
 * @param {Array<{ model?: string, tokens?: unknown }>} modelRows
 */
export function usageRangeSummaryFromSql(totals, modelRows) {
  const requestCount = Number(totals?.request_count ?? totals?.requestCount) || 0;
  const billedCents = Number(totals?.billed_cents ?? totals?.billedCents) || 0;
  const tokenValueCents = Number(totals?.token_value_cents ?? totals?.tokenValueCents) || 0;
  const inputTokens = Number(totals?.input_tokens ?? totals?.inputTokens) || 0;
  const outputTokens = Number(totals?.output_tokens ?? totals?.outputTokens) || 0;
  const cacheReadTokens = Number(totals?.cache_read_tokens ?? totals?.cacheReadTokens) || 0;
  const cacheWriteTokens = Number(totals?.cache_write_tokens ?? totals?.cacheWriteTokens) || 0;
  const spendTokens = Number(totals?.spend_tokens ?? totals?.spendTokens) || 0;
  const topModels = (modelRows || [])
    .map((r) => ({ model: String(r.model || 'unknown'), tokens: Number(r.tokens) || 0 }))
    .filter((r) => r.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens);
  return {
    requestCount,
    billedDollars: round2(billedCents / 100),
    tokenValueDollars: round2(tokenValueCents / 100),
    totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    topModels,
    spendTokens,
    spendDollars: round2(billedCents / 100),
  };
}

/** 无事件时的空汇总。 */
export function emptyUsageRangeSummary() {
  return usageRangeSummaryFromSql({}, []);
}

/**
 * 日桶行 → aggregateSpendPeriods 同款 today/yesterday/last30/daily。
 * @param {Array<{ day_offset?: unknown, dayOffset?: unknown, billed_cents?: unknown, tokens?: unknown, requests?: unknown }>} dayRows
 * @param {Array<{ model?: string, tokens?: unknown }>} todayModelRows
 * @param {number} last30Start
 * @param {number} [nowMs]
 */
export function spendPeriodsFromDayRows(dayRows, todayModelRows, last30Start, nowMs = Date.now()) {
  const todayStart = localDayStartMs(nowMs);
  const yesterdayStart = todayStart - 86400000;
  /** @type {Record<string, { dollars: number, tokens: number, requests: number }>} */
  const byDay = {};
  for (const row of dayRows || []) {
    const offset = Number(row.day_offset ?? row.dayOffset);
    if (!Number.isFinite(offset) || offset < 0) continue;
    const key = localDayKeyFromMs(last30Start + offset * 86400000);
    byDay[key] = {
      dollars: (Number(row.billed_cents ?? row.billedCents) || 0) / 100,
      tokens: Number(row.tokens) || 0,
      requests: Number(row.requests) || 0,
    };
  }
  const todayKey = localDayKeyFromMs(todayStart);
  const yesterdayKey = localDayKeyFromMs(yesterdayStart);
  const pick = (key) => {
    const row = byDay[key];
    if (!row || (row.tokens <= 0 && row.dollars <= 0 && row.requests <= 0)) return null;
    return {
      dollars: round2(row.dollars),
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
  const daily = [];
  for (let i = 29; i >= 0; i--) {
    const ms = todayStart - i * 86400000;
    const key = localDayKeyFromMs(ms);
    const row = byDay[key];
    daily.push({
      date: key,
      dollars: round2(row?.dollars || 0),
      tokens: row?.tokens || 0,
      requests: row?.requests || 0,
    });
  }
  const todayModels = (todayModelRows || [])
    .map((r) => ({ model: String(r.model || 'unknown'), tokens: Number(r.tokens) || 0 }))
    .filter((r) => r.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens);
  return {
    today: pick(todayKey),
    yesterday: pick(yesterdayKey),
    last30:
      last30Tokens > 0 || last30Dollars > 0
        ? {
            dollars: round2(last30Dollars),
            tokens: last30Tokens,
            requests: last30Requests,
            estimated: true,
          }
        : null,
    daily,
    todayModels,
  };
}

/** @param {number} ms */
export function localDayKeyFromMs(ms) {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

const HOUR_MS = 3600000;

/**
 * 近 24 个本地整点小时（含当前未走完的这一小时），对照再往前的 24 小时。
 * @param {number} [nowMs]
 */
export function usage24hHourWindow(nowMs = Date.now()) {
  const d = new Date(nowMs);
  d.setMinutes(0, 0, 0);
  const startMs = d.getTime() - 23 * HOUR_MS;
  return {
    startMs,
    endMs: nowMs,
    prevStartMs: startMs - 24 * HOUR_MS,
    prevEndMs: startMs,
  };
}

/** @param {any} summary */
function summaryTokens(summary) {
  return Number(summary?.spendTokens ?? summary?.totalTokens) || 0;
}

/**
 * 把窗口汇总和小时桶收成详情页近 24 小时报表。
 * @param {{
 *   summary?: any,
 *   prevSummary?: any,
 *   hourRows?: Array<{ hour_offset?: unknown, hourOffset?: unknown, tokens?: unknown, requests?: unknown }>,
 *   startMs: number,
 * }} input
 */
export function usage24hReportFromRows(input) {
  const startMs = Number(input.startMs) || 0;
  const summary = input.summary || {};
  const prevSummary = input.prevSummary || {};
  /** @type {Map<number, { tokens: number, requests: number }>} */
  const byHour = new Map();
  for (const row of input.hourRows || []) {
    const offset = Number(row.hour_offset ?? row.hourOffset);
    if (!Number.isFinite(offset) || offset < 0 || offset > 23) continue;
    byHour.set(offset, {
      tokens: Number(row.tokens) || 0,
      requests: Number(row.requests) || 0,
    });
  }
  const hourly = [];
  /** @type {{ label: string, tokens: number, requests: number } | null} */
  let peak = null;
  for (let i = 0; i < 24; i++) {
    const d = new Date(startMs + i * HOUR_MS);
    const bucket = byHour.get(i) || { tokens: 0, requests: 0 };
    const point = {
      label: `${String(d.getHours()).padStart(2, '0')}:00`,
      tokens: bucket.tokens,
      requests: bucket.requests,
    };
    hourly.push(point);
    if (point.tokens > 0 && (!peak || point.tokens > peak.tokens)) peak = point;
  }
  const tokens = summaryTokens(summary);
  const topModels = (Array.isArray(summary.topModels) ? summary.topModels : [])
    .map((m) => ({ model: String(m.model || 'unknown'), tokens: Number(m.tokens) || 0 }))
    .filter((m) => m.tokens > 0)
    .slice(0, 3);
  const top = topModels[0] || null;
  const cacheReadTokens = Number(summary.cacheReadTokens) || 0;
  return {
    tokens,
    requests: Number(summary.requestCount) || 0,
    dollars: Number(summary.spendDollars ?? summary.billedDollars) || 0,
    prevTokens: summaryTokens(prevSummary),
    prevRequests: Number(prevSummary.requestCount) || 0,
    inputTokens: Number(summary.inputTokens) || 0,
    outputTokens: Number(summary.outputTokens) || 0,
    cacheReadTokens,
    cacheWriteTokens: Number(summary.cacheWriteTokens) || 0,
    topModels,
    topModel: top ? top.model : null,
    // 模型分项口径可能回退 total_tokens，占比封顶避免超过 100%
    topModelShare: tokens > 0 && top ? Math.min(1, top.tokens / tokens) : 0,
    cacheReadShare: tokens > 0 ? Math.min(1, cacheReadTokens / tokens) : 0,
    peakHour: peak,
    hourly,
  };
}

/**
 * 今日自然日用量：从本地 0 点画到当前小时，未到的小时不占位。
 * @param {{
 *   summary?: any,
 *   hourRows?: Array<{ hour_offset?: unknown, hourOffset?: unknown, tokens?: unknown, requests?: unknown }>,
 *   startMs: number,
 *   nowMs?: number,
 *   accounts?: unknown,
 * }} input
 */
export function todayUsageReportFromRows(input) {
  const startMs = Number(input.startMs) || 0;
  const nowMs = Number(input.nowMs) || Date.now();
  const base = usage24hReportFromRows({
    summary: input.summary,
    prevSummary: {},
    hourRows: input.hourRows,
    startMs,
  });
  const elapsed = Math.min(24, Math.max(1, Math.floor((nowMs - startMs) / HOUR_MS) + 1));
  const hourly = base.hourly.slice(0, elapsed);
  /** @type {{ label: string, tokens: number, requests: number } | null} */
  let peak = null;
  for (const point of hourly) {
    if (point.tokens > 0 && (!peak || point.tokens > peak.tokens)) peak = point;
  }
  return {
    tokens: base.tokens,
    requests: base.requests,
    dollars: base.dollars,
    inputTokens: base.inputTokens,
    outputTokens: base.outputTokens,
    cacheReadTokens: base.cacheReadTokens,
    cacheWriteTokens: base.cacheWriteTokens,
    topModels: base.topModels,
    topModel: base.topModel,
    topModelShare: base.topModelShare,
    cacheReadShare: base.cacheReadShare,
    accounts: Number(input.accounts) || 0,
    peakHour: peak,
    hourly,
  };
}
