/**
 * 本地 SQLite 存储（sql.js / WASM）：名册 + Token/用量列 + 控制台 admin。
 */

import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import initSqlJs from 'sql.js';
import { maskToken, sessionFromCookie, tokenExpiresAtIso } from './auth.js';
import { getSqlitePath } from './config.js';
import {
  MEMBER_SOURCE_MANUAL,
  normalizeMemberSource,
  normalizeRefreshToken,
  parseAssignedUsers,
  pulledColumnsFromSnapshot,
  resolveStoredRefreshToken,
  tokenExpiresAtFromCookie,
} from './store-member-fields.js';
import { recordSyncPercents } from './usage-percent-history.js';
import { carryCycleHistory } from './billing-cycle.js';
import {
  SQL_EVENT_BILLED_CENTS,
  SQL_EVENT_MODEL_TOKENS,
  SQL_EVENT_TOKEN_PARTS,
  USAGE_EVENTS_RETENTION_DAYS,
  dedupeNormalizedUsageEvents,
  emptyUsageRangeSummary,
  isSyntheticEventId,
  usageEventFromStoreRow,
  usageEventsRangeStartMs,
  usageRangeSummaryFromSql,
} from './usage-events.js';
import { createSideDataApi, sqliteTextSearch } from './store-side-data.js';

/** @type {ReturnType<typeof createSideDataApi> | null} */
let side = null;

const require = createRequire(import.meta.url);
const sqlJsDir = path.dirname(require.resolve('sql.js'));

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
 *   eventsSyncedAt?: string | null,
 *   usagePercentHistory?: Array<{ date: string, total?: number | null, auto?: number | null, api?: number | null }>,
 * }} Member
 */

/**
 * @typedef {{
 *   username: string,
 *   passwordHash: string,
 *   salt: string,
 *   createdAt: string,
 *   mustChangePassword: boolean,
 * }} ConsoleAdmin
 */

/** @type {import('sql.js').Database | null} */
let db = null;
/** @type {string} */
let dbPath = '';

/**
 * @param {any} row
 * @returns {Member}
 */
function rowToMember(row) {
  let lastSnapshot = null;
  if (row.last_snapshot) {
    try {
      lastSnapshot = JSON.parse(row.last_snapshot);
    } catch {
      lastSnapshot = null;
    }
  }
  return {
    id: row.id,
    displayName: row.display_name,
    cookieValue: row.cookie_value,
    refreshToken: row.refresh_token ?? null,
    userId: row.user_id,
    email: row.email ?? undefined,
    hostname: row.hostname ?? null,
    addedBy: row.added_by ? String(row.added_by) : null,
    assignedUsers: parseAssignedUsers(row.assigned_users),
    source: normalizeMemberSource(row.source),
    skipExpiring: Boolean(row.skip_expiring),
    archived: Boolean(row.archived),
    tokenExpiresAt: row.token_expires_at ?? tokenExpiresAtIso(row.cookie_value),
    planName: row.plan_name ?? null,
    membershipType: row.membership_type ?? null,
    totalPercentUsed: row.total_percent_used ?? null,
    spendToday: row.spend_today ?? null,
    spendYesterday: row.spend_yesterday ?? null,
    spendLast30: row.spend_last30 ?? null,
    hardLimit: row.hard_limit ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastSnapshot,
    lastError: row.last_error ?? null,
    lastSyncedAt: row.last_synced_at ?? null,
    prevCookieValue: row.prev_cookie_value ?? null,
    prevEmail: row.prev_email ?? null,
    prevRefreshToken: row.prev_refresh_token ?? null,
    eventsSyncedAt: row.events_synced_at ?? null,
    usagePercentHistory: parseUsagePercentHistory(row.usage_percent_history),
    prevCycleSummary: parsePrevCycleSummary(row.prev_cycle_summary),
  };
}

/**
 * 上个周期汇总缓存坏了就当没有，下次进页面重新向 Cursor 拉。
 * @param {unknown} raw
 */
function parsePrevCycleSummary(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(String(raw));
  } catch {
    return null;
  }
}

/**
 * 解析按日额度% JSON；坏数据当空数组，避免拖垮列表渲染。
 * @param {unknown} raw
 */
