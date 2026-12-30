/**
 * PostgreSQL 存储：名册 + Token/用量列 + 控制台 admin，与 SQLite 字段对齐。
 */

import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { maskToken, sessionFromCookie, tokenExpiresAtIso } from './auth.js';
import { getDatabaseUrl } from './config.js';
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
  usageEventFromStoreRow,
  usageEventsRangeStartMs,
  usageRangeSummaryFromSql,
} from './usage-events.js';
import { createSideDataApi, pgTextSearch } from './store-side-data.js';

const { Pool } = pg;

/** @type {ReturnType<typeof createSideDataApi> | null} */
let side = null;

/** @type {import('pg').Pool | null} */
let pool = null;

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
 * 解析按日额度% JSON；坏数据当空数组。
 * @param {unknown} raw
 */
function parseUsagePercentHistory(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * @param {any} row
 * @returns {Member}
 */
function rowToMember(row) {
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
    tokenExpiresAt: row.token_expires_at
      ? new Date(row.token_expires_at).toISOString()
      : tokenExpiresAtIso(row.cookie_value),
    planName: row.plan_name ?? null,
    membershipType: row.membership_type ?? null,
    totalPercentUsed: row.total_percent_used != null ? Number(row.total_percent_used) : null,
    spendToday: row.spend_today != null ? Number(row.spend_today) : null,
    spendYesterday: row.spend_yesterday != null ? Number(row.spend_yesterday) : null,
    spendLast30: row.spend_last30 != null ? Number(row.spend_last30) : null,
    hardLimit: row.hard_limit != null ? Number(row.hard_limit) : null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    lastSnapshot: row.last_snapshot ?? null,
    lastError: row.last_error ?? null,
    lastSyncedAt: row.last_synced_at ? new Date(row.last_synced_at).toISOString() : null,
    prevCookieValue: row.prev_cookie_value ?? null,
    prevEmail: row.prev_email ?? null,
    prevRefreshToken: row.prev_refresh_token ?? null,
    eventsSyncedAt: row.events_synced_at ? new Date(row.events_synced_at).toISOString() : null,
    usagePercentHistory: parseUsagePercentHistory(row.usage_percent_history),
    prevCycleSummary: row.prev_cycle_summary ?? null,
  };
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

function db() {
  if (!pool) throw new Error('PostgreSQL 未初始化');
  return pool;
}

/** 建连并确保表与 Token/用量列存在。 */
export async function init() {
  const url = getDatabaseUrl();
  if (!url) throw new Error('已选择 postgres 存储，但未配置 DATABASE_URL / databaseUrl');
  pool = new Pool({ connectionString: url });
  await db().query(`
    CREATE TABLE IF NOT EXISTS members (
      id UUID PRIMARY KEY,
      display_name TEXT NOT NULL,
      cookie_value TEXT NOT NULL,
      user_id TEXT NOT NULL UNIQUE,
      email TEXT,
      hostname TEXT,
      token_expires_at TIMESTAMPTZ,
      plan_name TEXT,
      membership_type TEXT,
      total_percent_used DOUBLE PRECISION,
      spend_today DOUBLE PRECISION,
      spend_yesterday DOUBLE PRECISION,
      spend_last30 DOUBLE PRECISION,
      hard_limit DOUBLE PRECISION,
      usage_percent_history JSONB,
      created_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL,
      last_snapshot JSONB,
      last_error TEXT,
      last_synced_at TIMESTAMPTZ
    )
  `);
  // 旧库补列，与新建表字段对齐。
  await db().query(`
    ALTER TABLE members
      ADD COLUMN IF NOT EXISTS hostname TEXT,
      ADD COLUMN IF NOT EXISTS token_expires_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS plan_name TEXT,
      ADD COLUMN IF NOT EXISTS membership_type TEXT,
      ADD COLUMN IF NOT EXISTS total_percent_used DOUBLE PRECISION,
      ADD COLUMN IF NOT EXISTS spend_today DOUBLE PRECISION,
      ADD COLUMN IF NOT EXISTS spend_yesterday DOUBLE PRECISION,
      ADD COLUMN IF NOT EXISTS spend_last30 DOUBLE PRECISION,
      ADD COLUMN IF NOT EXISTS hard_limit DOUBLE PRECISION,
      ADD COLUMN IF NOT EXISTS usage_percent_history JSONB,
      ADD COLUMN IF NOT EXISTS events_synced_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS events_catchup_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS prev_cycle_summary JSONB,
      ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'report',
      ADD COLUMN IF NOT EXISTS prev_cookie_value TEXT,
      ADD COLUMN IF NOT EXISTS prev_email TEXT,
      ADD COLUMN IF NOT EXISTS skip_expiring BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS refresh_token TEXT,
      ADD COLUMN IF NOT EXISTS prev_refresh_token TEXT,
      ADD COLUMN IF NOT EXISTS added_by TEXT,
      ADD COLUMN IF NOT EXISTS assigned_users TEXT
  `);
  await db().query(`
    CREATE TABLE IF NOT EXISTS usage_events (
      member_id TEXT NOT NULL,
      event_id TEXT NOT NULL,
      ts_ms BIGINT NOT NULL,
      model TEXT,
      kind TEXT,
      kind_label TEXT,
      is_token_based BOOLEAN NOT NULL DEFAULT FALSE,
      charged_cents INTEGER,
      token_cents INTEGER,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      cache_read_tokens INTEGER NOT NULL DEFAULT 0,
      cache_write_tokens INTEGER NOT NULL DEFAULT 0,
      total_tokens INTEGER NOT NULL DEFAULT 0,
      cost_label TEXT,
      synced_at TIMESTAMPTZ,
      PRIMARY KEY (member_id, event_id)
    )
  `);
  await db().query(
    `CREATE INDEX IF NOT EXISTS idx_usage_events_member_ts ON usage_events (member_id, ts_ms DESC)`,
  );
  await db().query(
    `CREATE INDEX IF NOT EXISTS idx_usage_events_member_model_ts ON usage_events (member_id, model, ts_ms DESC)`,
  );
  // 今日模型排行按全表时间窗扫，没有单列 ts_ms 会走偏大的顺序扫。
  await db().query(`CREATE INDEX IF NOT EXISTS idx_usage_events_ts ON usage_events (ts_ms)`);
  await db().query(`
    CREATE TABLE IF NOT EXISTS member_billing_cycles (
      member_id TEXT NOT NULL,
      start_iso TEXT NOT NULL,
      end_iso TEXT NOT NULL,
      cycle_kind TEXT NOT NULL,
      plan_name TEXT,
      membership_type TEXT,
      source TEXT NOT NULL DEFAULT 'billing',
      status TEXT NOT NULL,
      total_pct DOUBLE PRECISION,
      auto_pct DOUBLE PRECISION,
      api_pct DOUBLE PRECISION,
      peak_total DOUBLE PRECISION,
      exhausted_date TEXT,
      days_to_exhaust INTEGER,
      totals JSONB,
      models JSONB,
      closed_at TIMESTAMPTZ,
      stored_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL,
      PRIMARY KEY (member_id, start_iso)
    )
  `);
  await db().query(
    `CREATE INDEX IF NOT EXISTS idx_billing_cycles_member_start ON member_billing_cycles (member_id, start_iso DESC)`,
  );
  await db().query(`
    CREATE TABLE IF NOT EXISTS console_admin (
      username TEXT PRIMARY KEY,
      password_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL,
      must_change_password BOOLEAN NOT NULL DEFAULT TRUE
    )
  `);
  await db().query(`
    CREATE TABLE IF NOT EXISTS console_users (
      username TEXT PRIMARY KEY,
      password_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      created_at TIMESTAMPTZ NOT NULL,
      must_change_password BOOLEAN NOT NULL DEFAULT TRUE,
      disabled BOOLEAN NOT NULL DEFAULT FALSE,
      pending BOOLEAN NOT NULL DEFAULT FALSE,
      alias TEXT NOT NULL DEFAULT '',
      guide_completed BOOLEAN NOT NULL DEFAULT FALSE,
      guide_seen TEXT NOT NULL DEFAULT '',
      password_reset_pending BOOLEAN NOT NULL DEFAULT FALSE,
      pending_password_hash TEXT NOT NULL DEFAULT '',
      pending_salt TEXT NOT NULL DEFAULT ''
    )
  `);
  await db().query(`
    ALTER TABLE console_users
      ADD COLUMN IF NOT EXISTS pending BOOLEAN NOT NULL DEFAULT FALSE
  `);
  await db().query(`
    ALTER TABLE console_users
      ADD COLUMN IF NOT EXISTS alias TEXT NOT NULL DEFAULT ''
  `);
  await db().query(`
    ALTER TABLE console_users
      ADD COLUMN IF NOT EXISTS guide_completed BOOLEAN NOT NULL DEFAULT FALSE
  `);
  await db().query(`
    ALTER TABLE console_users
      ADD COLUMN IF NOT EXISTS guide_seen TEXT NOT NULL DEFAULT ''
  `);
  await db().query(`
    ALTER TABLE console_users
      ADD COLUMN IF NOT EXISTS password_reset_pending BOOLEAN NOT NULL DEFAULT FALSE
  `);
  await db().query(`
    ALTER TABLE console_users
      ADD COLUMN IF NOT EXISTS pending_password_hash TEXT NOT NULL DEFAULT ''
  `);
  await db().query(`
    ALTER TABLE console_users
      ADD COLUMN IF NOT EXISTS pending_salt TEXT NOT NULL DEFAULT ''
  `);
  await db().query(`
    CREATE TABLE IF NOT EXISTS account_switch_logs (
      id UUID PRIMARY KEY,
      created_at TIMESTAMPTZ NOT NULL,
      operator_username TEXT NOT NULL,
      member_id TEXT,
      member_display_name TEXT,
      member_email TEXT,
      member_user_id TEXT,
      hostname TEXT,
      client_ip TEXT,
      usage_total_percent DOUBLE PRECISION,
      status TEXT NOT NULL,
      error TEXT,
      ticket_id TEXT,
      claimed_at TIMESTAMPTZ,
      finished_at TIMESTAMPTZ
    )
  `);
  await db().query(`
    ALTER TABLE account_switch_logs
      ADD COLUMN IF NOT EXISTS client_ip TEXT,
      ADD COLUMN IF NOT EXISTS usage_total_percent DOUBLE PRECISION
  `);
  await db().query(`
    CREATE TABLE IF NOT EXISTS account_presence (
      hostname_key TEXT PRIMARY KEY,
      hostname TEXT NOT NULL,
      member_id TEXT NOT NULL,
      member_display_name TEXT,
      username TEXT,
      label TEXT NOT NULL,
      last_seen_at TIMESTAMPTZ NOT NULL
    )
  `);
  await migrateConsoleAdminToUsers();
  side = createSideDataApi({
    kind: 'pg',
    query: (sql, params) => db().query(sql, params),
  });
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
  const { rows } = await db().query('SELECT * FROM account_presence');
  /** @type {Record<string, any>} */
  const map = {};
  for (const row of rows) {
    const key = String(row.hostname_key || '').trim().toLowerCase();
    if (!key) continue;
    map[key] = {
      memberId: String(row.member_id),
      memberDisplayName: row.member_display_name ?? null,
      hostname: String(row.hostname || key),
      username: row.username ?? null,
      label: String(row.label || row.hostname || key),
      lastSeenAt: new Date(row.last_seen_at).toISOString(),
    };
  }
  return map;
}

/**
 * @param {Record<string, any>} map
 */
export async function saveAccountPresenceMap(map) {
  const client = await db().connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM account_presence');
    for (const [key, row] of Object.entries(map || {})) {
      const hostnameKey = String(key || '').trim().toLowerCase();
      if (!hostnameKey || !row?.memberId) continue;
      await client.query(
        `INSERT INTO account_presence
          (hostname_key, hostname, member_id, member_display_name, username, label, last_seen_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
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
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

/**
 * 按主机写入一行席位，不碰其它主机，避免本机+生产共用库时整表互踩。
 * @param {string} key
 * @param {any} row
 */
export async function upsertAccountPresence(key, row) {
  const hostnameKey = String(key || '').trim().toLowerCase();
  if (!hostnameKey || !row?.memberId) return;
  await db().query(
    `INSERT INTO account_presence
      (hostname_key, hostname, member_id, member_display_name, username, label, last_seen_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (hostname_key) DO UPDATE SET
       hostname = EXCLUDED.hostname,
       member_id = EXCLUDED.member_id,
       member_display_name = EXCLUDED.member_display_name,
       username = EXCLUDED.username,
       label = EXCLUDED.label,
       last_seen_at = EXCLUDED.last_seen_at`,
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

/** @param {string} key */
export async function deleteAccountPresence(key) {
  const hostnameKey = String(key || '').trim().toLowerCase();
  if (!hostnameKey) return;
  await db().query('DELETE FROM account_presence WHERE hostname_key = $1', [hostnameKey]);
}

/** @param {string} memberId */
export async function deleteAccountPresenceByMember(memberId) {
  const id = String(memberId || '').trim();
  if (!id) return;
  await db().query('DELETE FROM account_presence WHERE member_id = $1', [id]);
}

/** 把遗留 console_admin 迁入 console_users。 */
async function migrateConsoleAdminToUsers() {
  const { rows: existing } = await db().query('SELECT 1 AS x FROM console_users LIMIT 1');
  if (existing.length) return;
  const { rows } = await db().query('SELECT * FROM console_admin WHERE username = $1', ['admin']);
  const row = rows[0];
  if (!row) return;
  await db().query(
    `INSERT INTO console_users
      (username, password_hash, salt, role, created_at, must_change_password, disabled, pending)
     VALUES ($1,$2,$3,'admin',$4,$5,FALSE,FALSE)`,
    [
      String(row.username || 'admin'),
      String(row.password_hash),
      String(row.salt),
      new Date(row.created_at).toISOString(),
      Boolean(row.must_change_password),
    ],
  );
}

/** 热切换存储前释放连接池。 */
export async function close() {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

export async function listMembers() {
  const { rows } = await db().query('SELECT * FROM members ORDER BY created_at ASC');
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

  const exists = await db().query('SELECT id, archived FROM members WHERE user_id = $1', [
    session.userId,
  ]);
  if (exists.rowCount) {
    // 归档号重新录入视为恢复，避免再占一条重复名册
    if (exists.rows[0].archived) {
      await updateMember(String(exists.rows[0].id), {
        displayName,
        sessionToken: input.sessionToken,
        refreshToken: input.refreshToken,
      });
      return setMemberArchived(String(exists.rows[0].id), false);
    }
    throw new Error(`该账号已在名册中（${session.userId}）`);
  }

  const now = new Date().toISOString();
  const id = randomUUID();
  const hostname = input.hostname ? String(input.hostname).trim() : null;
  const addedBy = input.addedBy ? String(input.addedBy).trim() : null;
  await db().query(
    `INSERT INTO members
      (id, display_name, cookie_value, refresh_token, user_id, hostname, source, token_expires_at,
       created_at, updated_at, last_snapshot, last_error, last_synced_at, added_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,NULL,NULL,NULL,$10)`,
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
      addedBy,
    ],
  );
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
    const clash = await db().query(
      'SELECT 1 FROM members WHERE user_id = $1 AND id <> $2',
      [session.userId, id],
    );
    if (clash.rowCount) throw new Error('该账号已绑定其他成员');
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
  const promoteManual = Boolean(patch.sessionToken != null && String(patch.sessionToken).trim());
  if (promoteManual) {
    // 新票已写入，旧会话错误不能再挡展示和自动刷新
    await db().query(
      `UPDATE members SET display_name=$1, cookie_value=$2, refresh_token=$3, user_id=$4, hostname=$5, token_expires_at=$6, source=$7, skip_expiring=$8, last_error=NULL, updated_at=$9 WHERE id=$10`,
      [
        displayName,
        cookieValue,
        refreshToken,
        userId,
        hostname,
        tokenExpiresAt,
        MEMBER_SOURCE_MANUAL,
        skipExpiring,
        now,
        id,
      ],
    );
  } else {
    await db().query(
      `UPDATE members SET display_name=$1, cookie_value=$2, refresh_token=$3, user_id=$4, hostname=$5, token_expires_at=$6, skip_expiring=$7, updated_at=$8 WHERE id=$9`,
      [displayName, cookieValue, refreshToken, userId, hostname, tokenExpiresAt, skipExpiring, now, id],
    );
  }
  const next = await getMemberInternal(id);
  return toPublicMember(/** @type {Member} */ (next));
}

/** 只补空的录入人，已有值不改。 */
export async function fillMemberAddedBy(id, addedBy) {
  const name = String(addedBy || '').trim();
  if (!name) return false;
  const res = await db().query(
    `UPDATE members SET added_by = $1 WHERE id = $2 AND (added_by IS NULL OR added_by = '')`,
    [name, id],
  );
  return Boolean(res.rowCount);
}

/** 整体覆盖指定使用人；空数组即取消指定。 @param {string} id @param {string[]} usernames */
export async function setMemberAssignedUsers(id, usernames) {
  const res = await db().query('UPDATE members SET assigned_users = $1 WHERE id = $2', [
    JSON.stringify(usernames),
    id,
  ]);
  if (!res.rowCount) throw new Error('成员不存在');
}

/** @param {string} id @param {boolean} archived */
export async function setMemberArchived(id, archived) {
  const res = await db().query(
    'UPDATE members SET archived = $1, updated_at = $2 WHERE id = $3',
    [Boolean(archived), new Date().toISOString(), id],
  );
  if (!res.rowCount) throw new Error('成员不存在');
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
    await db().query(
      'UPDATE members SET last_error = $1, last_synced_at = $2, updated_at = $2 WHERE id = $3',
      [result.error, now, id],
    );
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
    await db().query(
      `UPDATE members SET plan_name = $1, membership_type = $2, last_snapshot = $3::jsonb,
        last_error = NULL, last_synced_at = $4, updated_at = $4 WHERE id = $5`,
      [
        result.planName ?? member.planName ?? null,
        result.membershipType ?? member.membershipType ?? null,
        snapshot ? JSON.stringify(snapshot) : member.lastSnapshot ? JSON.stringify(member.lastSnapshot) : null,
        now,
        id,
      ],
    );
  }
  const next = await getMemberInternal(id);
  return next ? toPublicMember(next) : undefined;
}

/** @param {string} id */
export async function deleteMember(id) {
  await db().query('DELETE FROM usage_events WHERE member_id = $1', [id]);
  await db().query('DELETE FROM member_billing_cycles WHERE member_id = $1', [id]);
  await sideApi().deleteMemberSessions(id);
  const res = await db().query('DELETE FROM members WHERE id = $1', [id]);
  if (!res.rowCount) throw new Error('成员不存在');
}

/**
 * @param {string} memberId
 * @param {any[]} events
 * @returns {Promise<{ upserted: number }>}
 */
export async function upsertUsageEvents(memberId, events) {
  if (!memberId) return { upserted: 0 };
  const syncedAt = new Date().toISOString();
  const normalized = dedupeNormalizedUsageEvents(events, syncedAt);
  const client = await db().connect();
  try {
    await client.query('BEGIN');
    // 每条事件原先各发一次 SQL；按 500 条合并，避免大周期同步产生数百次往返。
    for (let offset = 0; offset < normalized.length; offset += 500) {
      const batch = normalized.slice(offset, offset + 500);
      const values = [];
      const rows = batch.map((e, rowIndex) => {
        const start = rowIndex * 16;
        values.push(
          memberId,
          e.eventId,
          e.tsMs,
          e.model,
          e.kind,
          e.kindLabel,
          e.isTokenBased,
          e.chargedCents,
          e.tokenCents,
          e.inputTokens,
          e.outputTokens,
          e.cacheReadTokens,
          e.cacheWriteTokens,
          e.totalTokens,
          e.costLabel,
          e.syncedAt,
        );
        return `(${Array.from({ length: 16 }, (_, i) => `$${start + i + 1}`).join(',')})`;
      });
      await client.query(
        `INSERT INTO usage_events (
          member_id, event_id, ts_ms, model, kind, kind_label, is_token_based,
          charged_cents, token_cents, input_tokens, output_tokens,
          cache_read_tokens, cache_write_tokens, total_tokens, cost_label, synced_at
        ) VALUES ${rows.join(',')}
        ON CONFLICT (member_id, event_id) DO UPDATE SET
          ts_ms=EXCLUDED.ts_ms,
          model=EXCLUDED.model,
          kind=EXCLUDED.kind,
          kind_label=EXCLUDED.kind_label,
          is_token_based=EXCLUDED.is_token_based,
          charged_cents=EXCLUDED.charged_cents,
          token_cents=EXCLUDED.token_cents,
          input_tokens=EXCLUDED.input_tokens,
          output_tokens=EXCLUDED.output_tokens,
          cache_read_tokens=EXCLUDED.cache_read_tokens,
          cache_write_tokens=EXCLUDED.cache_write_tokens,
          total_tokens=EXCLUDED.total_tokens,
          cost_label=EXCLUDED.cost_label,
          synced_at=EXCLUDED.synced_at`,
        values,
      );
    }
    const cutoff = Date.now() - USAGE_EVENTS_RETENTION_DAYS * 86400000;
    await client.query('DELETE FROM usage_events WHERE member_id = $1 AND ts_ms < $2', [
      memberId,
      cutoff,
    ]);
    // 清掉与真实 UUID 同指纹的伪 id 行（多面板 / legacy+v2 双写）
    await client.query(
      `DELETE FROM usage_events a
       USING usage_events b
       WHERE a.member_id = $1
         AND b.member_id = $1
         AND a.ts_ms = b.ts_ms
         AND a.model = b.model
         AND a.total_tokens = b.total_tokens
         AND a.event_id ~ '^[0-9]{10,}-'
         AND b.event_id !~ '^[0-9]{10,}-'`,
      [memberId],
    );
    await client.query(
      'UPDATE members SET events_synced_at=$1, updated_at=$1 WHERE id=$2',
      [syncedAt, memberId],
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  return { upserted: normalized.length };
}

/**
 * @param {string} memberId
 * @returns {Promise<number | null>}
 */
export async function getUsageEventsWatermark(memberId) {
  const { rows } = await db().query(
    'SELECT MAX(ts_ms) AS m FROM usage_events WHERE member_id = $1',
    [memberId],
  );
  const m = rows[0]?.m;
  return m != null && Number.isFinite(Number(m)) && Number(m) > 0 ? Number(m) : null;
}

/**
 * @param {string} memberId
 * @returns {Promise<{ count: number, syncedAt: string | null }>}
 */
export async function getUsageEventsMeta(memberId) {
  const { rows: countRows } = await db().query(
    'SELECT COUNT(*)::int AS c FROM usage_events WHERE member_id = $1',
    [memberId],
  );
  const { rows: memberRows } = await db().query(
    'SELECT events_synced_at, events_catchup_at FROM members WHERE id = $1',
    [memberId],
  );
  const synced = memberRows[0]?.events_synced_at;
  const catchup = memberRows[0]?.events_catchup_at;
  return {
    count: Number(countRows[0]?.c) || 0,
    syncedAt: synced ? new Date(synced).toISOString() : null,
    catchupAt: catchup ? new Date(catchup).toISOString() : null,
  };
}

/**
 * 记下 30 日补拉完成时间，避免每次刷新都重扫。
 * @param {string} memberId
 */
export async function markUsageEventsCatchup(memberId) {
  if (!memberId) return;
  await db().query('UPDATE members SET events_catchup_at = $1 WHERE id = $2', [
    new Date().toISOString(),
    memberId,
  ]);
}

/**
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
  let where = 'member_id = $1 AND ts_ms >= $2';
  if (model) {
    whereParams.push(model);
    where += ` AND model = $${whereParams.length}`;
  }

  const { rows: totalRows } = await db().query(
    `SELECT COUNT(*)::int AS c FROM usage_events WHERE ${where}`,
    whereParams,
  );
  const total = Number(totalRows[0]?.c) || 0;
  const { rows: sumRows } = await db().query(
    `SELECT COALESCE(SUM(total_tokens), 0)::bigint AS s FROM usage_events WHERE ${where}`,
    whereParams,
  );
  const totalTokens = Number(sumRows[0]?.s) || 0;
  const offset = (page - 1) * pageSize;
  const { rows } = await db().query(
    `SELECT * FROM usage_events WHERE ${where} ORDER BY ts_ms DESC LIMIT $${whereParams.length + 1} OFFSET $${whereParams.length + 2}`,
    [...whereParams, pageSize, offset],
  );
  const { rows: modelRows } = await db().query(
    `SELECT DISTINCT model FROM usage_events
     WHERE member_id = $1 AND ts_ms >= $2 AND model IS NOT NULL AND model <> ''
     ORDER BY model ASC`,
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
  const { rows } = await db().query(
    'SELECT * FROM usage_events WHERE member_id = $1 AND ts_ms >= $2 AND ts_ms < $3 ORDER BY ts_ms ASC',
    [memberId, startMs, endMs],
  );
  return rows.map(usageEventFromStoreRow);
}

/**
 * 窗口内事件库内汇总，避免列表/回填把整窗行拉进进程。
 * @param {string} memberId
 * @param {number} startMs
 * @param {number} endMs
 */
export async function summarizeUsageEventsInRange(memberId, startMs, endMs) {
  if (!memberId) return emptyUsageRangeSummary();
  const { rows } = await db().query(
    `SELECT COUNT(*)::int AS request_count,
            COALESCE(SUM(${SQL_EVENT_BILLED_CENTS}), 0)::bigint AS billed_cents,
            COALESCE(SUM(CASE WHEN token_cents IS NOT NULL THEN token_cents ELSE 0 END), 0)::bigint AS token_value_cents,
            COALESCE(SUM(input_tokens), 0)::bigint AS input_tokens,
            COALESCE(SUM(output_tokens), 0)::bigint AS output_tokens,
            COALESCE(SUM(cache_read_tokens), 0)::bigint AS cache_read_tokens,
            COALESCE(SUM(cache_write_tokens), 0)::bigint AS cache_write_tokens,
            COALESCE(SUM(${SQL_EVENT_TOKEN_PARTS}), 0)::bigint AS spend_tokens
     FROM usage_events
     WHERE member_id = $1 AND ts_ms >= $2 AND ts_ms < $3`,
    [memberId, startMs, endMs],
  );
  const { rows: modelRows } = await db().query(
    `SELECT COALESCE(NULLIF(model, ''), 'unknown') AS model,
            COALESCE(SUM(${SQL_EVENT_MODEL_TOKENS}), 0)::bigint AS tokens
     FROM usage_events
     WHERE member_id = $1 AND ts_ms >= $2 AND ts_ms < $3
     GROUP BY 1
     HAVING COALESCE(SUM(${SQL_EVENT_MODEL_TOKENS}), 0) > 0
     ORDER BY tokens DESC, model ASC`,
    [memberId, startMs, endMs],
  );
  return usageRangeSummaryFromSql(rows[0] || {}, modelRows);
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
  const { rows: dayRows } = await db().query(
    `SELECT FLOOR((ts_ms - $2)::numeric / 86400000)::int AS day_offset,
            COALESCE(SUM(${SQL_EVENT_BILLED_CENTS}), 0)::bigint AS billed_cents,
            COALESCE(SUM(${SQL_EVENT_TOKEN_PARTS}), 0)::bigint AS tokens,
            COUNT(*)::int AS requests
     FROM usage_events
     WHERE member_id = $1 AND ts_ms >= $2 AND ts_ms < $3
     GROUP BY 1
     ORDER BY 1 ASC`,
    [memberId, last30Start, endMs],
  );
  const { rows: todayModelRows } = await db().query(
    `SELECT COALESCE(NULLIF(model, ''), 'unknown') AS model,
            COALESCE(SUM(${SQL_EVENT_MODEL_TOKENS}), 0)::bigint AS tokens
     FROM usage_events
     WHERE member_id = $1 AND ts_ms >= $2 AND ts_ms < $3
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
  const { rows } = await db().query(
    `SELECT FLOOR((ts_ms - $2)::numeric / 3600000)::int AS hour_offset,
            COALESCE(SUM(${SQL_EVENT_TOKEN_PARTS}), 0)::bigint AS tokens,
            COUNT(*)::int AS requests
     FROM usage_events
     WHERE member_id = $1 AND ts_ms >= $2 AND ts_ms < $3
     GROUP BY 1
     ORDER BY 1 ASC`,
    [memberId, startMs, endMs],
  );
  return rows;
}

/** 报表排除名单拼成 NOT IN；空名单不加条件。 */
function usageExcludeSql(excludeMemberIds, params) {
  const excl = [...new Set((excludeMemberIds || []).map(String).filter(Boolean))];
  if (!excl.length) return '';
  const start = params.length + 1;
  params.push(...excl);
  return `AND member_id NOT IN (${excl.map((_, i) => `$${start + i}`).join(',')})`;
}

/**
 * 全团队窗口汇总，口径与单账号 summarizeUsageEventsInRange 相同。
 * @param {number} startMs
 * @param {number} endMs
 * @param {string[]} [excludeMemberIds]
 */
export async function summarizeTeamUsageEventsInRange(startMs, endMs, excludeMemberIds = []) {
  const params = [startMs, endMs];
  const notIn = usageExcludeSql(excludeMemberIds, params);
  const { rows } = await db().query(
    `SELECT COUNT(*)::int AS request_count,
            COUNT(DISTINCT member_id)::int AS accounts,
            COALESCE(SUM(${SQL_EVENT_BILLED_CENTS}), 0)::bigint AS billed_cents,
            COALESCE(SUM(CASE WHEN token_cents IS NOT NULL THEN token_cents ELSE 0 END), 0)::bigint AS token_value_cents,
            COALESCE(SUM(input_tokens), 0)::bigint AS input_tokens,
            COALESCE(SUM(output_tokens), 0)::bigint AS output_tokens,
            COALESCE(SUM(cache_read_tokens), 0)::bigint AS cache_read_tokens,
            COALESCE(SUM(cache_write_tokens), 0)::bigint AS cache_write_tokens,
            COALESCE(SUM(${SQL_EVENT_TOKEN_PARTS}), 0)::bigint AS spend_tokens
     FROM usage_events
     WHERE ts_ms >= $1 AND ts_ms < $2
       ${notIn}`,
    params,
  );
  const modelParams = [startMs, endMs];
  const modelNotIn = usageExcludeSql(excludeMemberIds, modelParams);
  const { rows: modelRows } = await db().query(
    `SELECT COALESCE(NULLIF(model, ''), 'unknown') AS model,
            COALESCE(SUM(${SQL_EVENT_MODEL_TOKENS}), 0)::bigint AS tokens
     FROM usage_events
     WHERE ts_ms >= $1 AND ts_ms < $2
       ${modelNotIn}
     GROUP BY 1
     HAVING COALESCE(SUM(${SQL_EVENT_MODEL_TOKENS}), 0) > 0
     ORDER BY tokens DESC, model ASC`,
    modelParams,
  );
  return {
    ...usageRangeSummaryFromSql(rows[0] || {}, modelRows),
    accounts: Number(rows[0]?.accounts) || 0,
  };
}

/**
 * 全团队按小时汇总 tokens / 次数，小时从 startMs 起算。
 * @param {number} startMs
 * @param {number} endMs
 * @param {string[]} [excludeMemberIds]
 */
export async function aggregateTeamUsageHoursInRange(startMs, endMs, excludeMemberIds = []) {
  const params = [startMs, endMs];
  const notIn = usageExcludeSql(excludeMemberIds, params);
  const { rows } = await db().query(
    `SELECT FLOOR((ts_ms - $1)::numeric / 3600000)::int AS hour_offset,
            COALESCE(SUM(${SQL_EVENT_TOKEN_PARTS}), 0)::bigint AS tokens,
            COUNT(*)::int AS requests
     FROM usage_events
     WHERE ts_ms >= $1 AND ts_ms < $2
       ${notIn}
     GROUP BY 1
     ORDER BY 1 ASC`,
    params,
  );
  return rows;
}

/**
 * 全团队按模型汇总 tokens（今日排行等报表用，直接读落库事件）。
 * @param {number} startMs
 * @param {number} endMs
 * @param {string[]} [excludeMemberIds] 报表排除 Free 等
 * @returns {Promise<Array<{ model: string, tokens: number, accounts: number, requests: number }>>}
 */
export async function aggregateUsageModelsInRange(startMs, endMs, excludeMemberIds = []) {
  const excl = [...new Set((excludeMemberIds || []).map(String).filter(Boolean))];
  const params = [startMs, endMs];
  let notIn = '';
  if (excl.length) {
    const start = params.length + 1;
    notIn = `AND member_id NOT IN (${excl.map((_, i) => `$${start + i}`).join(',')})`;
    params.push(...excl);
  }
  const { rows } = await db().query(
    `SELECT model,
            COALESCE(SUM(total_tokens), 0)::bigint AS tokens,
            COUNT(DISTINCT member_id)::int AS accounts,
            COUNT(*)::int AS requests
     FROM usage_events
     WHERE ts_ms >= $1 AND ts_ms < $2
       AND model IS NOT NULL AND model <> ''
       AND total_tokens > 0
       ${notIn}
     GROUP BY model
     ORDER BY tokens DESC, model ASC`,
    params,
  );
  return rows.map((r) => ({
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
  const { rows } = await db().query(
    `SELECT member_id, MAX(ts_ms) AS last_ms FROM usage_events
     WHERE ts_ms >= $1 AND model LIKE 'grok-bot%'
     GROUP BY member_id`,
    [sinceMs],
  );
  return rows.map((r) => ({ memberId: String(r.member_id), lastMs: Number(r.last_ms) || 0 }));
}

/**
 * 某模型在时间窗内各账号 tokens（模型下钻）。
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
  const params = [startMs, endMs, name];
  let notIn = '';
  if (excl.length) {
    const start = params.length + 1;
    notIn = `AND member_id NOT IN (${excl.map((_, i) => `$${start + i}`).join(',')})`;
    params.push(...excl);
  }
  const { rows } = await db().query(
    `SELECT member_id,
            COALESCE(SUM(total_tokens), 0)::bigint AS tokens,
            COUNT(*)::int AS requests
     FROM usage_events
     WHERE ts_ms >= $1 AND ts_ms < $2 AND model = $3 AND total_tokens > 0
       ${notIn}
     GROUP BY member_id
     ORDER BY tokens DESC`,
    params,
  );
  return rows.map((r) => ({
    memberId: String(r.member_id),
    tokens: Number(r.tokens) || 0,
    requests: Number(r.requests) || 0,
  }));
}

/** @param {string} id */
export async function getMemberInternal(id) {
  const { rows } = await db().query('SELECT * FROM members WHERE id = $1', [id]);
  return rows[0] ? rowToMember(rows[0]) : null;
}

/** @param {string} userId */
export async function findMemberByUserId(userId) {
  const uid = String(userId || '').trim();
  if (!uid) return null;
  const { rows } = await db().query('SELECT * FROM members WHERE user_id = $1', [uid]);
  return rows[0] ? rowToMember(rows[0]) : null;
}

export async function getAllMembersInternal() {
  const { rows } = await db().query('SELECT * FROM members ORDER BY created_at ASC');
  return rows.map(rowToMember);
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
    if (result.snapshot._usageEvents) delete result.snapshot._usageEvents;
    carryCycleHistory(member.lastSnapshot, result.snapshot);
    const syncedAt = result.snapshot.syncedAt || now;
    const pulled = pulledColumnsFromSnapshot(result.snapshot);
    // 同步时覆写「今天」累计%，凌晨归档再盖写昨天收盘值。
    const history = recordSyncPercents(member.usagePercentHistory, result.snapshot);
    await db().query(
      `UPDATE members SET
        last_snapshot=$1::jsonb,
        email=COALESCE($2, email),
        plan_name=$3,
        membership_type=$4,
        total_percent_used=$5,
        spend_today=$6,
        spend_yesterday=$7,
        spend_last30=$8,
        hard_limit=$9,
        usage_percent_history=$10::jsonb,
        token_expires_at=COALESCE($11::timestamptz, token_expires_at),
        last_error=NULL,
        last_synced_at=$12,
        updated_at=$12
       WHERE id=$13`,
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
    await db().query('UPDATE members SET last_error=NULL, updated_at=$1 WHERE id=$2', [now, id]);
  } else {
    // 尚无成功快照时不推进 last_synced_at，便于按到期逻辑尽快重试。
    await db().query(
      `UPDATE members SET
        last_error=$1,
        last_synced_at=CASE WHEN last_snapshot IS NULL THEN last_synced_at ELSE $2 END,
        updated_at=$2
       WHERE id=$3`,
      [result.error ?? '同步失败', now, id],
    );
  }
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
  await db().query(
    `UPDATE members SET usage_percent_history=$1::jsonb, updated_at=$2 WHERE id=$3`,
    [JSON.stringify(history || []), now, id],
  );
}

/**
 * 写入上个账单周期汇总；周期已结束数据不再变，存一次后详情页直接读库。
 * 不推进 updated_at：这是缓存，不算账号资料变更。
 * @param {string} id
 * @param {object} summary
 */
export async function setPrevCycleSummary(id, summary) {
  await db().query(`UPDATE members SET prev_cycle_summary=$1::jsonb WHERE id=$2`, [
    JSON.stringify(summary),
    id,
  ]);
}

/** @param {any} r */
function billingCycleFromRow(r) {
  if (!r) return null;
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
    totals: r.totals ?? null,
    models: Array.isArray(r.models) ? r.models : null,
    closedAt: r.closed_at ? new Date(r.closed_at).toISOString() : null,
    storedAt: r.stored_at ? new Date(r.stored_at).toISOString() : '',
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : '',
  };
}

/**
 * @param {import('./member-billing-cycles.js').BillingCycleRow} row
 */
export async function upsertBillingCycle(row) {
  if (!row?.memberId || !row?.startIso) return;
  if (row.status === 'current') {
    await db().query(
      `UPDATE member_billing_cycles SET status='closed', updated_at=$1::timestamptz
       WHERE member_id=$2 AND status='current' AND start_iso<>$3`,
      [row.updatedAt || new Date().toISOString(), row.memberId, row.startIso],
    );
  }
  await db().query(
    `INSERT INTO member_billing_cycles (
      member_id, start_iso, end_iso, cycle_kind, plan_name, membership_type, source, status,
      total_pct, auto_pct, api_pct, peak_total, exhausted_date, days_to_exhaust,
      totals, models, closed_at, stored_at, updated_at
    ) VALUES (
      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,
      $15::jsonb,$16::jsonb,$17::timestamptz,$18::timestamptz,$19::timestamptz
    )
    ON CONFLICT (member_id, start_iso) DO UPDATE SET
      end_iso=EXCLUDED.end_iso,
      cycle_kind=EXCLUDED.cycle_kind,
      plan_name=EXCLUDED.plan_name,
      membership_type=EXCLUDED.membership_type,
      source=EXCLUDED.source,
      status=EXCLUDED.status,
      total_pct=EXCLUDED.total_pct,
      auto_pct=EXCLUDED.auto_pct,
      api_pct=EXCLUDED.api_pct,
      peak_total=EXCLUDED.peak_total,
      exhausted_date=EXCLUDED.exhausted_date,
      days_to_exhaust=EXCLUDED.days_to_exhaust,
      totals=COALESCE(EXCLUDED.totals, member_billing_cycles.totals),
      models=COALESCE(EXCLUDED.models, member_billing_cycles.models),
      closed_at=COALESCE(EXCLUDED.closed_at, member_billing_cycles.closed_at),
      updated_at=EXCLUDED.updated_at`,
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
  const { rows } = await db().query(
    `SELECT * FROM member_billing_cycles WHERE member_id=$1 AND status='current' ORDER BY start_iso DESC LIMIT 1`,
    [memberId],
  );
  return billingCycleFromRow(rows[0]);
}

/**
 * @param {string} memberId
 * @param {{ limit?: number, offset?: number }} [opts]
 */
export async function listBillingCycles(memberId, opts = {}) {
  const limit = Math.max(1, Math.min(100, Number(opts.limit) || 20));
  const offset = Math.max(0, Number(opts.offset) || 0);
  const { rows } = await db().query(
    `SELECT * FROM member_billing_cycles WHERE member_id=$1 ORDER BY start_iso DESC LIMIT $2 OFFSET $3`,
    [memberId, limit, offset],
  );
  return rows.map(billingCycleFromRow);
}

/** @param {string} memberId */
export async function getLatestClosedBillingCycle(memberId) {
  const { rows } = await db().query(
    `SELECT * FROM member_billing_cycles WHERE member_id=$1 AND status='closed' ORDER BY start_iso DESC LIMIT 1`,
    [memberId],
  );
  return billingCycleFromRow(rows[0]);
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
    createdAt: new Date(row.created_at).toISOString(),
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

/** @returns {Promise<ConsoleUserRow[]>} */
export async function listConsoleUsers() {
  const { rows } = await db().query('SELECT * FROM console_users ORDER BY created_at ASC');
  return rows.map((r) => /** @type {ConsoleUserRow} */ (rowToConsoleUser(r)));
}

/** @param {string} username */
export async function getConsoleUser(username) {
  const { rows } = await db().query('SELECT * FROM console_users WHERE username = $1', [
    String(username || ''),
  ]);
  return rowToConsoleUser(rows[0]);
}

/** @param {ConsoleUserRow} user */
export async function createConsoleUser(user) {
  const existing = await getConsoleUser(user.username);
  if (existing) throw new Error('用户名已存在');
  await db().query(
    `INSERT INTO console_users
      (username, password_hash, salt, role, created_at, must_change_password, disabled, pending, alias, guide_completed, guide_seen, password_reset_pending, pending_password_hash, pending_salt)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [
      user.username,
      user.passwordHash,
      user.salt,
      user.role === 'admin' ? 'admin' : 'user',
      user.createdAt,
      Boolean(user.mustChangePassword),
      Boolean(user.disabled),
      Boolean(user.pending),
      String(user.alias || ''),
      Boolean(user.guideCompleted),
      (user.guideSeen || []).join(','),
      Boolean(user.passwordResetPending),
      String(user.pendingPasswordHash || ''),
      String(user.pendingSalt || ''),
    ],
  );
  if (user.username === 'admin') await saveConsoleAdminMirror(user);
}

/** @param {ConsoleUserRow} user */
export async function saveConsoleUser(user) {
  await db().query(
    `INSERT INTO console_users
      (username, password_hash, salt, role, created_at, must_change_password, disabled, pending, alias, guide_completed, guide_seen, password_reset_pending, pending_password_hash, pending_salt)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     ON CONFLICT (username) DO UPDATE SET
       password_hash = EXCLUDED.password_hash,
       salt = EXCLUDED.salt,
       role = EXCLUDED.role,
       created_at = EXCLUDED.created_at,
       must_change_password = EXCLUDED.must_change_password,
       disabled = EXCLUDED.disabled,
       pending = EXCLUDED.pending,
       alias = EXCLUDED.alias,
       guide_completed = EXCLUDED.guide_completed,
       guide_seen = EXCLUDED.guide_seen,
       password_reset_pending = EXCLUDED.password_reset_pending,
       pending_password_hash = EXCLUDED.pending_password_hash,
       pending_salt = EXCLUDED.pending_salt`,
    [
      user.username,
      user.passwordHash,
      user.salt,
      user.role === 'admin' ? 'admin' : 'user',
      user.createdAt,
      Boolean(user.mustChangePassword),
      Boolean(user.disabled),
      Boolean(user.pending),
      String(user.alias || ''),
      Boolean(user.guideCompleted),
      (user.guideSeen || []).join(','),
      Boolean(user.passwordResetPending),
      String(user.pendingPasswordHash || ''),
      String(user.pendingSalt || ''),
    ],
  );
  if (user.username === 'admin') await saveConsoleAdminMirror(user);
}

/** @param {ConsoleUserRow} user */
async function saveConsoleAdminMirror(user) {
  await db().query(
    `INSERT INTO console_admin (username, password_hash, salt, created_at, must_change_password)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (username) DO UPDATE SET
       password_hash = EXCLUDED.password_hash,
       salt = EXCLUDED.salt,
       created_at = EXCLUDED.created_at,
       must_change_password = EXCLUDED.must_change_password`,
    [
      user.username,
      user.passwordHash,
      user.salt,
      user.createdAt,
      Boolean(user.mustChangePassword),
    ],
  );
}

/** @param {string} username */
export async function deleteConsoleUser(username) {
  const name = String(username || '');
  if (name === 'admin') throw new Error('不能删除 admin');
  const { rowCount } = await db().query('DELETE FROM console_users WHERE username = $1', [name]);
  if (!rowCount) throw new Error('用户不存在');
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

/** @param {any} row @returns {SwitchLogRow} */
function rowToSwitchLog(row) {
  return {
    id: String(row.id),
    createdAt: new Date(row.created_at).toISOString(),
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
    claimedAt: row.claimed_at ? new Date(row.claimed_at).toISOString() : null,
    finishedAt: row.finished_at ? new Date(row.finished_at).toISOString() : null,
  };
}

/** @param {Omit<SwitchLogRow, 'createdAt'> & { createdAt?: string }} log */
export async function insertSwitchLog(log) {
  const createdAt = log.createdAt || new Date().toISOString();
  await db().query(
    `INSERT INTO account_switch_logs
      (id, created_at, operator_username, member_id, member_display_name, member_email,
       member_user_id, hostname, client_ip, usage_total_percent, status, error, ticket_id,
       claimed_at, finished_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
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
  return getSwitchLog(log.id);
}

/**
 * @param {string} id
 * @param {Partial<Pick<SwitchLogRow, 'status' | 'error' | 'hostname' | 'claimedAt' | 'finishedAt'>>} patch
 */
export async function updateSwitchLog(id, patch) {
  const before = await getSwitchLog(id);
  if (!before) throw new Error('切换记录不存在');
  await db().query(
    `UPDATE account_switch_logs SET
      status=$1, error=$2, hostname=$3, claimed_at=$4, finished_at=$5
     WHERE id=$6`,
    [
      patch.status ?? before.status,
      patch.error !== undefined ? patch.error : before.error,
      patch.hostname !== undefined ? patch.hostname : before.hostname,
      patch.claimedAt !== undefined ? patch.claimedAt : before.claimedAt,
      patch.finishedAt !== undefined ? patch.finishedAt : before.finishedAt,
      id,
    ],
  );
  return getSwitchLog(id);
}

/** 管理员删除某账号某台设备的近期使用记录（上报 + 切换），让它不再占设备名额。 */
export async function deleteHostActivitySince(memberId, hostname, sinceIso) {
  await db().query(
    'DELETE FROM account_switch_logs WHERE member_id = $1 AND lower(hostname) = lower($2) AND created_at >= $3',
    [memberId, hostname, sinceIso],
  );
  await sideApi().deleteReportEventsForHost(memberId, hostname, sinceIso);
}

/** @param {{ limit?: number, offset?: number, search?: object }} [opts] */
export async function listSwitchLogs(opts = {}) {
  const limit = Math.min(500, Math.max(1, Number(opts.limit) || 100));
  const offset = Math.max(0, Number(opts.offset) || 0);
  const params = [];
  const where = pgTextSearch(
    opts.search,
    ['operator_username', 'hostname', 'member_display_name', 'member_email', 'client_ip'],
    params,
  );
  params.push(limit, offset);
  const { rows } = await db().query(
    `SELECT * FROM account_switch_logs${where} ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return rows.map(rowToSwitchLog);
}

/** 日志页分页要切换记录总数。 @param {object} [search] */
export async function countSwitchLogs(search = null) {
  const params = [];
  const where = pgTextSearch(
    search,
    ['operator_username', 'hostname', 'member_display_name', 'member_email', 'client_ip'],
    params,
  );
  const { rows } = await db().query(`SELECT COUNT(*)::int AS n FROM account_switch_logs${where}`, params);
  return Number(rows[0]?.n) || 0;
}

/**
 * 分页后本页看不到更新的切换，要单独找出同账号下一次切入。
 * @param {string} memberId
 * @param {string} afterIso
 */
export async function findNextSwitchLog(memberId, afterIso) {
  const { rows } = await db().query(
    `SELECT * FROM account_switch_logs
     WHERE member_id = $1 AND created_at > $2 AND usage_total_percent IS NOT NULL
     ORDER BY created_at ASC LIMIT 1`,
    [memberId, afterIso],
  );
  return rows[0] ? rowToSwitchLog(rows[0]) : null;
}

/** @param {string} id */
export async function getSwitchLog(id) {
  const { rows } = await db().query('SELECT * FROM account_switch_logs WHERE id = $1', [id]);
  return rows[0] ? rowToSwitchLog(rows[0]) : null;
}