function parseUsagePercentHistory(raw) {
  if (!raw) return [];
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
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

function database() {
  if (!db) throw new Error('SQLite 未初始化');
  return db;
}

let persistChain = Promise.resolve();

/** 把内存库写回磁盘；串行导出，避免并发 persist 互相覆盖半成品文件。 */
async function persist() {
  const run = persistChain.catch(() => {}).then(async () => {
    const data = database().export();
    await mkdir(path.dirname(dbPath), { recursive: true });
    await writeFile(dbPath, Buffer.from(data));
  });
  persistChain = run;
  return run;
}

/**
 * @param {string} sql
 * @param {any[]} [params]
 */
function run(sql, params = []) {
  database().run(sql, params);
}

/**
 * @param {string} sql
 * @param {any[]} [params]
 */
function getOne(sql, params = []) {
  const stmt = database().prepare(sql);
  try {
    stmt.bind(params);
    if (!stmt.step()) return null;
    return stmt.getAsObject();
  } finally {
    stmt.free();
  }
}

/**
 * @param {string} sql
 * @param {any[]} [params]
 */
function getAll(sql, params = []) {
  const stmt = database().prepare(sql);
  /** @type {any[]} */
  const rows = [];
  try {
    stmt.bind(params);
    while (stmt.step()) rows.push(stmt.getAsObject());
  } finally {
    stmt.free();
  }
  return rows;
}

/** 旧库缺少 Token/用量列时补齐，避免重建丢数据。 */
function ensureMemberColumns() {
  const cols = new Set(getAll('PRAGMA table_info(members)').map((c) => String(c.name)));
  /** @type {Array<[string, string]>} */
  const extras = [
    ['hostname', 'TEXT'],
    ['token_expires_at', 'TEXT'],
    ['plan_name', 'TEXT'],
    ['membership_type', 'TEXT'],
    ['total_percent_used', 'REAL'],
    ['spend_today', 'REAL'],
    ['spend_yesterday', 'REAL'],
    ['spend_last30', 'REAL'],
    ['hard_limit', 'REAL'],
    ['usage_percent_history', 'TEXT'],
    ['events_synced_at', 'TEXT'],
    ['events_catchup_at', 'TEXT'],
    ['prev_cycle_summary', 'TEXT'],
    // 缺省 report：旧行继续允许插件续 Token，避免误锁
    ['source', "TEXT NOT NULL DEFAULT 'report'"],
    ['prev_cookie_value', 'TEXT'],
    ['prev_email', 'TEXT'],
    // 账号白名单：不参与临期筛选 / 推送 / 席位第二档，并禁止切换
    ['skip_expiring', 'INTEGER NOT NULL DEFAULT 0'],
    // 归档号不计入账号总数，只探测订阅
    ['archived', 'INTEGER NOT NULL DEFAULT 0'],
    ['refresh_token', 'TEXT'],
    ['prev_refresh_token', 'TEXT'],
    ['added_by', 'TEXT'],
    ['assigned_users', 'TEXT'],
  ];
  for (const [name, type] of extras) {
    if (!cols.has(name)) run(`ALTER TABLE members ADD COLUMN ${name} ${type}`);
  }
}

/** 建表；缺省表结构与 PG 侧字段对齐。 */
function ensureSchema() {
  run(`
    CREATE TABLE IF NOT EXISTS members (
      id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      cookie_value TEXT NOT NULL,
      user_id TEXT NOT NULL UNIQUE,
      email TEXT,
      hostname TEXT,
      token_expires_at TEXT,
      plan_name TEXT,
      membership_type TEXT,
      total_percent_used REAL,
      spend_today REAL,
      spend_yesterday REAL,
      spend_last30 REAL,
      hard_limit REAL,
      usage_percent_history TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_snapshot TEXT,
      last_error TEXT,
      last_synced_at TEXT
    )
  `);
  ensureMemberColumns();
  run(`
    CREATE TABLE IF NOT EXISTS console_admin (
      username TEXT PRIMARY KEY,
      password_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      created_at TEXT NOT NULL,
      must_change_password INTEGER NOT NULL DEFAULT 1
    )
  `);
  run(`
    CREATE TABLE IF NOT EXISTS console_users (
      username TEXT PRIMARY KEY,
      password_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      created_at TEXT NOT NULL,
      must_change_password INTEGER NOT NULL DEFAULT 1,
      disabled INTEGER NOT NULL DEFAULT 0,
      pending INTEGER NOT NULL DEFAULT 0,
      guide_completed INTEGER NOT NULL DEFAULT 0,
      guide_seen TEXT NOT NULL DEFAULT ''
    )
  `);
  ensureConsoleUserColumns();
  run(`
    CREATE TABLE IF NOT EXISTS account_switch_logs (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      operator_username TEXT NOT NULL,
      member_id TEXT,
      member_display_name TEXT,
      member_email TEXT,
      member_user_id TEXT,
      hostname TEXT,
      client_ip TEXT,
      usage_total_percent REAL,
      status TEXT NOT NULL,
      error TEXT,
      ticket_id TEXT,
      claimed_at TEXT,
      finished_at TEXT
    )
  `);
  ensureSwitchLogColumns();
  ensureUsageEventsSchema();
  ensureBillingCyclesSchema();
  ensureAccountPresenceSchema();
  migrateConsoleAdminToUsers();
}

/** 账号账单周期摘要：一行一窗，可累积。 */
function ensureBillingCyclesSchema() {
  run(`
    CREATE TABLE IF NOT EXISTS member_billing_cycles (
      member_id TEXT NOT NULL,
      start_iso TEXT NOT NULL,
      end_iso TEXT NOT NULL,
      cycle_kind TEXT NOT NULL,
      plan_name TEXT,
      membership_type TEXT,
      source TEXT NOT NULL DEFAULT 'billing',
      status TEXT NOT NULL,
      total_pct REAL,
      auto_pct REAL,
      api_pct REAL,
      peak_total REAL,
      exhausted_date TEXT,
      days_to_exhaust INTEGER,
      totals_json TEXT,
      models_json TEXT,
      closed_at TEXT,
      stored_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (member_id, start_iso)
    )
  `);
  run(
    `CREATE INDEX IF NOT EXISTS idx_billing_cycles_member_start ON member_billing_cycles (member_id, start_iso DESC)`,
  );
}

/** @param {any} r */
function billingCycleFromRow(r) {
  if (!r) return null;
  let totals = null;
  let models = null;
  try {
    totals = r.totals_json ? JSON.parse(String(r.totals_json)) : null;
  } catch {
    totals = null;
  }
  try {
    models = r.models_json ? JSON.parse(String(r.models_json)) : null;
  } catch {
    models = null;
  }
  return {
    memberId: String(r.member_id),
    startIso: String(r.start_iso),
    endIso: String(r.end_iso),
    cycleKind: r.cycle_kind === 'weekly' ? 'weekly' : 'monthly',
    planName: r.plan_name != null ? String(r.plan_name) : null,
    membershipType: r.membership_type != null ? String(r.membership_type) : null,
    source: 'billing',
    status: r.status === 'closed' ? 'closed' : 'current',
    totalPct: r.total_pct == null ? null : Number(r.total_pct),
    autoPct: r.auto_pct == null ? null : Number(r.auto_pct),
    apiPct: r.api_pct == null ? null : Number(r.api_pct),
    peakTotal: r.peak_total == null ? null : Number(r.peak_total),
    exhaustedDate: r.exhausted_date != null ? String(r.exhausted_date) : null,
    daysToExhaust: r.days_to_exhaust == null ? null : Number(r.days_to_exhaust),
    totals,
    models: Array.isArray(models) ? models : null,
    closedAt: r.closed_at != null ? String(r.closed_at) : null,
    storedAt: String(r.stored_at || ''),
    updatedAt: String(r.updated_at || ''),
  };
}

/** 账号使用人席位：按主机键存最近所在账号，与名册同库以便多实例共享。 */
function ensureAccountPresenceSchema() {
  run(`
    CREATE TABLE IF NOT EXISTS account_presence (
      hostname_key TEXT PRIMARY KEY,
      hostname TEXT NOT NULL,
      member_id TEXT NOT NULL,
      member_display_name TEXT,
      username TEXT,
      label TEXT NOT NULL,
      last_seen_at TEXT NOT NULL
    )
  `);
}

/**
 * @returns {Promise<Record<string, {
 *   memberId: string,
 *   memberDisplayName?: string|null,
 *   hostname: string,
 *   username?: string|null,
 *   label: string,
 *   lastSeenAt: string,
 * }>>}
 */
export async function loadAccountPresenceMap() {
  /** @type {Record<string, any>} */
  const map = {};
  for (const row of getAll('SELECT * FROM account_presence')) {
    const key = String(row.hostname_key || '').trim().toLowerCase();
    if (!key) continue;
    map[key] = {
      memberId: String(row.member_id),
      memberDisplayName: row.member_display_name ?? null,
      hostname: String(row.hostname || key),
      username: row.username ?? null,
      label: String(row.label || row.hostname || key),
      lastSeenAt: String(row.last_seen_at),
    };
  }
  return map;
}

/**
 * 整表覆盖写入（体量小：按主机一条）。
 * @param {Record<string, any>} map
 */
export async function saveAccountPresenceMap(map) {
  run('DELETE FROM account_presence');
  for (const [key, row] of Object.entries(map || {})) {
    const hostnameKey = String(key || '').trim().toLowerCase();
    if (!hostnameKey || !row?.memberId) continue;
    run(
      `INSERT INTO account_presence
        (hostname_key, hostname, member_id, member_display_name, username, label, last_seen_at)
       VALUES (?,?,?,?,?,?,?)`,
      [
        hostnameKey,
        String(row.hostname || hostnameKey),
        String(row.memberId),
        row.memberDisplayName != null ? String(row.memberDisplayName) : null,
        row.username != null ? String(row.username) : null,
        String(row.label || row.hostname || hostnameKey),
        String(row.lastSeenAt || new Date().toISOString()),
      ],
    );
  }
  await persist();
}

/**
 * 按主机写入一行席位，不碰其它主机，避免本机+生产共用库时整表互踩。
 * @param {string} key
 * @param {any} row
 */
export async function upsertAccountPresence(key, row) {
  const hostnameKey = String(key || '').trim().toLowerCase();
  if (!hostnameKey || !row?.memberId) return;
  run(
    `INSERT INTO account_presence
      (hostname_key, hostname, member_id, member_display_name, username, label, last_seen_at)
     VALUES (?,?,?,?,?,?,?)
     ON CONFLICT(hostname_key) DO UPDATE SET
       hostname = excluded.hostname,
       member_id = excluded.member_id,
       member_display_name = excluded.member_display_name,
       username = excluded.username,
       label = excluded.label,
       last_seen_at = excluded.last_seen_at`,
    [
      hostnameKey,
      String(row.hostname || hostnameKey),
      String(row.memberId),
      row.memberDisplayName != null ? String(row.memberDisplayName) : null,
      row.username != null ? String(row.username) : null,
      String(row.label || row.hostname || hostnameKey),
      String(row.lastSeenAt || new Date().toISOString()),
    ],
  );
  await persist();
}

/** @param {string} key */
export async function deleteAccountPresence(key) {
  const hostnameKey = String(key || '').trim().toLowerCase();
  if (!hostnameKey) return;
  run('DELETE FROM account_presence WHERE hostname_key = ?', [hostnameKey]);
  await persist();
}

/** @param {string} memberId */
export async function deleteAccountPresenceByMember(memberId) {
  const id = String(memberId || '').trim();
  if (!id) return;
  run('DELETE FROM account_presence WHERE member_id = ?', [id]);
  await persist();
}

/** 用量事件本地缓存表：详情页读库分页 / model 筛选，不再每次打 Cursor。 */
function ensureUsageEventsSchema() {
  run(`
    CREATE TABLE IF NOT EXISTS usage_events (
      member_id TEXT NOT NULL,
      event_id TEXT NOT NULL,
      ts_ms INTEGER NOT NULL,
      model TEXT,
      kind TEXT,
      kind_label TEXT,
      is_token_based INTEGER NOT NULL DEFAULT 0,
      charged_cents INTEGER,
      token_cents INTEGER,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      cache_read_tokens INTEGER NOT NULL DEFAULT 0,
      cache_write_tokens INTEGER NOT NULL DEFAULT 0,
      total_tokens INTEGER NOT NULL DEFAULT 0,
      cost_label TEXT,
      synced_at TEXT,
      PRIMARY KEY (member_id, event_id)
    )
  `);
  run(`CREATE INDEX IF NOT EXISTS idx_usage_events_member_ts ON usage_events (member_id, ts_ms DESC)`);
  run(
    `CREATE INDEX IF NOT EXISTS idx_usage_events_member_model_ts ON usage_events (member_id, model, ts_ms DESC)`,
  );
  run(`CREATE INDEX IF NOT EXISTS idx_usage_events_ts ON usage_events (ts_ms)`);
}

/** 旧库补齐切换日志的 IP / Total usage 列。 */
function ensureSwitchLogColumns() {
  const cols = new Set(
    getAll('PRAGMA table_info(account_switch_logs)').map((c) => String(c.name)),
  );
  /** @type {Array<[string, string]>} */
  const extras = [
    ['client_ip', 'TEXT'],
    ['usage_total_percent', 'REAL'],
  ];
  for (const [name, type] of extras) {
    if (!cols.has(name)) run(`ALTER TABLE account_switch_logs ADD COLUMN ${name} ${type}`);
  }
}

/**
 * 把遗留单行 console_admin 迁入 console_users（role=admin），保留原口令哈希。
 */
function migrateConsoleAdminToUsers() {
  const existing = getOne('SELECT 1 AS x FROM console_users LIMIT 1');
  if (existing) return;
  const row = getOne('SELECT * FROM console_admin WHERE username = ?', ['admin']);
  if (!row) return;
  run(
    `INSERT INTO console_users
      (username, password_hash, salt, role, created_at, must_change_password, disabled, pending)
     VALUES (?,?,?,?,?,?,0,0)`,
    [
      String(row.username || 'admin'),
      String(row.password_hash),
      String(row.salt),
      'admin',
      String(row.created_at || new Date().toISOString()),
      row.must_change_password ? 1 : 0,
    ],
  );
}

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

/** 旧库补齐注册审批列。 */
function ensureConsoleUserColumns() {
  const cols = new Set(getAll('PRAGMA table_info(console_users)').map((c) => String(c.name)));
  if (!cols.has('pending')) {
    run('ALTER TABLE console_users ADD COLUMN pending INTEGER NOT NULL DEFAULT 0');
  }
  if (!cols.has('alias')) {
    run("ALTER TABLE console_users ADD COLUMN alias TEXT NOT NULL DEFAULT ''");
  }
  if (!cols.has('guide_completed')) {
    run('ALTER TABLE console_users ADD COLUMN guide_completed INTEGER NOT NULL DEFAULT 0');
  }
  if (!cols.has('guide_seen')) {
    run("ALTER TABLE console_users ADD COLUMN guide_seen TEXT NOT NULL DEFAULT ''");
  }
  if (!cols.has('password_reset_pending')) {
    run('ALTER TABLE console_users ADD COLUMN password_reset_pending INTEGER NOT NULL DEFAULT 0');
  }
  if (!cols.has('pending_password_hash')) {
    run("ALTER TABLE console_users ADD COLUMN pending_password_hash TEXT NOT NULL DEFAULT ''");
  }
  if (!cols.has('pending_salt')) {
    run("ALTER TABLE console_users ADD COLUMN pending_salt TEXT NOT NULL DEFAULT ''");
  }
}

/**
 * @param {any} row
 * @returns {ConsoleUserRow | null}
 */
function rowToConsoleUser(row) {
  if (!row) return null;
  return {
    username: String(row.username),
    passwordHash: String(row.password_hash),
    salt: String(row.salt),
    role: row.role === 'admin' ? 'admin' : 'user',
    createdAt: String(row.created_at),
    mustChangePassword: Boolean(row.must_change_password),
    disabled: Boolean(row.disabled),
    pending: Boolean(row.pending),
    alias: String(row.alias || ''),
    guideCompleted: Boolean(row.guide_completed),
    guideSeen: String(row.guide_seen || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    passwordResetPending: Boolean(row.password_reset_pending),
    pendingPasswordHash: String(row.pending_password_hash || ''),
    pendingSalt: String(row.pending_salt || ''),
  };
}

/** 已有行若缺 token_expires_at / 用量列，从 cookie 与 last_snapshot 回填。 */
async function backfillPulledColumns() {
  const rows = getAll(
    `SELECT id, cookie_value, last_snapshot, token_expires_at FROM members
     WHERE token_expires_at IS NULL OR plan_name IS NULL`,
  );
  if (!rows.length) return;
  for (const row of rows) {
    let snapshot = null;
    if (row.last_snapshot) {
      try {
        snapshot = JSON.parse(String(row.last_snapshot));
      } catch {
        snapshot = null;
      }
    }
    const pulled = pulledColumnsFromSnapshot(snapshot);
    run(
      `UPDATE members SET
        token_expires_at=COALESCE(token_expires_at, ?),
        email=COALESCE(email, ?),
        plan_name=COALESCE(plan_name, ?),
        membership_type=COALESCE(membership_type, ?),
        total_percent_used=COALESCE(total_percent_used, ?),
        spend_today=COALESCE(spend_today, ?),
        spend_yesterday=COALESCE(spend_yesterday, ?),
        spend_last30=COALESCE(spend_last30, ?),
        hard_limit=COALESCE(hard_limit, ?)
       WHERE id=?`,
      [
        tokenExpiresAtFromCookie(String(row.cookie_value || '')),
        pulled.email,
        pulled.planName,
        pulled.membershipType,
        pulled.totalPercentUsed,
        pulled.spendToday,
        pulled.spendYesterday,
        pulled.spendLast30,
        pulled.hardLimit,
        row.id,
      ],
    );
  }
  await persist();
}

/** 打开/创建库文件并完成 schema 与一次性迁移。 */
export async function init() {
  dbPath = getSqlitePath();
  const SQL = await initSqlJs({
    locateFile: (file) => path.join(sqlJsDir, file),
  });

  try {
    const buf = await readFile(dbPath);
    db = new SQL.Database(buf);
  } catch (e) {
    if (e && e.code !== 'ENOENT') throw e;
    db = new SQL.Database();
  }

  ensureSchema();
  side = createSideDataApi({ kind: 'sqlite', run, getAll, getOne, persist });
  await side.initSide();
  await backfillPulledColumns();
  await persist();
}

function sideApi() {
  if (!side) throw new Error('侧数据未初始化');
  return side;
}

/** 热切换前释放内存库引用。 */
export async function close() {
  if (db) {
    db.close();
    db = null;
  }
  side = null;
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

export async function listMembers() {
  const rows = getAll('SELECT * FROM members ORDER BY created_at ASC');
  return rows.map((r) => toPublicMember(rowToMember(r)));
}

/**
 * @param {{ displayName: string, sessionToken: string, hostname?: string, refreshToken?: string | null, addedBy?: string | null }} input
 */
export async function addMember(input) {
  const displayName = String(input.displayName || '').trim();
  if (!displayName) throw new Error('请填写成员显示名');
  const session = sessionFromCookie(input.sessionToken);
  if (!session) throw new Error('会话 Token 无效，请粘贴 WorkosCursorSessionToken');

  const exists = getOne('SELECT id, archived FROM members WHERE user_id = ?', [session.userId]);
  if (exists) {
    // 归档号重新录入视为恢复，避免再占一条重复名册
    if (exists.archived) {
      await updateMember(String(exists.id), {
        displayName,
        sessionToken: input.sessionToken,
        refreshToken: input.refreshToken,
      });
      return setMemberArchived(String(exists.id), false);
    }
    throw new Error(`该账号已在名册中（${session.userId}）`);
  }

  const now = new Date().toISOString();
  const id = randomUUID();
  const hostname = input.hostname ? String(input.hostname).trim() : null;
  const addedBy = input.addedBy ? String(input.addedBy).trim() : null;
  run(
    `INSERT INTO members
      (id, display_name, cookie_value, refresh_token, user_id, hostname, source, token_expires_at,
       created_at, updated_at, last_snapshot, last_error, last_synced_at, added_by)
     VALUES (?,?,?,?,?,?,?,?,?,?,NULL,NULL,NULL,?)`,
    [
      id,
      displayName,
      session.cookieValue,
      normalizeRefreshToken(input.refreshToken),
      session.userId,
      hostname,
      MEMBER_SOURCE_MANUAL,
      tokenExpiresAtFromCookie(session.cookieValue),
      now,
      now,
      addedBy,
    ],
  );
  await persist();
  const member = await getMemberInternal(id);
  return toPublicMember(/** @type {Member} */ (member));
}

/**
 * @param {string} id
 * @param {{ displayName?: string, sessionToken?: string, hostname?: string, skipExpiring?: boolean, refreshToken?: string | null }} patch
 */
export async function updateMember(id, patch) {
  const member = await getMemberInternal(id);
  if (!member) throw new Error('成员不存在');

  let displayName = member.displayName;
  let cookieValue = member.cookieValue;
  let refreshToken = member.refreshToken ?? null;
  let userId = member.userId;
  let hostname = member.hostname ?? null;
  let skipExpiring = Boolean(member.skipExpiring);
  let tokenExpiresAt = member.tokenExpiresAt ?? tokenExpiresAtFromCookie(cookieValue);
  const cookieBefore = cookieValue;

  if (patch.displayName != null) {
    displayName = String(patch.displayName).trim();
    if (!displayName) throw new Error('显示名不能为空');
  }
  if (patch.sessionToken != null && String(patch.sessionToken).trim()) {
    const session = sessionFromCookie(patch.sessionToken);
    if (!session) throw new Error('会话 Token 无效');
    const clash = getOne('SELECT 1 AS x FROM members WHERE user_id = ? AND id <> ?', [
      session.userId,
      id,
    ]);
    if (clash) throw new Error('该账号已绑定其他成员');
    cookieValue = session.cookieValue;
    userId = session.userId;
    tokenExpiresAt = tokenExpiresAtFromCookie(cookieValue);
  }
  if (patch.hostname != null) {
    hostname = String(patch.hostname).trim() || null;
  }
  if (patch.skipExpiring != null) {
    skipExpiring = Boolean(patch.skipExpiring);
  }
  if (patch.refreshToken !== undefined || cookieValue !== cookieBefore) {
    refreshToken = resolveStoredRefreshToken(patch.refreshToken, {
      cookieChanged: cookieValue !== cookieBefore,
      previous: member.refreshToken,
    });
  }

  const now = new Date().toISOString();
  // 只有网页改 Token 才升为人工号；改显示名不应把插件上报号标成「人工」
  const promoteManual = Boolean(
    patch.sessionToken != null && String(patch.sessionToken).trim(),
  );
  if (promoteManual) {
    // 新票已写入，旧会话错误不能再挡展示和自动刷新
    run(
      `UPDATE members SET display_name=?, cookie_value=?, refresh_token=?, user_id=?, hostname=?, token_expires_at=?, source=?, skip_expiring=?, last_error=NULL, updated_at=? WHERE id=?`,
      [
        displayName,
        cookieValue,
        refreshToken,
        userId,
        hostname,
        tokenExpiresAt,
        MEMBER_SOURCE_MANUAL,
        skipExpiring ? 1 : 0,
        now,
        id,
      ],
    );
  } else {
    run(
      `UPDATE members SET display_name=?, cookie_value=?, refresh_token=?, user_id=?, hostname=?, token_expires_at=?, skip_expiring=?, updated_at=? WHERE id=?`,
      [
        displayName,
        cookieValue,
        refreshToken,
        userId,
        hostname,
        tokenExpiresAt,
        skipExpiring ? 1 : 0,
        now,
        id,
      ],
    );
  }
  await persist();
  const next = await getMemberInternal(id);
  return toPublicMember(/** @type {Member} */ (next));
}

/** 只补空的录入人，已有值不改。 */
export async function fillMemberAddedBy(id, addedBy) {
  const name = String(addedBy || '').trim();
  if (!name) return false;
  const before = getOne('SELECT added_by FROM members WHERE id = ?', [id]);
  if (!before || String(before.added_by || '').trim()) return false;
  run('UPDATE members SET added_by = ? WHERE id = ?', [name, id]);
  await persist();
  return true;
}

/** 整体覆盖指定使用人；空数组即取消指定。 @param {string} id @param {string[]} usernames */
export async function setMemberAssignedUsers(id, usernames) {
  if (!getOne('SELECT 1 AS x FROM members WHERE id = ?', [id])) throw new Error('成员不存在');
  run('UPDATE members SET assigned_users = ? WHERE id = ?', [JSON.stringify(usernames), id]);
  await persist();
}

/** @param {string} id @param {boolean} archived */
export async function setMemberArchived(id, archived) {
  if (!getOne('SELECT 1 AS x FROM members WHERE id = ?', [id])) throw new Error('成员不存在');
  const now = new Date().toISOString();
  run('UPDATE members SET archived = ?, updated_at = ? WHERE id = ?', [archived ? 1 : 0, now, id]);
  await persist();
  const next = await getMemberInternal(id);
  return toPublicMember(/** @type {Member} */ (next));
}

/**
 * 只写套餐探测结果，不改用量快照里的额度。
 * @param {string} id
 * @param {{ planName?: string | null, membershipType?: string | null, error?: string | null }} result
 */
export async function savePlanProbe(id, result) {
  const member = await getMemberInternal(id);
  if (!member) return;
  const now = new Date().toISOString();
  if (result.error) {
    run('UPDATE members SET last_error = ?, last_synced_at = ?, updated_at = ? WHERE id = ?', [
      result.error,
      now,
      now,
      id,
    ]);
  } else {
    const snapshot = member.lastSnapshot
      ? {
          ...member.lastSnapshot,
          plan: {
            ...(member.lastSnapshot.plan || {}),
            planName: result.planName ?? member.lastSnapshot.plan?.planName ?? null,
            membershipType:
              result.membershipType ?? member.lastSnapshot.plan?.membershipType ?? null,
          },
        }
      : null;
    run(
      `UPDATE members SET plan_name = ?, membership_type = ?, last_snapshot = ?, last_error = NULL, last_synced_at = ?, updated_at = ? WHERE id = ?`,
      [
        result.planName ?? member.planName ?? null,
        result.membershipType ?? member.membershipType ?? null,
        snapshot ? JSON.stringify(snapshot) : member.lastSnapshot ? JSON.stringify(member.lastSnapshot) : null,
        now,
        now,
        id,
      ],
    );
  }
  await persist();
  const next = await getMemberInternal(id);
  return next ? toPublicMember(next) : undefined;
}

/** @param {string} id */
export async function deleteMember(id) {
  const before = getOne('SELECT 1 AS x FROM members WHERE id = ?', [id]);
  if (!before) throw new Error('成员不存在');
  run('DELETE FROM usage_events WHERE member_id = ?', [id]);
  run('DELETE FROM member_billing_cycles WHERE member_id = ?', [id]);
  await sideApi().deleteMemberSessions(id);
  run('DELETE FROM members WHERE id = ?', [id]);
  await persist();
}

/**
 * 批量 upsert 用量事件，并刷新 members.events_synced_at；顺带裁掉 90 天以前。
 * @param {string} memberId
 * @param {any[]} events
 * @returns {Promise<{ upserted: number }>}
 */
export async function upsertUsageEvents(memberId, events) {
  if (!memberId) return { upserted: 0 };
  const syncedAt = new Date().toISOString();
  const normalized = dedupeNormalizedUsageEvents(events, syncedAt);
  let upserted = 0;
  for (const e of normalized) {
    run(
      `INSERT INTO usage_events (
        member_id, event_id, ts_ms, model, kind, kind_label, is_token_based,
        charged_cents, token_cents, input_tokens, output_tokens,
        cache_read_tokens, cache_write_tokens, total_tokens, cost_label, synced_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(member_id, event_id) DO UPDATE SET
        ts_ms=excluded.ts_ms,
        model=excluded.model,
        kind=excluded.kind,
        kind_label=excluded.kind_label,
        is_token_based=excluded.is_token_based,
        charged_cents=excluded.charged_cents,
        token_cents=excluded.token_cents,
        input_tokens=excluded.input_tokens,
        output_tokens=excluded.output_tokens,
        cache_read_tokens=excluded.cache_read_tokens,
        cache_write_tokens=excluded.cache_write_tokens,
        total_tokens=excluded.total_tokens,
        cost_label=excluded.cost_label,
        synced_at=excluded.synced_at`,
      [
        memberId,
        e.eventId,
        e.tsMs,
        e.model,
        e.kind,
        e.kindLabel,
        e.isTokenBased ? 1 : 0,
        e.chargedCents,
        e.tokenCents,
        e.inputTokens,
        e.outputTokens,
        e.cacheReadTokens,
        e.cacheWriteTokens,
        e.totalTokens,
        e.costLabel,
        e.syncedAt,
      ],
    );
    upserted += 1;
  }
  const cutoff = Date.now() - USAGE_EVENTS_RETENTION_DAYS * 86400000;
  run('DELETE FROM usage_events WHERE member_id = ? AND ts_ms < ?', [memberId, cutoff]);
  // 清伪 id 与真实 UUID 的同指纹重复
  /** @type {Map<string, { syn: string[], real: string[] }>} */
  const groups = new Map();
  for (const row of getAll(
    'SELECT event_id, ts_ms, model, total_tokens FROM usage_events WHERE member_id = ?',
    [memberId],
  )) {
    const fp = `${row.ts_ms}|${row.model}|${row.total_tokens}`;
    const g = groups.get(fp) || { syn: [], real: [] };
    if (isSyntheticEventId(row.event_id)) g.syn.push(String(row.event_id));
    else g.real.push(String(row.event_id));
    groups.set(fp, g);
  }
  for (const g of groups.values()) {
    if (!g.real.length || !g.syn.length) continue;
    for (const synId of g.syn) {
      run('DELETE FROM usage_events WHERE member_id = ? AND event_id = ?', [memberId, synId]);
    }
  }
  run('UPDATE members SET events_synced_at=?, updated_at=? WHERE id=?', [
    syncedAt,
    syncedAt,
    memberId,
  ]);
  await persist();
  return { upserted };
}

/**
 * @param {string} memberId
 * @returns {Promise<number | null>}
 */
export async function getUsageEventsWatermark(memberId) {
  const row = getOne('SELECT MAX(ts_ms) AS m FROM usage_events WHERE member_id = ?', [memberId]);
  const m = row?.m;
  return m != null && Number.isFinite(Number(m)) && Number(m) > 0 ? Number(m) : null;
}

/**
 * @param {string} memberId
 * @returns {Promise<{ count: number, syncedAt: string | null }>}
 */
export async function getUsageEventsMeta(memberId) {
  const countRow = getOne('SELECT COUNT(*) AS c FROM usage_events WHERE member_id = ?', [
    memberId,
  ]);
  const member = getOne('SELECT events_synced_at, events_catchup_at FROM members WHERE id = ?', [
    memberId,
  ]);
  return {
    count: Number(countRow?.c) || 0,
    syncedAt: member?.events_synced_at ?? null,
    catchupAt: member?.events_catchup_at ?? null,
  };
}

/**
 * 记下 30 日补拉完成时间，避免每次刷新都重扫。
 * @param {string} memberId
 */
export async function markUsageEventsCatchup(memberId) {
  if (!memberId) return;
  run('UPDATE members SET events_catchup_at = ? WHERE id = ?', [
    new Date().toISOString(),
    memberId,
  ]);
  await persist();
}

/**
 * 本地分页查询；models 为同时间窗内 distinct，供筛选下拉。
 * @param {string} memberId
 * @param {{ days?: number, model?: string, page?: number, pageSize?: number, nowMs?: number }} [opts]
 */
export async function listUsageEvents(memberId, opts = {}) {
  const days = Math.min(90, Math.max(1, Number(opts.days) || 7));
  const page = Math.max(1, Number(opts.page) || 1);
  const pageSize = Math.min(100, Math.max(10, Number(opts.pageSize) || 50));
  const nowMs = Number(opts.nowMs) || Date.now();
  // 按本地自然日（含今天），避免「近 7 天」漏掉当日或与日历错位。
  const since = usageEventsRangeStartMs(days, nowMs);
  const model = String(opts.model || '').trim();

  /** @type {unknown[]} */
  const whereParams = [memberId, since];
  let where = 'member_id = ? AND ts_ms >= ?';
  if (model) {
    where += ' AND model = ?';
    whereParams.push(model);
  }

  const totalRow = getOne(`SELECT COUNT(*) AS c FROM usage_events WHERE ${where}`, whereParams);
  const total = Number(totalRow?.c) || 0;
  // 当前筛选条件下的 tokens 合计（与分页无关）
  const sumRow = getOne(
    `SELECT COALESCE(SUM(total_tokens), 0) AS s FROM usage_events WHERE ${where}`,
    whereParams,
  );
  const totalTokens = Number(sumRow?.s) || 0;
  const offset = (page - 1) * pageSize;
  // sql.js 对 LIMIT/OFFSET 占位符支持不稳，页码已钳制为整数可内联。
  const rows = getAll(
    `SELECT * FROM usage_events WHERE ${where} ORDER BY ts_ms DESC LIMIT ${pageSize} OFFSET ${offset}`,
    whereParams,
  );
  const modelRows = getAll(
    `SELECT DISTINCT model FROM usage_events WHERE member_id = ? AND ts_ms >= ? AND model IS NOT NULL AND model <> '' ORDER BY model ASC`,
    [memberId, since],
  );
  const meta = await getUsageEventsMeta(memberId);
  return {
    days,
    page,
    pageSize,
    total,
    totalTokens,
    hasNext: offset + rows.length < total,
    events: rows.map(usageEventFromStoreRow),
    models: modelRows.map((r) => String(r.model)),
    syncedAt: meta.syncedAt,
  };
}

/**
 * 时间段内全部事件（上个账单周期统计用，不分页）。
 * @param {string} memberId
 * @param {number} startMs
 * @param {number} endMs
 */
export async function listUsageEventsInRange(memberId, startMs, endMs) {
  return getAll(
    'SELECT * FROM usage_events WHERE member_id = ? AND ts_ms >= ? AND ts_ms < ? ORDER BY ts_ms ASC',
    [memberId, startMs, endMs],
  ).map(usageEventFromStoreRow);
}

/**
 * 窗口内事件库内汇总，避免列表/回填把整窗行拉进进程。
 * @param {string} memberId
 * @param {number} startMs
 * @param {number} endMs
 */
export async function summarizeUsageEventsInRange(memberId, startMs, endMs) {
  if (!memberId) return emptyUsageRangeSummary();
  const totals = getOne(
    `SELECT COUNT(*) AS request_count,
            COALESCE(SUM(${SQL_EVENT_BILLED_CENTS}), 0) AS billed_cents,
            COALESCE(SUM(CASE WHEN token_cents IS NOT NULL THEN token_cents ELSE 0 END), 0) AS token_value_cents,
            COALESCE(SUM(input_tokens), 0) AS input_tokens,
            COALESCE(SUM(output_tokens), 0) AS output_tokens,
            COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
            COALESCE(SUM(cache_write_tokens), 0) AS cache_write_tokens,
            COALESCE(SUM(${SQL_EVENT_TOKEN_PARTS}), 0) AS spend_tokens
     FROM usage_events
     WHERE member_id = ? AND ts_ms >= ? AND ts_ms < ?`,
    [memberId, startMs, endMs],
  );
  const modelRows = getAll(
    `SELECT COALESCE(NULLIF(model, ''), 'unknown') AS model,
            COALESCE(SUM(${SQL_EVENT_MODEL_TOKENS}), 0) AS tokens
     FROM usage_events
     WHERE member_id = ? AND ts_ms >= ? AND ts_ms < ?
     GROUP BY 1
     HAVING COALESCE(SUM(${SQL_EVENT_MODEL_TOKENS}), 0) > 0
     ORDER BY tokens DESC, model ASC`,
    [memberId, startMs, endMs],
  );
  return usageRangeSummaryFromSql(totals || {}, modelRows);
}

/**
 * 近 30 日本地日桶 + 今日模型，供官方今日为空时回填。
 * @param {string} memberId
 * @param {number} last30Start
 * @param {number} endMs
 * @param {number} todayStart
 */
export async function aggregateMemberSpendDays(memberId, last30Start, endMs, todayStart) {
  if (!memberId) return { dayRows: [], todayModelRows: [] };
  const dayRows = getAll(
    `SELECT CAST((ts_ms - ?) / 86400000 AS INTEGER) AS day_offset,
            COALESCE(SUM(${SQL_EVENT_BILLED_CENTS}), 0) AS billed_cents,
            COALESCE(SUM(${SQL_EVENT_TOKEN_PARTS}), 0) AS tokens,
            COUNT(*) AS requests
     FROM usage_events
     WHERE member_id = ? AND ts_ms >= ? AND ts_ms < ?
     GROUP BY 1
     ORDER BY 1 ASC`,
    [last30Start, memberId, last30Start, endMs],
  );
  const todayModelRows = getAll(
    `SELECT COALESCE(NULLIF(model, ''), 'unknown') AS model,
            COALESCE(SUM(${SQL_EVENT_MODEL_TOKENS}), 0) AS tokens
     FROM usage_events
     WHERE member_id = ? AND ts_ms >= ? AND ts_ms < ?
     GROUP BY 1
     HAVING COALESCE(SUM(${SQL_EVENT_MODEL_TOKENS}), 0) > 0
     ORDER BY tokens DESC, model ASC`,
    [memberId, todayStart, endMs],
  );
  return { dayRows, todayModelRows };
}

/**
 * 窗口内按小时桶汇总 tokens / 次数，供详情页近 24 小时图。
 * @param {string} memberId
 * @param {number} startMs
 * @param {number} endMs
 */
export async function aggregateUsageHoursInRange(memberId, startMs, endMs) {
  if (!memberId) return [];
  return getAll(
    `SELECT CAST((ts_ms - ?) / 3600000 AS INTEGER) AS hour_offset,
            COALESCE(SUM(${SQL_EVENT_TOKEN_PARTS}), 0) AS tokens,
            COUNT(*) AS requests
     FROM usage_events
     WHERE member_id = ? AND ts_ms >= ? AND ts_ms < ?
     GROUP BY 1
     ORDER BY 1 ASC`,
     [startMs, memberId, startMs, endMs],
  );
}

/** 报表排除名单拼成 NOT IN；空名单不加条件。 */
function usageExcludeSql(excludeMemberIds) {
  const excl = [...new Set((excludeMemberIds || []).map(String).filter(Boolean))];
  return {
    sql: excl.length ? `AND member_id NOT IN (${excl.map(() => '?').join(',')})` : '',
    params: excl,
  };
}

/**
 * 全团队窗口汇总，口径与单账号 summarizeUsageEventsInRange 相同。
 * @param {number} startMs
 * @param {number} endMs
 * @param {string[]} [excludeMemberIds]
 */
export async function summarizeTeamUsageEventsInRange(startMs, endMs, excludeMemberIds = []) {
  const excl = usageExcludeSql(excludeMemberIds);
  const totals = getOne(
    `SELECT COUNT(*) AS request_count,
            COUNT(DISTINCT member_id) AS accounts,
            COALESCE(SUM(${SQL_EVENT_BILLED_CENTS}), 0) AS billed_cents,
            COALESCE(SUM(CASE WHEN token_cents IS NOT NULL THEN token_cents ELSE 0 END), 0) AS token_value_cents,
            COALESCE(SUM(input_tokens), 0) AS input_tokens,
            COALESCE(SUM(output_tokens), 0) AS output_tokens,
            COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
            COALESCE(SUM(cache_write_tokens), 0) AS cache_write_tokens,
            COALESCE(SUM(${SQL_EVENT_TOKEN_PARTS}), 0) AS spend_tokens
     FROM usage_events
     WHERE ts_ms >= ? AND ts_ms < ?
       ${excl.sql}`,
    [startMs, endMs, ...excl.params],
  );
  const modelRows = getAll(
    `SELECT COALESCE(NULLIF(model, ''), 'unknown') AS model,
            COALESCE(SUM(${SQL_EVENT_MODEL_TOKENS}), 0) AS tokens
     FROM usage_events
     WHERE ts_ms >= ? AND ts_ms < ?
       ${excl.sql}
     GROUP BY 1
     HAVING COALESCE(SUM(${SQL_EVENT_MODEL_TOKENS}), 0) > 0
     ORDER BY tokens DESC, model ASC`,
    [startMs, endMs, ...excl.params],
  );
  return {
    ...usageRangeSummaryFromSql(totals || {}, modelRows),
    accounts: Number(totals?.accounts) || 0,
  };
}

/**
 * 全团队按小时汇总 tokens / 次数，小时从 startMs 起算。
 * @param {number} startMs
 * @param {number} endMs
 * @param {string[]} [excludeMemberIds]
 */
export async function aggregateTeamUsageHoursInRange(startMs, endMs, excludeMemberIds = []) {
  const excl = usageExcludeSql(excludeMemberIds);
  return getAll(
    `SELECT CAST((ts_ms - ?) / 3600000 AS INTEGER) AS hour_offset,
            COALESCE(SUM(${SQL_EVENT_TOKEN_PARTS}), 0) AS tokens,
            COUNT(*) AS requests
     FROM usage_events
     WHERE ts_ms >= ? AND ts_ms < ?
       ${excl.sql}
     GROUP BY 1
     ORDER BY 1 ASC`,
    [startMs, startMs, endMs, ...excl.params],
  );
}

/**
 * @param {number} startMs
 * @param {number} endMs
 * @param {string[]} [excludeMemberIds] 报表排除 Free 等
 * @returns {Promise<Array<{ model: string, tokens: number, accounts: number, requests: number }>>}
 */
export async function aggregateUsageModelsInRange(startMs, endMs, excludeMemberIds = []) {
  const excl = [...new Set((excludeMemberIds || []).map(String).filter(Boolean))];
  const notIn = excl.length ? `AND member_id NOT IN (${excl.map(() => '?').join(',')})` : '';
  return getAll(
    `SELECT model,
            COALESCE(SUM(total_tokens), 0) AS tokens,
            COUNT(DISTINCT member_id) AS accounts,
            COUNT(*) AS requests
     FROM usage_events
     WHERE ts_ms >= ? AND ts_ms < ?
       AND model IS NOT NULL AND model <> ''
       AND total_tokens > 0
       ${notIn}
     GROUP BY model
     ORDER BY tokens DESC, model ASC`,
    [startMs, endMs, ...excl],
  ).map((r) => ({
    model: String(r.model),
    tokens: Number(r.tokens) || 0,
    accounts: Number(r.accounts) || 0,
    requests: Number(r.requests) || 0,
  }));
}

/**
 * @param {number} sinceMs
 * @returns {Promise<Array<{ memberId: string, lastMs: number }>>}
 */
export async function listGrokBotMembersSince(sinceMs) {
  return getAll(
    `SELECT member_id, MAX(ts_ms) AS last_ms FROM usage_events
     WHERE ts_ms >= ? AND model LIKE 'grok-bot%'
     GROUP BY member_id`,
    [sinceMs],
  ).map((r) => ({ memberId: String(r.member_id), lastMs: Number(r.last_ms) || 0 }));
}

/**
 * @param {string} model
 * @param {number} startMs
 * @param {number} endMs
 * @param {string[]} [excludeMemberIds]
 * @returns {Promise<Array<{ memberId: string, tokens: number, requests: number }>>}
 */
export async function aggregateUsageModelAccountsInRange(model, startMs, endMs, excludeMemberIds = []) {
  const name = String(model || '').trim();
  if (!name) return [];
  const excl = [...new Set((excludeMemberIds || []).map(String).filter(Boolean))];
  const notIn = excl.length ? `AND member_id NOT IN (${excl.map(() => '?').join(',')})` : '';
  return getAll(
    `SELECT member_id AS memberId,
            COALESCE(SUM(total_tokens), 0) AS tokens,
            COUNT(*) AS requests
     FROM usage_events
     WHERE ts_ms >= ? AND ts_ms < ? AND model = ? AND total_tokens > 0
       ${notIn}
     GROUP BY member_id
     ORDER BY tokens DESC`,
    [startMs, endMs, name, ...excl],
  ).map((r) => ({
    memberId: String(r.memberId ?? r.member_id),
    tokens: Number(r.tokens) || 0,
    requests: Number(r.requests) || 0,
  }));
}

/** @param {string} id */
export async function getMemberInternal(id) {
  const row = getOne('SELECT * FROM members WHERE id = ?', [id]);
  return row ? rowToMember(row) : null;
}

/** @param {string} userId */
export async function findMemberByUserId(userId) {
  const uid = String(userId || '').trim();
  if (!uid) return null;
  const row = getOne('SELECT * FROM members WHERE user_id = ?', [uid]);
  return row ? rowToMember(row) : null;
}

export async function getAllMembersInternal() {
  return getAll('SELECT * FROM members ORDER BY created_at ASC').map(rowToMember);
}

/**
 * @param {string} id
 * @param {{ snapshot?: object | null, error?: string | null, transient?: boolean }} result
 */
export async function saveSyncResult(id, result) {
  const member = await getMemberInternal(id);
  if (!member) return;
  const now = new Date().toISOString();
  if (result.snapshot) {
    // 防御：临时挂载的事件列表不得写入 last_snapshot JSON。
    if (result.snapshot._usageEvents) delete result.snapshot._usageEvents;
    carryCycleHistory(member.lastSnapshot, result.snapshot);
    const syncedAt = result.snapshot.syncedAt || now;
    const pulled = pulledColumnsFromSnapshot(result.snapshot);
    // 同步时覆写「今天」累计%，凌晨归档再盖写昨天收盘值。
    const history = recordSyncPercents(member.usagePercentHistory, result.snapshot);
    run(
      `UPDATE members SET
        last_snapshot=?,
        email=COALESCE(?, email),
        plan_name=?,
        membership_type=?,
        total_percent_used=?,
        spend_today=?,
        spend_yesterday=?,
        spend_last30=?,
        hard_limit=?,
        usage_percent_history=?,
        token_expires_at=COALESCE(?, token_expires_at),
        last_error=NULL,
        last_synced_at=?,
        updated_at=?
       WHERE id=?`,
      [
        JSON.stringify(result.snapshot),
        pulled.email,
        pulled.planName,
        pulled.membershipType,
        pulled.totalPercentUsed,
        pulled.spendToday,
        pulled.spendYesterday,
        pulled.spendLast30,
        pulled.hardLimit,
        JSON.stringify(history),
        tokenExpiresAtFromCookie(member.cookieValue),
        syncedAt,
        syncedAt,
        id,
      ],
    );
    try {
      const { persistMemberBillingCycle } = await import('./member-billing-cycles.js');
      await persistMemberBillingCycle(id, member, result.snapshot, history);
    } catch (e) {
      console.warn('[billing-cycles] 落库失败', id, e?.message || e);
      const { writeAppLog } = await import('./app-log.js');
      await writeAppLog('账单周期', {
        步骤: '落库失败',
        账号: id,
        错误: e?.message || String(e),
      }).catch(() => {});
    }
  } else if (result.transient && member.lastSnapshot) {
    // 短暂网络失败：保留上次成功数据，不写红条；last_synced_at 不动以便扫描再刷
    run(`UPDATE members SET last_error=NULL, updated_at=? WHERE id=?`, [now, id]);
  } else {
    // 尚无成功快照时不推进 last_synced_at，便于按到期逻辑尽快重试。
    run(
      `UPDATE members SET
        last_error=?,
        last_synced_at=CASE WHEN last_snapshot IS NULL THEN last_synced_at ELSE ? END,
        updated_at=?
       WHERE id=?`,
      [result.error ?? '同步失败', now, now, id],
    );
  }
  await persist();
  const next = await getMemberInternal(id);
  return next ? toPublicMember(next) : undefined;
}

/**
 * 写入按日额度%历史（凌晨归档用）。
 * @param {string} id
 * @param {Array<{ date: string, total?: number | null, auto?: number | null, api?: number | null }>} history
 */
export async function setUsagePercentHistory(id, history) {
  const now = new Date().toISOString();
  run(
    `UPDATE members SET usage_percent_history=?, updated_at=? WHERE id=?`,
    [JSON.stringify(history || []), now, id],
  );
  await persist();
}

/**
 * 写入上个账单周期汇总；周期已结束数据不再变，存一次后详情页直接读库。
 * 不推进 updated_at：这是缓存，不算账号资料变更。
 * @param {string} id
 * @param {object} summary
 */
export async function setPrevCycleSummary(id, summary) {
  run(`UPDATE members SET prev_cycle_summary=? WHERE id=?`, [JSON.stringify(summary), id]);
  await persist();
}

/**
 * @param {import('./member-billing-cycles.js').BillingCycleRow} row
 */
export async function upsertBillingCycle(row) {
  if (!row?.memberId || !row?.startIso) return;
  // 同账号只保留一个 current：写入 current 前先把其它 current 降为 closed
  if (row.status === 'current') {
    run(
      `UPDATE member_billing_cycles SET status='closed', updated_at=? WHERE member_id=? AND status='current' AND start_iso<>?`,
      [row.updatedAt || new Date().toISOString(), row.memberId, row.startIso],
    );
  }
  run(
    `INSERT INTO member_billing_cycles (
      member_id, start_iso, end_iso, cycle_kind, plan_name, membership_type, source, status,
      total_pct, auto_pct, api_pct, peak_total, exhausted_date, days_to_exhaust,
      totals_json, models_json, closed_at, stored_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(member_id, start_iso) DO UPDATE SET
      end_iso=excluded.end_iso,
      cycle_kind=excluded.cycle_kind,
      plan_name=excluded.plan_name,
      membership_type=excluded.membership_type,
      source=excluded.source,
      status=excluded.status,
      total_pct=excluded.total_pct,
      auto_pct=excluded.auto_pct,
      api_pct=excluded.api_pct,
      peak_total=excluded.peak_total,
      exhausted_date=excluded.exhausted_date,
      days_to_exhaust=excluded.days_to_exhaust,
      totals_json=COALESCE(excluded.totals_json, member_billing_cycles.totals_json),
      models_json=COALESCE(excluded.models_json, member_billing_cycles.models_json),
      closed_at=COALESCE(excluded.closed_at, member_billing_cycles.closed_at),
      updated_at=excluded.updated_at`,
    [
      row.memberId,
      row.startIso,
      row.endIso,
      row.cycleKind,
      row.planName,
      row.membershipType,
      row.source || 'billing',
      row.status,
      row.totalPct,
      row.autoPct,
      row.apiPct,
      row.peakTotal,
      row.exhaustedDate,
      row.daysToExhaust,
      row.totals != null ? JSON.stringify(row.totals) : null,
      row.models != null ? JSON.stringify(row.models) : null,
      row.closedAt,
      row.storedAt || new Date().toISOString(),
      row.updatedAt || new Date().toISOString(),
    ],
  );
  await persist();
}

/**
 * 封存周期：强制 status=closed，并写入 totals（若有）。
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
  return billingCycleFromRow(
    getOne(
      `SELECT * FROM member_billing_cycles WHERE member_id=? AND status='current' ORDER BY start_iso DESC LIMIT 1`,
      [memberId],
    ),
  );
}

/**
 * @param {string} memberId
 * @param {{ limit?: number, offset?: number }} [opts]
 */
export async function listBillingCycles(memberId, opts = {}) {
  const limit = Math.max(1, Math.min(100, Number(opts.limit) || 20));
  const offset = Math.max(0, Number(opts.offset) || 0);
  return getAll(
    `SELECT * FROM member_billing_cycles WHERE member_id=? ORDER BY start_iso DESC LIMIT ? OFFSET ?`,
    [memberId, limit, offset],
  ).map(billingCycleFromRow);
}

/** @param {string} memberId */
export async function getLatestClosedBillingCycle(memberId) {
  return billingCycleFromRow(
    getOne(
      `SELECT * FROM member_billing_cycles WHERE member_id=? AND status='closed' ORDER BY start_iso DESC LIMIT 1`,
      [memberId],
    ),
  );
}

/** @returns {Promise<ConsoleUserRow[]>} */
export async function listConsoleUsers() {
  return getAll('SELECT * FROM console_users ORDER BY created_at ASC').map((r) =>
    /** @type {ConsoleUserRow} */ (rowToConsoleUser(r)),
  );
}

/** @param {string} username */
export async function getConsoleUser(username) {
  return rowToConsoleUser(
    getOne('SELECT * FROM console_users WHERE username = ?', [String(username || '')]),
  );
}

/**
 * 新建控制台用户；用户名冲突时抛错。
 * @param {ConsoleUserRow} user
 */
export async function createConsoleUser(user) {
  const exists = getOne('SELECT 1 AS x FROM console_users WHERE username = ?', [user.username]);
  if (exists) throw new Error('用户名已存在');
  run(
    `INSERT INTO console_users
      (username, password_hash, salt, role, created_at, must_change_password, disabled, pending, alias, guide_completed, guide_seen, password_reset_pending, pending_password_hash, pending_salt)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      user.username,
      user.passwordHash,
      user.salt,
      user.role === 'admin' ? 'admin' : 'user',
      user.createdAt,
      user.mustChangePassword ? 1 : 0,
      user.disabled ? 1 : 0,
      user.pending ? 1 : 0,
      String(user.alias || ''),
      user.guideCompleted ? 1 : 0,
      (user.guideSeen || []).join(','),
      user.passwordResetPending ? 1 : 0,
      String(user.pendingPasswordHash || ''),
      String(user.pendingSalt || ''),
    ],
  );
  // 同步写回遗留 console_admin，避免旧工具只读那张表时丢 admin
  if (user.username === 'admin') {
    run(
      `INSERT INTO console_admin (username, password_hash, salt, created_at, must_change_password)
       VALUES (?,?,?,?,?)
       ON CONFLICT(username) DO UPDATE SET
         password_hash=excluded.password_hash,
         salt=excluded.salt,
         created_at=excluded.created_at,
         must_change_password=excluded.must_change_password`,
      [
        user.username,
        user.passwordHash,
        user.salt,
        user.createdAt,
        user.mustChangePassword ? 1 : 0,
      ],
    );
  }
  await persist();
}

/**
 * @param {ConsoleUserRow} user
 */
export async function saveConsoleUser(user) {
  run(
    `INSERT INTO console_users
      (username, password_hash, salt, role, created_at, must_change_password, disabled, pending, alias, guide_completed, guide_seen, password_reset_pending, pending_password_hash, pending_salt)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(username) DO UPDATE SET
       password_hash=excluded.password_hash,
       salt=excluded.salt,
       role=excluded.role,
       created_at=excluded.created_at,
       must_change_password=excluded.must_change_password,
       disabled=excluded.disabled,
       pending=excluded.pending,
       alias=excluded.alias,
       guide_completed=excluded.guide_completed,
       guide_seen=excluded.guide_seen,
       password_reset_pending=excluded.password_reset_pending,
       pending_password_hash=excluded.pending_password_hash,
       pending_salt=excluded.pending_salt`,
    [
      user.username,
      user.passwordHash,
      user.salt,
      user.role === 'admin' ? 'admin' : 'user',
      user.createdAt,
      user.mustChangePassword ? 1 : 0,
      user.disabled ? 1 : 0,
      user.pending ? 1 : 0,
      String(user.alias || ''),
      user.guideCompleted ? 1 : 0,
      (user.guideSeen || []).join(','),
      user.passwordResetPending ? 1 : 0,
      String(user.pendingPasswordHash || ''),
      String(user.pendingSalt || ''),
    ],
  );
  if (user.username === 'admin') {
    run(
      `INSERT INTO console_admin (username, password_hash, salt, created_at, must_change_password)
       VALUES (?,?,?,?,?)
       ON CONFLICT(username) DO UPDATE SET
         password_hash=excluded.password_hash,
         salt=excluded.salt,
         created_at=excluded.created_at,
         must_change_password=excluded.must_change_password`,
      [
        user.username,
        user.passwordHash,
        user.salt,
        user.createdAt,
        user.mustChangePassword ? 1 : 0,
      ],
    );
  }
  await persist();
}

/** @param {string} username */
export async function deleteConsoleUser(username) {
  const name = String(username || '');
  if (name === 'admin') throw new Error('不能删除 admin');
  const before = getOne('SELECT 1 AS x FROM console_users WHERE username = ?', [name]);
  if (!before) throw new Error('用户不存在');
  run('DELETE FROM console_users WHERE username = ?', [name]);
  await persist();
}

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

/**
 * @param {any} row
 * @returns {SwitchLogRow}
 */
function rowToSwitchLog(row) {
  return {
    id: String(row.id),
    createdAt: String(row.created_at),
    operatorUsername: String(row.operator_username),
    memberId: row.member_id ?? null,
    memberDisplayName: row.member_display_name ?? null,
    memberEmail: row.member_email ?? null,
    memberUserId: row.member_user_id ?? null,
    hostname: row.hostname ?? null,
    clientIp: row.client_ip ?? null,
    usageTotalPercent:
      row.usage_total_percent != null && !Number.isNaN(Number(row.usage_total_percent))
        ? Number(row.usage_total_percent)
        : null,
    status: String(row.status),
    error: row.error ?? null,
    ticketId: row.ticket_id ?? null,
    claimedAt: row.claimed_at ?? null,
    finishedAt: row.finished_at ?? null,
  };
}

/**
 * @param {Omit<SwitchLogRow, 'createdAt'> & { createdAt?: string }} log
 */
export async function insertSwitchLog(log) {
  const createdAt = log.createdAt || new Date().toISOString();
  run(
    `INSERT INTO account_switch_logs
      (id, created_at, operator_username, member_id, member_display_name, member_email,
       member_user_id, hostname, client_ip, usage_total_percent, status, error, ticket_id,
       claimed_at, finished_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      log.id,
      createdAt,
      log.operatorUsername,
      log.memberId ?? null,
      log.memberDisplayName ?? null,
      log.memberEmail ?? null,
      log.memberUserId ?? null,
      log.hostname ?? null,
      log.clientIp ?? null,
      log.usageTotalPercent ?? null,
      log.status,
      log.error ?? null,
      log.ticketId ?? null,
      log.claimedAt ?? null,
      log.finishedAt ?? null,
    ],
  );
  await persist();
  return rowToSwitchLog(
    getOne('SELECT * FROM account_switch_logs WHERE id = ?', [log.id]),
  );
}

/**
 * @param {string} id
 * @param {Partial<Pick<SwitchLogRow, 'status' | 'error' | 'hostname' | 'claimedAt' | 'finishedAt'>>} patch
 */
export async function updateSwitchLog(id, patch) {
  const before = getOne('SELECT * FROM account_switch_logs WHERE id = ?', [id]);
  if (!before) throw new Error('切换记录不存在');
  run(
    `UPDATE account_switch_logs SET
      status=?,
      error=?,
      hostname=?,
      claimed_at=?,
      finished_at=?
     WHERE id=?`,
    [
      patch.status ?? before.status,
      patch.error !== undefined ? patch.error : before.error,
      patch.hostname !== undefined ? patch.hostname : before.hostname,
      patch.claimedAt !== undefined ? patch.claimedAt : before.claimed_at,
      patch.finishedAt !== undefined ? patch.finishedAt : before.finished_at,
      id,
    ],
  );
  await persist();
  return rowToSwitchLog(getOne('SELECT * FROM account_switch_logs WHERE id = ?', [id]));
}

/** 管理员删除某账号某台设备的近期使用记录（上报 + 切换），让它不再占设备名额。 */
export async function deleteHostActivitySince(memberId, hostname, sinceIso) {
  run(
    'DELETE FROM account_switch_logs WHERE member_id = ? AND lower(hostname) = lower(?) AND created_at >= ?',
    [memberId, hostname, sinceIso],
  );
  await persist();
  await sideApi().deleteReportEventsForHost(memberId, hostname, sinceIso);
}

/**
 * @param {{ limit?: number, offset?: number, search?: object }} [opts]
 */
export async function listSwitchLogs(opts = {}) {
  const limit = Math.min(500, Math.max(1, Number(opts.limit) || 100));
  const offset = Math.max(0, Number(opts.offset) || 0);
  const params = [];
  const where = sqliteTextSearch(
    opts.search,
    ['operator_username', 'hostname', 'member_display_name', 'member_email', 'client_ip'],
    params,
  );
  return getAll(
    `SELECT * FROM account_switch_logs${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  ).map(rowToSwitchLog);
}

/** 日志页分页要切换记录总数。 @param {object} [search] */
export async function countSwitchLogs(search = null) {
  const params = [];
  const where = sqliteTextSearch(
    search,
    ['operator_username', 'hostname', 'member_display_name', 'member_email', 'client_ip'],
    params,
  );
  return Number(getOne(`SELECT COUNT(*) AS n FROM account_switch_logs${where}`, params)?.n) || 0;
}

/**
 * 分页后本页看不到更新的切换，要单独找出同账号下一次切入。
 * @param {string} memberId
 * @param {string} afterIso
 */
export async function findNextSwitchLog(memberId, afterIso) {
  const row = getOne(
    `SELECT * FROM account_switch_logs
     WHERE member_id = ? AND created_at > ? AND usage_total_percent IS NOT NULL
     ORDER BY created_at ASC LIMIT 1`,
    [memberId, afterIso],
  );
  return row ? rowToSwitchLog(row) : null;
}

/** @param {string} id */
export async function getSwitchLog(id) {
  const row = getOne('SELECT * FROM account_switch_logs WHERE id = ?', [id]);
  return row ? rowToSwitchLog(row) : null;
}
