/**
 * 侧数据（插件版本、登录/上报审计、注册申请、应用日志）的统一实现。
 * 由 sqlite / pg / file 驱动在 init 时 bind，保证与名册同库、同生命周期。
 * 旧 JSON / 按日 .log 仅在表空时导入一次，避免反复覆盖。
 */

import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, 'data');

export const LOGIN_EVENTS_MAX = 2000;
export const REPORT_EVENTS_MAX = 3000;
export const APPLICATIONS_MAX = 500;
export const SWITCH_LOGS_MAX = 5000;
/** 启动回填席位时，最多回溯多久的应用日志（席位本身不按时间过期）。 */
export const PRESENCE_HYDRATE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * @typedef {{
 *   kind: 'sqlite',
 *   run: (sql: string, params?: any[]) => void,
 *   getAll: (sql: string, params?: any[]) => any[],
 *   getOne: (sql: string, params?: any[]) => any,
 *   persist: () => Promise<void>,
 * } | {
 *   kind: 'pg',
 *   query: (sql: string, params?: any[]) => Promise<{ rows: any[] }>,
 * } | {
 *   kind: 'file',
 *   dataDir?: string,
 * }} SideCtx
 */

/** Hook 检查通过：拒绝和失败都算没过，分页筛选要和日志页同一口径。 */
function hookCheckLogPassed(fields) {
  if (String(fields?.['步骤'] || '') === '拒绝') return false;
  return String(fields?.['结果'] || '') === '通过';
}

/** SQLite 里 Hook 检查结果存在 fields_json，分页要在库里筛。 */
function sqliteHookCheckClause(hookCheck) {
  const passed = `(IFNULL(json_extract(fields_json, '$."步骤"'), '') != '拒绝' AND json_extract(fields_json, '$."结果"') = '通过')`;
  if (hookCheck === 'ok') return passed;
  if (hookCheck === 'fail') return `NOT ${passed}`;
  return '';
}

/** Postgres 的 fields_json 是 jsonb，分页筛选直接取字段。 */
function pgHookCheckClause(hookCheck) {
  const passed = `(COALESCE(fields_json->>'步骤', '') <> '拒绝' AND fields_json->>'结果' = '通过')`;
  if (hookCheck === 'ok') return passed;
  if (hookCheck === 'fail') return `NOT ${passed}`;
  return '';
}

/** 日志搜索词去掉通配符，避免 LIKE 被输入放大。 */
export function cleanLogQuery(value) {
  return String(value || '')
    .replace(/[%_\\]/g, '')
    .trim()
    .slice(0, 80);
}

/**
 * @param {{ q?: string, users?: string[], event?: string } | null | undefined} search
 */
function logSearchNeedles(search) {
  const q = cleanLogQuery(search?.q);
  const users = Array.isArray(search?.users)
    ? [...new Set(search.users.map((u) => String(u || '').trim()).filter(Boolean))]
    : [];
  return { q, users, like: q ? `%${q}%` : '', event: String(search?.event || '').trim() };
}

/** SQLite 应用日志按事件、使用人和正文收窄。 */
function sqliteAppLogSearch(search, clauses, params) {
  const { q, users, like, event } = logSearchNeedles(search);
  if (event) {
    clauses.push(`json_extract(fields_json, '$."事件"') = ?`);
    params.push(event);
  }
  if (!q && !users.length) return;
  const parts = [];
  if (q) {
    parts.push('line LIKE ?');
    params.push(like);
  }
  if (users.length) {
    const marks = users.map(() => '?').join(',');
    parts.push(`json_extract(fields_json, '$."使用人"') IN (${marks})`);
    params.push(...users);
    parts.push(`json_extract(fields_json, '$."操作者"') IN (${marks})`);
    params.push(...users);
  }
  clauses.push(`(${parts.join(' OR ')})`);
}

/** Postgres 应用日志按事件、使用人和正文收窄。 */
function pgAppLogSearch(search, clauses, params) {
  const { q, users, like, event } = logSearchNeedles(search);
  if (event) {
    params.push(event);
    clauses.push(`fields_json->>'事件' = $${params.length}`);
  }
  if (!q && !users.length) return;
  const parts = [];
  if (q) {
    params.push(like);
    parts.push(`line ILIKE $${params.length}`);
  }
  if (users.length) {
    params.push(users);
    parts.push(`fields_json->>'使用人' = ANY($${params.length}::text[])`);
    parts.push(`fields_json->>'操作者' = ANY($${params.length}::text[])`);
  }
  clauses.push(`(${parts.join(' OR ')})`);
}

/** 文件驱动按事件、使用人和正文收窄。 */
function fileAppLogMatches(row, search) {
  const { q, users, event } = logSearchNeedles(search);
  if (event && String(row.fields?.['事件'] || '') !== event) return false;
  if (!q && !users.length) return true;
  const who = String(row.fields?.['使用人'] || row.fields?.['操作者'] || '');
  if (users.includes(who)) return true;
  if (!q) return false;
  const hay = `${row.line || ''} ${who} ${row.fields?.['主机名'] || ''}`.toLowerCase();
  return hay.includes(q.toLowerCase());
}

/** SQLite 登录/上报/切换的人名主机搜索条件。 */
export function sqliteTextSearch(search, columns, params) {
  const { q, users, like } = logSearchNeedles(search);
  if (!q && !users.length) return '';
  const parts = [];
  if (q) {
    for (const col of columns) {
      parts.push(`IFNULL(${col}, '') LIKE ?`);
      params.push(like);
    }
  }
  if (users.length && columns.includes('username')) {
    parts.push(`username IN (${users.map(() => '?').join(',')})`);
    params.push(...users);
  }
  if (users.length && columns.includes('operator_username')) {
    parts.push(`operator_username IN (${users.map(() => '?').join(',')})`);
    params.push(...users);
  }
  return parts.length ? ` WHERE (${parts.join(' OR ')})` : '';
}

/** Postgres 登录/上报的人名主机搜索条件。 */
export function pgTextSearch(search, columns, params) {
  const { q, users, like } = logSearchNeedles(search);
  if (!q && !users.length) return '';
  const parts = [];
  if (q) {
    for (const col of columns) {
      params.push(like);
      parts.push(`COALESCE(${col}, '') ILIKE $${params.length}`);
    }
  }
  if (users.length && columns.includes('username')) {
    params.push(users);
    parts.push(`username = ANY($${params.length}::text[])`);
  }
  if (users.length && columns.includes('operator_username')) {
    params.push(users);
    parts.push(`operator_username = ANY($${params.length}::text[])`);
  }
  return parts.length ? ` WHERE (${parts.join(' OR ')})` : '';
}

/** 文件登录/上报行是否命中搜索。 */
export function fileRowMatchesSearch(row, search, fields) {
  const { q, users } = logSearchNeedles(search);
  if (!q && !users.length) return true;
  if (users.includes(String(row.username || row.operatorUsername || ''))) return true;
  if (!q) return false;
  const hay = fields.map((key) => String(row[key] || '')).join(' ').toLowerCase();
  return hay.includes(q.toLowerCase());
}

/**
 * @param {SideCtx} ctx
 */
export function createSideDataApi(ctx) {
  if (ctx.kind === 'sqlite') return createSqliteApi(ctx);
  if (ctx.kind === 'pg') return createPgApi(ctx);
  return createFileApi(ctx);
}

/** @param {Extract<SideCtx, { kind: 'sqlite' }>} ctx */
function createSqliteApi(ctx) {
  const { run, getAll, getOne, persist } = ctx;

  function ensure() {
    run(`
      CREATE TABLE IF NOT EXISTS plugin_clients (
        username TEXT PRIMARY KEY,
        version TEXT,
        build TEXT,
        installed_at TEXT,
        report_version TEXT,
        report_build TEXT,
        reported_at TEXT,
        heartbeat_at TEXT,
        hostname TEXT,
        hook_verify TEXT,
        grok_version TEXT
      )
    `);
    // 旧库补心跳列：在线状态靠插件周期 ping，与完整上报分开
    const pluginCols = new Set(
      getAll('PRAGMA table_info(plugin_clients)').map((c) => String(c.name)),
    );
    if (!pluginCols.has('heartbeat_at')) {
      run('ALTER TABLE plugin_clients ADD COLUMN heartbeat_at TEXT');
    }
    if (!pluginCols.has('hook_verify')) {
      run('ALTER TABLE plugin_clients ADD COLUMN hook_verify TEXT');
    }
    if (!pluginCols.has('grok_version')) {
      run('ALTER TABLE plugin_clients ADD COLUMN grok_version TEXT');
    }
    run(`
      CREATE TABLE IF NOT EXISTS login_events (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        username TEXT NOT NULL,
        ok INTEGER NOT NULL,
        role TEXT,
        ip TEXT,
        user_agent TEXT
      )
    `);
    run(`
      CREATE TABLE IF NOT EXISTS report_events (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        operator_username TEXT,
        member_id TEXT,
        member_display_name TEXT,
        member_email TEXT,
        hostname TEXT,
        host_remark TEXT,
        plugin_version TEXT,
        plugin_build TEXT,
        ok INTEGER,
        error TEXT,
        payload TEXT
      )
    `);
    run(`
      CREATE TABLE IF NOT EXISTS applications (
        token TEXT PRIMARY KEY,
        username TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
    run(`
      CREATE TABLE IF NOT EXISTS app_logs (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        action TEXT NOT NULL,
        line TEXT NOT NULL,
        fields_json TEXT
      )
    `);
    run(`
      CREATE TABLE IF NOT EXISTS member_sessions (
        id TEXT PRIMARY KEY,
        member_id TEXT NOT NULL,
        role TEXT NOT NULL,
        cookie_value TEXT NOT NULL,
        refresh_token TEXT,
        token_expires_at TEXT,
        status TEXT NOT NULL,
        last_error TEXT,
        occupied_hostname TEXT,
        occupied_username TEXT,
        reserved_until TEXT,
        ticket_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
    run('CREATE INDEX IF NOT EXISTS idx_member_sessions_member ON member_sessions (member_id)');
    run(`
      CREATE TABLE IF NOT EXISTS switch_approvals (
        id TEXT PRIMARY KEY,
        member_id TEXT NOT NULL,
        requester TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        decided_by TEXT,
        decided_at TEXT,
        used_at TEXT
      )
    `);
    run('CREATE INDEX IF NOT EXISTS idx_switch_approvals_created ON switch_approvals (created_at DESC)');
    run(`
      CREATE TABLE IF NOT EXISTS turn_usage (
        username TEXT NOT NULL,
        turn_id TEXT NOT NULL,
        ts_ms INTEGER NOT NULL,
        hostname TEXT,
        member_id TEXT,
        account TEXT,
        model TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        cache_write_tokens INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (username, turn_id)
      )
    `);
    const turnCols = getAll('PRAGMA table_info(turn_usage)').map((c) => c.name);
    for (const col of ['member_id', 'account']) {
      if (!turnCols.includes(col)) run(`ALTER TABLE turn_usage ADD COLUMN ${col} TEXT`);
    }
    run('CREATE INDEX IF NOT EXISTS idx_turn_usage_ts ON turn_usage (ts_ms)');
    run('CREATE INDEX IF NOT EXISTS idx_turn_usage_user_ts ON turn_usage (username, ts_ms)');
    run('CREATE INDEX IF NOT EXISTS idx_turn_usage_member_ts ON turn_usage (member_id, ts_ms)');
    ensureIndexes(run);
  }

  /**
   * 表空时从旧 JSON 导入一次。
   */
  async function migrateLegacyIfEmpty() {
    if (!getOne('SELECT 1 AS x FROM plugin_clients LIMIT 1')) {
      const map = await readLegacyJsonObject('plugin-clients.json');
      for (const [username, row] of Object.entries(map)) {
        await upsertPluginClientRow(username, row);
      }
      await renameLegacy('plugin-clients.json');
    }
    if (!getOne('SELECT 1 AS x FROM login_events LIMIT 1')) {
      const rows = await readLegacyJsonArray('login-events.json');
      for (const row of rows) insertLoginEventRow(row);
      await renameLegacy('login-events.json');
    }
    if (!getOne('SELECT 1 AS x FROM report_events LIMIT 1')) {
      const rows = await readLegacyJsonArray('report-events.json');
      for (const row of rows) insertReportEventRow(row);
      await renameLegacy('report-events.json');
    }
    if (!getOne('SELECT 1 AS x FROM applications LIMIT 1')) {
      const rows = await readLegacyJsonArray('applications.json');
      for (const row of rows) insertApplicationRow(row);
      await renameLegacy('applications.json');
    }
    await persist();
  }

  /** @param {string} username @param {any} row */
  async function upsertPluginClientRow(username, row) {
    run(
      `INSERT INTO plugin_clients
        (username, version, build, installed_at, report_version, report_build, reported_at, heartbeat_at, hostname, hook_verify, grok_version)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(username) DO UPDATE SET
         version=excluded.version,
         build=excluded.build,
         installed_at=excluded.installed_at,
         report_version=excluded.report_version,
         report_build=excluded.report_build,
         reported_at=excluded.reported_at,
         heartbeat_at=excluded.heartbeat_at,
         hostname=excluded.hostname,
         hook_verify=excluded.hook_verify,
         grok_version=excluded.grok_version`,
      [
        username,
        row.version ?? null,
        row.build ?? null,
        row.installedAt ?? null,
        row.reportVersion ?? null,
        row.reportBuild ?? null,
        row.reportedAt ?? null,
        row.heartbeatAt ?? null,
        row.hostname ?? null,
        row.hookVerify ? JSON.stringify(row.hookVerify) : null,
        row.grokVersion ?? null,
      ],
    );
  }

  /** @param {any} row */
  function insertLoginEventRow(row) {
    run(
      `INSERT OR IGNORE INTO login_events (id, created_at, username, ok, role, ip, user_agent)
       VALUES (?,?,?,?,?,?,?)`,
      [
        String(row.id || randomUUID()),
        String(row.createdAt || new Date().toISOString()),
        String(row.username || '—'),
        row.ok ? 1 : 0,
        row.role ?? null,
        row.ip ?? null,
        row.userAgent ?? null,
      ],
    );
  }

  /** @param {any} row */
  function insertReportEventRow(row) {
    const known = pickReportKnown(row);
    run(
      `INSERT OR IGNORE INTO report_events
        (id, created_at, operator_username, member_id, member_display_name, member_email,
         hostname, host_remark, plugin_version, plugin_build, ok, error, payload)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        known.id,
        known.createdAt,
        known.operatorUsername,
        known.memberId,
        known.memberDisplayName,
        known.memberEmail,
        known.hostname,
        known.hostRemark,
        known.pluginVersion,
        known.pluginBuild,
        known.ok == null ? null : known.ok ? 1 : 0,
        known.error,
        known.payload,
      ],
    );
  }

  /** @param {any} row */
  function insertApplicationRow(row) {
    if (!row?.token) return;
    run(
      `INSERT OR IGNORE INTO applications (token, username, status, created_at, updated_at)
       VALUES (?,?,?,?,?)`,
      [
        String(row.token),
        String(row.username || ''),
        String(row.status || 'pending'),
        String(row.createdAt || new Date().toISOString()),
        String(row.updatedAt || row.createdAt || new Date().toISOString()),
      ],
    );
  }

  return {
    async initSide() {
      ensure();
      await migrateLegacyIfEmpty();
    },

    async loadPluginClientsMap() {
      /** @type {Record<string, any>} */
      const map = {};
      for (const row of getAll('SELECT * FROM plugin_clients')) {
        map[String(row.username)] = pluginRowFromDb(row);
      }
      return map;
    },

    async savePluginClient(username, row) {
      await upsertPluginClientRow(username, row);
      await persist();
    },

    async deletePluginClient(username) {
      run('DELETE FROM plugin_clients WHERE username = ?', [username]);
      await persist();
    },

    async insertLoginEvent(row) {
      insertLoginEventRow(row);
      await persist();
    },

    async listLoginEvents(limit, offset = 0, search = null) {
      const params = [];
      const where = sqliteTextSearch(search, ['username', 'ip'], params);
      return getAll(
        `SELECT * FROM login_events${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
        [...params, limit, Math.max(0, Number(offset) || 0)],
      ).map(loginRowFromDb);
    },

    /** 日志页分页要总数，不能只靠本页条数。 */
    async countLoginEvents(search = null) {
      const params = [];
      const where = sqliteTextSearch(search, ['username', 'ip'], params);
      return Number(getOne(`SELECT COUNT(*) AS n FROM login_events${where}`, params)?.n) || 0;
    },

    async insertReportEvent(row) {
      insertReportEventRow(row);
      await persist();
    },

    async listReportEvents(limit, offset = 0, search = null) {
      const params = [];
      const where = sqliteTextSearch(
        search,
        ['operator_username', 'hostname', 'host_remark', 'member_display_name', 'member_email'],
        params,
      );
      return getAll(
        `SELECT * FROM report_events${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
        [...params, limit, Math.max(0, Number(offset) || 0)],
      ).map(reportRowFromDb);
    },

    /** 日志页分页要总数。 */
    async countReportEvents(search = null) {
      const params = [];
      const where = sqliteTextSearch(
        search,
        ['operator_username', 'hostname', 'host_remark', 'member_display_name', 'member_email'],
        params,
      );
      return Number(getOne(`SELECT COUNT(*) AS n FROM report_events${where}`, params)?.n) || 0;
    },

    async listReportHostsSince(sinceIso) {
      return getAll(
        `SELECT member_id, min(hostname) AS hostname, operator_username, max(created_at) AS last_at,
                max(CASE WHEN plugin_build = 'cursor-hook' THEN created_at END) AS hook_at,
                sum(CASE WHEN plugin_build = 'cursor-hook' THEN 1 ELSE 0 END) AS hook_count,
                sum(CASE WHEN plugin_build = 'cursor-hook' THEN 0 ELSE 1 END) AS ide_count
         FROM report_events
         WHERE ok = 1 AND member_id IS NOT NULL AND hostname IS NOT NULL AND created_at >= ?
         GROUP BY member_id, lower(hostname), operator_username`,
        [sinceIso],
      ).map(reportHostFromDb);
    },

    async deleteReportEventsForHost(memberId, hostname, sinceIso) {
      run(
        'DELETE FROM report_events WHERE member_id = ? AND lower(hostname) = lower(?) AND created_at >= ?',
        [memberId, hostname, sinceIso],
      );
      await persist();
    },

    async listApplications() {
      return getAll('SELECT * FROM applications ORDER BY updated_at DESC').map(appRowFromDb);
    },

    async upsertApplication(row) {
      run(
        `INSERT INTO applications (token, username, status, created_at, updated_at)
         VALUES (?,?,?,?,?)
         ON CONFLICT(token) DO UPDATE SET
           username=excluded.username,
           status=excluded.status,
           updated_at=excluded.updated_at`,
        [row.token, row.username, row.status, row.createdAt, row.updatedAt],
      );
      await persist();
    },

    async getApplicationByToken(token) {
      const row = getOne('SELECT * FROM applications WHERE token = ?', [token]);
      return row ? appRowFromDb(row) : null;
    },

    async insertAppLog(row) {
      run(
        `INSERT INTO app_logs (id, created_at, action, line, fields_json) VALUES (?,?,?,?,?)`,
        [row.id, row.createdAt, row.action, row.line, row.fieldsJson ?? null],
      );
      await persist();
    },

    async listAppLogsForHydrate(sinceIso, limit = 2000) {
      return getAll(
        `SELECT * FROM app_logs WHERE created_at >= ? AND action IN ('上报','注册')
         ORDER BY created_at DESC LIMIT ?`,
        [sinceIso, limit],
      ).map((row) => ({
        createdAt: String(row.created_at),
        action: String(row.action),
        line: String(row.line || ''),
        fields: parseJsonObject(row.fields_json),
      }));
    },

    async listAppLogs(limit = 200, actions = [], offset = 0, hookCheck = '', search = null) {
      const allowed = Array.isArray(actions) ? actions.filter(Boolean) : [];
      const clauses = [];
      const params = [];
      if (allowed.length) {
        clauses.push(`action IN (${allowed.map(() => '?').join(',')})`);
        params.push(...allowed);
      }
      const hookClause = sqliteHookCheckClause(hookCheck);
      if (hookClause) clauses.push(hookClause);
      sqliteAppLogSearch(search, clauses, params);
      const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
      return getAll(
        `SELECT * FROM app_logs${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
        [...params, limit, Math.max(0, Number(offset) || 0)],
      ).map((row) => ({
        id: String(row.id),
        createdAt: String(row.created_at),
        action: String(row.action),
        line: String(row.line || ''),
        fields: parseJsonObject(row.fields_json),
      }));
    },

    /** 日志页分页要按类型（以及 Hook 检查筛选）计总数。 */
    async countAppLogs(actions = [], hookCheck = '', search = null) {
      const allowed = Array.isArray(actions) ? actions.filter(Boolean) : [];
      const clauses = [];
      const params = [];
      if (allowed.length) {
        clauses.push(`action IN (${allowed.map(() => '?').join(',')})`);
        params.push(...allowed);
      }
      const hookClause = sqliteHookCheckClause(hookCheck);
      if (hookClause) clauses.push(hookClause);
      sqliteAppLogSearch(search, clauses, params);
      const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
      return Number(getOne(`SELECT COUNT(*) AS n FROM app_logs${where}`, params)?.n) || 0;
    },

    async pruneLoginEvents(max = LOGIN_EVENTS_MAX) {
      const keep = getAll(
        'SELECT id FROM login_events ORDER BY created_at DESC LIMIT ?',
        [max],
      ).map((r) => String(r.id));
      if (!keep.length) {
        run('DELETE FROM login_events');
      } else {
        run(
          `DELETE FROM login_events WHERE id NOT IN (${keep.map(() => '?').join(',')})`,
          keep,
        );
      }
      await persist();
    },

    async pruneReportEvents(max = REPORT_EVENTS_MAX) {
      const keep = getAll(
        'SELECT id FROM report_events ORDER BY created_at DESC LIMIT ?',
        [max],
      ).map((r) => String(r.id));
      if (!keep.length) {
        run('DELETE FROM report_events');
      } else {
        run(
          `DELETE FROM report_events WHERE id NOT IN (${keep.map(() => '?').join(',')})`,
          keep,
        );
      }
      await persist();
    },

    async pruneApplications(max = APPLICATIONS_MAX) {
      const keep = getAll(
        'SELECT token FROM applications ORDER BY updated_at DESC LIMIT ?',
        [max],
      ).map((r) => String(r.token));
      if (!keep.length) {
        run('DELETE FROM applications');
      } else {
        run(
          `DELETE FROM applications WHERE token NOT IN (${keep.map(() => '?').join(',')})`,
          keep,
        );
      }
      await persist();
    },

    async pruneAppLogsBefore(isoCutoff) {
      run('DELETE FROM app_logs WHERE created_at < ?', [isoCutoff]);
      await persist();
    },

    async pruneSwitchLogs(max = SWITCH_LOGS_MAX) {
      const keep = getAll(
        'SELECT id FROM account_switch_logs ORDER BY created_at DESC LIMIT ?',
        [max],
      ).map((r) => String(r.id));
      if (!keep.length) {
        run('DELETE FROM account_switch_logs');
      } else {
        run(
          `DELETE FROM account_switch_logs WHERE id NOT IN (${keep.map(() => '?').join(',')})`,
          keep,
        );
      }
      await persist();
    },

    async prunePresenceBefore(isoCutoff) {
      run('DELETE FROM account_presence WHERE last_seen_at < ?', [isoCutoff]);
      await persist();
    },

    async listMemberSessions(memberId) {
      const rows = memberId
        ? getAll('SELECT * FROM member_sessions WHERE member_id = ? ORDER BY created_at ASC', [memberId])
        : getAll('SELECT * FROM member_sessions ORDER BY created_at ASC');
      return rows.map(sessionRowFromDb);
    },

    async getMemberSession(id) {
      const row = getOne('SELECT * FROM member_sessions WHERE id = ?', [id]);
      return row ? sessionRowFromDb(row) : null;
    },

    async saveMemberSession(row) {
      run(
        `INSERT INTO member_sessions (
           id, member_id, role, cookie_value, refresh_token, token_expires_at, status, last_error,
           occupied_hostname, occupied_username, reserved_until, ticket_id, created_at, updated_at
         ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET
           member_id=excluded.member_id, role=excluded.role, cookie_value=excluded.cookie_value,
           refresh_token=excluded.refresh_token, token_expires_at=excluded.token_expires_at,
           status=excluded.status, last_error=excluded.last_error,
           occupied_hostname=excluded.occupied_hostname, occupied_username=excluded.occupied_username,
           reserved_until=excluded.reserved_until, ticket_id=excluded.ticket_id, updated_at=excluded.updated_at`,
        sessionRowParams(row),
      );
      await persist();
      return sessionRowFromDb(getOne('SELECT * FROM member_sessions WHERE id = ?', [row.id]));
    },

    async deleteMemberSessions(memberId) {
      run('DELETE FROM member_sessions WHERE member_id = ?', [memberId]);
      await persist();
    },

    async deleteMemberSession(id) {
      run('DELETE FROM member_sessions WHERE id = ?', [id]);
      await persist();
    },

    async listSwitchApprovals(sinceIso) {
      return getAll(
        'SELECT * FROM switch_approvals WHERE created_at >= ? ORDER BY created_at DESC',
        [sinceIso],
      ).map(approvalRowFromDb);
    },

    async saveSwitchApproval(row) {
      run(
        `INSERT INTO switch_approvals (id, member_id, requester, status, created_at, decided_by, decided_at, used_at)
         VALUES (?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET
           status=excluded.status, decided_by=excluded.decided_by,
           decided_at=excluded.decided_at, used_at=excluded.used_at`,
        approvalRowParams(row),
      );
      run('DELETE FROM switch_approvals WHERE created_at < ?', [approvalKeepSince()]);
      await persist();
    },

    async insertTurnUsage(rows, keepSinceMs) {
      for (const row of rows) {
        run(`${TURN_USAGE_INSERT} VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT (username, turn_id) DO NOTHING`, turnUsageParams(row));
      }
      run('DELETE FROM turn_usage WHERE ts_ms < ?', [keepSinceMs]);
      await persist();
    },

    async listTurnUsage(username, sinceMs) {
      return getAll('SELECT * FROM turn_usage WHERE username = ? AND ts_ms >= ?', [username, sinceMs]).map(
        turnUsageFromDb,
      );
    },

    async listTurnUsageForMember(memberId, sinceMs) {
      return getAll('SELECT * FROM turn_usage WHERE member_id = ? AND ts_ms >= ? ORDER BY ts_ms DESC', [
        memberId,
        sinceMs,
      ]).map(turnUsageFromDb);
    },

    async listTurnUsageRange(startMs, endMs) {
      return getAll('SELECT * FROM turn_usage WHERE ts_ms >= ? AND ts_ms < ?', [startMs, endMs]).map(turnUsageFromDb);
    },
  };
}

/** @param {Extract<SideCtx, { kind: 'pg' }>} ctx */
function createPgApi(ctx) {
  const { query } = ctx;

  async function ensure() {
    await query(`
      CREATE TABLE IF NOT EXISTS plugin_clients (
        username TEXT PRIMARY KEY,
        version TEXT,
        build TEXT,
        installed_at TIMESTAMPTZ,
        report_version TEXT,
        report_build TEXT,
        reported_at TIMESTAMPTZ,
        heartbeat_at TIMESTAMPTZ,
        hostname TEXT,
        hook_verify TEXT,
        grok_version TEXT
      )
    `);
    await query(`ALTER TABLE plugin_clients ADD COLUMN IF NOT EXISTS heartbeat_at TIMESTAMPTZ`);
    await query(`ALTER TABLE plugin_clients ADD COLUMN IF NOT EXISTS hook_verify TEXT`);
    await query(`ALTER TABLE plugin_clients ADD COLUMN IF NOT EXISTS grok_version TEXT`);
    await query(`
      CREATE TABLE IF NOT EXISTS login_events (
        id UUID PRIMARY KEY,
        created_at TIMESTAMPTZ NOT NULL,
        username TEXT NOT NULL,
        ok BOOLEAN NOT NULL,
        role TEXT,
        ip TEXT,
        user_agent TEXT
      )
    `);
    await query(`
      CREATE TABLE IF NOT EXISTS report_events (
        id UUID PRIMARY KEY,
        created_at TIMESTAMPTZ NOT NULL,
        operator_username TEXT,
        member_id TEXT,
        member_display_name TEXT,
        member_email TEXT,
        hostname TEXT,
        host_remark TEXT,
        plugin_version TEXT,
        plugin_build TEXT,
        ok BOOLEAN,
        error TEXT,
        payload JSONB
      )
    `);
    await query(`
      CREATE TABLE IF NOT EXISTS applications (
        token TEXT PRIMARY KEY,
        username TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      )
    `);
    await query(`
      CREATE TABLE IF NOT EXISTS app_logs (
        id UUID PRIMARY KEY,
        created_at TIMESTAMPTZ NOT NULL,
        action TEXT NOT NULL,
        line TEXT NOT NULL,
        fields_json JSONB
      )
    `);
    await query(`
      CREATE TABLE IF NOT EXISTS member_sessions (
        id TEXT PRIMARY KEY,
        member_id TEXT NOT NULL,
        role TEXT NOT NULL,
        cookie_value TEXT NOT NULL,
        refresh_token TEXT,
        token_expires_at TIMESTAMPTZ,
        status TEXT NOT NULL,
        last_error TEXT,
        occupied_hostname TEXT,
        occupied_username TEXT,
        reserved_until TIMESTAMPTZ,
        ticket_id TEXT,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      )
    `);
    await query(
      'CREATE INDEX IF NOT EXISTS idx_member_sessions_member ON member_sessions (member_id)',
    );
    await query(`
      CREATE TABLE IF NOT EXISTS switch_approvals (
        id TEXT PRIMARY KEY,
        member_id TEXT NOT NULL,
        requester TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        decided_by TEXT,
        decided_at TIMESTAMPTZ,
        used_at TIMESTAMPTZ
      )
    `);
    await query(
      'CREATE INDEX IF NOT EXISTS idx_switch_approvals_created ON switch_approvals (created_at DESC)',
    );
    await query(`
      CREATE TABLE IF NOT EXISTS turn_usage (
        username TEXT NOT NULL,
        turn_id TEXT NOT NULL,
        ts_ms BIGINT NOT NULL,
        hostname TEXT,
        member_id TEXT,
        account TEXT,
        model TEXT NOT NULL,
        input_tokens BIGINT NOT NULL DEFAULT 0,
        output_tokens BIGINT NOT NULL DEFAULT 0,
        cache_read_tokens BIGINT NOT NULL DEFAULT 0,
        cache_write_tokens BIGINT NOT NULL DEFAULT 0,
        PRIMARY KEY (username, turn_id)
      )
    `);
    await query('ALTER TABLE turn_usage ADD COLUMN IF NOT EXISTS member_id TEXT');
    await query('ALTER TABLE turn_usage ADD COLUMN IF NOT EXISTS account TEXT');
    await query('CREATE INDEX IF NOT EXISTS idx_turn_usage_ts ON turn_usage (ts_ms)');
    await query('CREATE INDEX IF NOT EXISTS idx_turn_usage_user_ts ON turn_usage (username, ts_ms)');
    await query('CREATE INDEX IF NOT EXISTS idx_turn_usage_member_ts ON turn_usage (member_id, ts_ms)');
    await ensureIndexesPg(query);
  }

  async function migrateLegacyIfEmpty() {
    const { rows: pc } = await query('SELECT 1 AS x FROM plugin_clients LIMIT 1');
    if (!pc.length) {
      const map = await readLegacyJsonObject('plugin-clients.json');
      for (const [username, row] of Object.entries(map)) {
        await upsertPluginClientRow(username, row);
      }
      await renameLegacy('plugin-clients.json');
    }
    const { rows: le } = await query('SELECT 1 AS x FROM login_events LIMIT 1');
    if (!le.length) {
      for (const row of await readLegacyJsonArray('login-events.json')) {
        await insertLoginEventRow(row);
      }
      await renameLegacy('login-events.json');
    }
    const { rows: re } = await query('SELECT 1 AS x FROM report_events LIMIT 1');
    if (!re.length) {
      for (const row of await readLegacyJsonArray('report-events.json')) {
        await insertReportEventRow(row);
      }
      await renameLegacy('report-events.json');
    }
    const { rows: ap } = await query('SELECT 1 AS x FROM applications LIMIT 1');
    if (!ap.length) {
      for (const row of await readLegacyJsonArray('applications.json')) {
        await insertApplicationRow(row);
      }
      await renameLegacy('applications.json');
    }
  }

  /** @param {string} username @param {any} row */
  async function upsertPluginClientRow(username, row) {
    await query(
      `INSERT INTO plugin_clients
        (username, version, build, installed_at, report_version, report_build, reported_at, heartbeat_at, hostname, hook_verify, grok_version)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT(username) DO UPDATE SET
         version=EXCLUDED.version,
         build=EXCLUDED.build,
         installed_at=EXCLUDED.installed_at,
         report_version=EXCLUDED.report_version,
         report_build=EXCLUDED.report_build,
         reported_at=EXCLUDED.reported_at,
         heartbeat_at=EXCLUDED.heartbeat_at,
         hostname=EXCLUDED.hostname,
         hook_verify=EXCLUDED.hook_verify,
         grok_version=EXCLUDED.grok_version`,
      [
        username,
        row.version ?? null,
        row.build ?? null,
        row.installedAt ?? null,
        row.reportVersion ?? null,
        row.reportBuild ?? null,
        row.reportedAt ?? null,
        row.heartbeatAt ?? null,
        row.hostname ?? null,
        row.hookVerify ? JSON.stringify(row.hookVerify) : null,
        row.grokVersion ?? null,
      ],
    );
  }

  /** @param {any} row */
  async function insertLoginEventRow(row) {
    await query(
      `INSERT INTO login_events (id, created_at, username, ok, role, ip, user_agent)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (id) DO NOTHING`,
      [
        String(row.id || randomUUID()),
        String(row.createdAt || new Date().toISOString()),
        String(row.username || '—'),
        Boolean(row.ok),
        row.role ?? null,
        row.ip ?? null,
        row.userAgent ?? null,
      ],
    );
  }

  /** @param {any} row */
  async function insertReportEventRow(row) {
    const known = pickReportKnown(row);
    await query(
      `INSERT INTO report_events
        (id, created_at, operator_username, member_id, member_display_name, member_email,
         hostname, host_remark, plugin_version, plugin_build, ok, error, payload)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb)
       ON CONFLICT (id) DO NOTHING`,
      [
        known.id,
        known.createdAt,
        known.operatorUsername,
        known.memberId,
        known.memberDisplayName,
        known.memberEmail,
        known.hostname,
        known.hostRemark,
        known.pluginVersion,
        known.pluginBuild,
        known.ok,
        known.error,
        known.payload || '{}',
      ],
    );
  }

  /** @param {any} row */
  async function insertApplicationRow(row) {
    if (!row?.token) return;
    await query(
      `INSERT INTO applications (token, username, status, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (token) DO NOTHING`,
      [
        String(row.token),
        String(row.username || ''),
        String(row.status || 'pending'),
        String(row.createdAt || new Date().toISOString()),
        String(row.updatedAt || row.createdAt || new Date().toISOString()),
      ],
    );
  }

  return {
    async initSide() {
      await ensure();
      await migrateLegacyIfEmpty();
    },

    async loadPluginClientsMap() {
      const { rows } = await query('SELECT * FROM plugin_clients');
      /** @type {Record<string, any>} */
      const map = {};
      for (const row of rows) map[String(row.username)] = pluginRowFromDb(row);
      return map;
    },

    async savePluginClient(username, row) {
      await upsertPluginClientRow(username, row);
    },

    async deletePluginClient(username) {
      await query('DELETE FROM plugin_clients WHERE username = $1', [username]);
    },

    async insertLoginEvent(row) {
      await insertLoginEventRow(row);
    },

    async listLoginEvents(limit, offset = 0, search = null) {
      const params = [];
      const where = pgTextSearch(search, ['username', 'ip'], params);
      params.push(limit, Math.max(0, Number(offset) || 0));
      const { rows } = await query(
        `SELECT * FROM login_events${where} ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params,
      );
      return rows.map(loginRowFromDb);
    },

    /** 日志页分页要总数，不能只靠本页条数。 */
    async countLoginEvents(search = null) {
      const params = [];
      const where = pgTextSearch(search, ['username', 'ip'], params);
      const { rows } = await query(`SELECT COUNT(*)::int AS n FROM login_events${where}`, params);
      return Number(rows[0]?.n) || 0;
    },

    async insertReportEvent(row) {
      await insertReportEventRow(row);
    },

    async listReportEvents(limit, offset = 0, search = null) {
      const params = [];
      const where = pgTextSearch(
        search,
        ['operator_username', 'hostname', 'host_remark', 'member_display_name', 'member_email'],
        params,
      );
      params.push(limit, Math.max(0, Number(offset) || 0));
      const { rows } = await query(
        `SELECT * FROM report_events${where} ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params,
      );
      return rows.map(reportRowFromDb);
    },

    /** 日志页分页要总数。 */
    async countReportEvents(search = null) {
      const params = [];
      const where = pgTextSearch(
        search,
        ['operator_username', 'hostname', 'host_remark', 'member_display_name', 'member_email'],
        params,
      );
      const { rows } = await query(`SELECT COUNT(*)::int AS n FROM report_events${where}`, params);
      return Number(rows[0]?.n) || 0;
    },

    async listReportHostsSince(sinceIso) {
      const { rows } = await query(
        `SELECT member_id, min(hostname) AS hostname, operator_username, max(created_at) AS last_at,
                max(CASE WHEN plugin_build = 'cursor-hook' THEN created_at END) AS hook_at,
                sum(CASE WHEN plugin_build = 'cursor-hook' THEN 1 ELSE 0 END) AS hook_count,
                sum(CASE WHEN plugin_build = 'cursor-hook' THEN 0 ELSE 1 END) AS ide_count
         FROM report_events
         WHERE ok IS TRUE AND member_id IS NOT NULL AND hostname IS NOT NULL AND created_at >= $1
         GROUP BY member_id, lower(hostname), operator_username`,
        [sinceIso],
      );
      return rows.map(reportHostFromDb);
    },

    async deleteReportEventsForHost(memberId, hostname, sinceIso) {
      await query(
        'DELETE FROM report_events WHERE member_id = $1 AND lower(hostname) = lower($2) AND created_at >= $3',
        [memberId, hostname, sinceIso],
      );
    },

    async listApplications() {
      const { rows } = await query('SELECT * FROM applications ORDER BY updated_at DESC');
      return rows.map(appRowFromDb);
    },

    async upsertApplication(row) {
      await query(
        `INSERT INTO applications (token, username, status, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT(token) DO UPDATE SET
           username=EXCLUDED.username,
           status=EXCLUDED.status,
           updated_at=EXCLUDED.updated_at`,
        [row.token, row.username, row.status, row.createdAt, row.updatedAt],
      );
    },

    async getApplicationByToken(token) {
      const { rows } = await query('SELECT * FROM applications WHERE token = $1', [token]);
      return rows[0] ? appRowFromDb(rows[0]) : null;
    },

    async insertAppLog(row) {
      await query(
        `INSERT INTO app_logs (id, created_at, action, line, fields_json)
         VALUES ($1,$2,$3,$4,$5::jsonb)`,
        [row.id, row.createdAt, row.action, row.line, row.fieldsJson || '{}'],
      );
    },

    async listAppLogsForHydrate(sinceIso, limit = 2000) {
      const { rows } = await query(
        `SELECT * FROM app_logs WHERE created_at >= $1 AND action = ANY($2::text[])
         ORDER BY created_at DESC LIMIT $3`,
        [sinceIso, ['上报', '注册'], limit],
      );
      return rows.map((row) => ({
        createdAt: new Date(row.created_at).toISOString(),
        action: String(row.action),
        line: String(row.line || ''),
        fields: typeof row.fields_json === 'object' ? row.fields_json : parseJsonObject(row.fields_json),
      }));
    },

    async listAppLogs(limit = 200, actions = [], offset = 0, hookCheck = '', search = null) {
      const allowed = Array.isArray(actions) ? actions.filter(Boolean) : [];
      const params = [];
      const clauses = [];
      if (allowed.length) {
        params.push(allowed);
        clauses.push(`action = ANY($${params.length}::text[])`);
      }
      const hookClause = pgHookCheckClause(hookCheck);
      if (hookClause) clauses.push(hookClause);
      pgAppLogSearch(search, clauses, params);
      const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
      params.push(limit, Math.max(0, Number(offset) || 0));
      const { rows } = await query(
        `SELECT * FROM app_logs${where} ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params,
      );
      return rows.map((row) => ({
        id: String(row.id),
        createdAt: new Date(row.created_at).toISOString(),
        action: String(row.action),
        line: String(row.line || ''),
        fields: typeof row.fields_json === 'object' ? row.fields_json : parseJsonObject(row.fields_json),
      }));
    },

    /** 日志页分页要按类型（以及 Hook 检查筛选）计总数。 */
    async countAppLogs(actions = [], hookCheck = '', search = null) {
      const allowed = Array.isArray(actions) ? actions.filter(Boolean) : [];
      const params = [];
      const clauses = [];
      if (allowed.length) {
        params.push(allowed);
        clauses.push(`action = ANY($${params.length}::text[])`);
      }
      const hookClause = pgHookCheckClause(hookCheck);
      if (hookClause) clauses.push(hookClause);
      pgAppLogSearch(search, clauses, params);
      const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
      const { rows } = await query(`SELECT COUNT(*)::int AS n FROM app_logs${where}`, params);
      return Number(rows[0]?.n) || 0;
    },

    async pruneLoginEvents(max = LOGIN_EVENTS_MAX) {
      await query(
        `DELETE FROM login_events WHERE id NOT IN (
           SELECT id FROM login_events ORDER BY created_at DESC LIMIT $1
         )`,
        [max],
      );
    },

    async pruneReportEvents(max = REPORT_EVENTS_MAX) {
      await query(
        `DELETE FROM report_events WHERE id NOT IN (
           SELECT id FROM report_events ORDER BY created_at DESC LIMIT $1
         )`,
        [max],
      );
    },

    async pruneApplications(max = APPLICATIONS_MAX) {
      await query(
        `DELETE FROM applications WHERE token NOT IN (
           SELECT token FROM applications ORDER BY updated_at DESC LIMIT $1
         )`,
        [max],
      );
    },

    async pruneAppLogsBefore(isoCutoff) {
      await query('DELETE FROM app_logs WHERE created_at < $1', [isoCutoff]);
    },

    async pruneSwitchLogs(max = SWITCH_LOGS_MAX) {
      await query(
        `DELETE FROM account_switch_logs WHERE id NOT IN (
           SELECT id FROM account_switch_logs ORDER BY created_at DESC LIMIT $1
         )`,
        [max],
      );
    },

    async prunePresenceBefore(isoCutoff) {
      await query('DELETE FROM account_presence WHERE last_seen_at < $1', [isoCutoff]);
    },

    async listMemberSessions(memberId) {
      const { rows } = memberId
        ? await query('SELECT * FROM member_sessions WHERE member_id = $1 ORDER BY created_at ASC', [
            memberId,
          ])
        : await query('SELECT * FROM member_sessions ORDER BY created_at ASC');
      return rows.map(sessionRowFromDb);
    },

    async getMemberSession(id) {
      const { rows } = await query('SELECT * FROM member_sessions WHERE id = $1', [id]);
      return rows[0] ? sessionRowFromDb(rows[0]) : null;
    },

    async saveMemberSession(row) {
      await query(
        `INSERT INTO member_sessions (
           id, member_id, role, cookie_value, refresh_token, token_expires_at, status, last_error,
           occupied_hostname, occupied_username, reserved_until, ticket_id, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         ON CONFLICT (id) DO UPDATE SET
           member_id=EXCLUDED.member_id, role=EXCLUDED.role, cookie_value=EXCLUDED.cookie_value,
           refresh_token=EXCLUDED.refresh_token, token_expires_at=EXCLUDED.token_expires_at,
           status=EXCLUDED.status, last_error=EXCLUDED.last_error,
           occupied_hostname=EXCLUDED.occupied_hostname, occupied_username=EXCLUDED.occupied_username,
           reserved_until=EXCLUDED.reserved_until, ticket_id=EXCLUDED.ticket_id, updated_at=EXCLUDED.updated_at`,
        sessionRowParams(row),
      );
      const { rows } = await query('SELECT * FROM member_sessions WHERE id = $1', [row.id]);
      return rows[0] ? sessionRowFromDb(rows[0]) : row;
    },

    async deleteMemberSessions(memberId) {
      await query('DELETE FROM member_sessions WHERE member_id = $1', [memberId]);
    },

    async deleteMemberSession(id) {
      await query('DELETE FROM member_sessions WHERE id = $1', [id]);
    },

    async listSwitchApprovals(sinceIso) {
      const { rows } = await query(
        'SELECT * FROM switch_approvals WHERE created_at >= $1 ORDER BY created_at DESC',
        [sinceIso],
      );
      return rows.map(approvalRowFromDb);
    },

    async saveSwitchApproval(row) {
      await query(
        `INSERT INTO switch_approvals (id, member_id, requester, status, created_at, decided_by, decided_at, used_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (id) DO UPDATE SET
           status=EXCLUDED.status, decided_by=EXCLUDED.decided_by,
           decided_at=EXCLUDED.decided_at, used_at=EXCLUDED.used_at`,
        approvalRowParams(row),
      );
      await query('DELETE FROM switch_approvals WHERE created_at < $1', [approvalKeepSince()]);
    },

    async insertTurnUsage(rows, keepSinceMs) {
      if (rows.length) {
        const values = rows
          .map((_, i) => `(${Array.from({ length: 11 }, (__, j) => `$${i * 11 + j + 1}`).join(',')})`)
          .join(',');
        await query(
          `${TURN_USAGE_INSERT} VALUES ${values} ON CONFLICT (username, turn_id) DO NOTHING`,
          rows.flatMap(turnUsageParams),
        );
      }
      await query('DELETE FROM turn_usage WHERE ts_ms < $1', [keepSinceMs]);
    },

    async listTurnUsage(username, sinceMs) {
      const { rows } = await query('SELECT * FROM turn_usage WHERE username = $1 AND ts_ms >= $2', [
        username,
        sinceMs,
      ]);
      return rows.map(turnUsageFromDb);
    },

    async listTurnUsageForMember(memberId, sinceMs) {
      const { rows } = await query(
        'SELECT * FROM turn_usage WHERE member_id = $1 AND ts_ms >= $2 ORDER BY ts_ms DESC',
        [memberId, sinceMs],
      );
      return rows.map(turnUsageFromDb);
    },

    async listTurnUsageRange(startMs, endMs) {
      const { rows } = await query('SELECT * FROM turn_usage WHERE ts_ms >= $1 AND ts_ms < $2', [startMs, endMs]);
      return rows.map(turnUsageFromDb);
    },
  };
}

/** @param {Extract<SideCtx, { kind: 'file' }>} ctx */
function createFileApi(ctx) {
  const dataDir = ctx.dataDir || DATA_DIR;
  const paths = {
    plugin: path.join(dataDir, 'plugin-clients.json'),
    login: path.join(dataDir, 'login-events.json'),
    report: path.join(dataDir, 'report-events.json'),
    applications: path.join(dataDir, 'applications.json'),
    appLogs: path.join(dataDir, 'app-logs.json'),
    presence: path.join(dataDir, 'account-presence.json'),
    // 与 store-file 的 SWITCH_LOGS_PATH 对齐
    switchLogs: path.join(dataDir, 'switch-logs.json'),
    sessions: path.join(dataDir, 'member-sessions.json'),
    approvals: path.join(dataDir, 'switch-approvals.json'),
    turnUsage: path.join(dataDir, 'turn-usage.json'),
  };

  /** @param {string} file @param {any} fallback */
  async function readJson(file, fallback) {
    try {
      return JSON.parse(await readFile(file, 'utf8'));
    } catch {
      return fallback;
    }
  }

  /** @param {string} file @param {any} data */
  async function writeJson(file, data) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
  }

  /** 文件驱动没有 SQL，分页前先按类型和 Hook 检查结果筛。 */
  async function filterFileAppLogs(actions, hookCheck, search = null) {
    const rows = await readJson(paths.appLogs, []);
    const allowed = new Set(Array.isArray(actions) ? actions.filter(Boolean) : []);
    return (Array.isArray(rows) ? rows : [])
      .filter((r) => !allowed.size || allowed.has(r.action))
      .map((r) => ({
        id: String(r.id || ''),
        createdAt: String(r.createdAt || ''),
        action: String(r.action || ''),
        line: String(r.line || ''),
        fields: r.fields || parseJsonObject(r.fieldsJson),
      }))
      .filter((r) => {
        if (hookCheck !== 'ok' && hookCheck !== 'fail') return fileAppLogMatches(r, search);
        const passed = hookCheckLogPassed(r.fields);
        if (hookCheck === 'ok' ? !passed : passed) return false;
        return fileAppLogMatches(r, search);
      });
  }

  return {
    async initSide() {},

    async loadPluginClientsMap() {
      const parsed = await readJson(paths.plugin, {});
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    },

    async savePluginClient(username, row) {
      const map = await this.loadPluginClientsMap();
      map[username] = row;
      await writeJson(paths.plugin, map);
    },

    async deletePluginClient(username) {
      const map = await this.loadPluginClientsMap();
      delete map[username];
      await writeJson(paths.plugin, map);
    },

    async insertLoginEvent(row) {
      const rows = await readJson(paths.login, []);
      const list = Array.isArray(rows) ? rows : [];
      list.unshift(row);
      if (list.length > LOGIN_EVENTS_MAX) list.length = LOGIN_EVENTS_MAX;
      await writeJson(paths.login, list);
    },

    async listLoginEvents(limit, offset = 0, search = null) {
      const rows = await readJson(paths.login, []);
      const filtered = (Array.isArray(rows) ? rows : []).filter((r) =>
        fileRowMatchesSearch(r, search, ['username', 'ip']),
      );
      const start = Math.max(0, Number(offset) || 0);
      return filtered.slice(start, start + limit);
    },

    /** 日志页分页要总数。 */
    async countLoginEvents(search = null) {
      const rows = await readJson(paths.login, []);
      return (Array.isArray(rows) ? rows : []).filter((r) => fileRowMatchesSearch(r, search, ['username', 'ip']))
        .length;
    },

    async insertReportEvent(row) {
      const rows = await readJson(paths.report, []);
      const list = Array.isArray(rows) ? rows : [];
      list.unshift(row);
      if (list.length > REPORT_EVENTS_MAX) list.length = REPORT_EVENTS_MAX;
      await writeJson(paths.report, list);
    },

    async listReportEvents(limit, offset = 0, search = null) {
      const rows = await readJson(paths.report, []);
      const filtered = (Array.isArray(rows) ? rows : []).filter((r) =>
        fileRowMatchesSearch(r, search, [
          'operatorUsername',
          'hostname',
          'hostRemark',
          'memberDisplayName',
          'memberEmail',
        ]),
      );
      const start = Math.max(0, Number(offset) || 0);
      return filtered.slice(start, start + limit);
    },

    /** 日志页分页要总数。 */
    async countReportEvents(search = null) {
      const rows = await readJson(paths.report, []);
      return (Array.isArray(rows) ? rows : []).filter((r) =>
        fileRowMatchesSearch(r, search, [
          'operatorUsername',
          'hostname',
          'hostRemark',
          'memberDisplayName',
          'memberEmail',
        ]),
      ).length;
    },

    async listReportHostsSince(sinceIso) {
      const rows = await readJson(paths.report, []);
      const sinceMs = Date.parse(sinceIso);
      return (Array.isArray(rows) ? rows : [])
        .filter(
          (r) =>
            r.ok === true &&
            r.memberId &&
            r.hostname &&
            Date.parse(r.createdAt) >= sinceMs,
        )
        .map((r) => ({
          memberId: String(r.memberId),
          hostname: String(r.hostname),
          operatorUsername: r.operatorUsername ?? null,
          lastAt: r.createdAt,
          hookAt: r.pluginBuild === 'cursor-hook' ? r.createdAt : null,
          hookCount: r.pluginBuild === 'cursor-hook' ? 1 : 0,
          ideCount: r.pluginBuild === 'cursor-hook' ? 0 : 1,
        }));
    },

    async deleteReportEventsForHost(memberId, hostname, sinceIso) {
      const rows = await readJson(paths.report, []);
      const host = String(hostname).toLowerCase();
      const sinceMs = Date.parse(sinceIso);
      const list = (Array.isArray(rows) ? rows : []).filter(
        (r) =>
          !(
            r.memberId === memberId &&
            String(r.hostname || '').toLowerCase() === host &&
            Date.parse(r.createdAt) >= sinceMs
          ),
      );
      await writeJson(paths.report, list);
    },

    async listApplications() {
      const rows = await readJson(paths.applications, []);
      return Array.isArray(rows) ? rows : [];
    },

    async upsertApplication(row) {
      const rows = await this.listApplications();
      const idx = rows.findIndex((r) => r.token === row.token);
      if (idx >= 0) rows[idx] = row;
      else rows.unshift(row);
      if (rows.length > APPLICATIONS_MAX) rows.length = APPLICATIONS_MAX;
      await writeJson(paths.applications, rows);
    },

    async getApplicationByToken(token) {
      const rows = await this.listApplications();
      return rows.find((r) => r.token === token) || null;
    },

    async insertAppLog(row) {
      const rows = await readJson(paths.appLogs, []);
      const list = Array.isArray(rows) ? rows : [];
      list.unshift(row);
      if (list.length > 20000) list.length = 20000;
      await writeJson(paths.appLogs, list);
    },

    async listAppLogsForHydrate(sinceIso, limit = 2000) {
      const rows = await readJson(paths.appLogs, []);
      return (Array.isArray(rows) ? rows : [])
        .filter(
          (r) =>
            String(r.createdAt || '') >= sinceIso &&
            (r.action === '上报' || r.action === '注册'),
        )
        .slice(0, limit)
        .map((r) => ({
          createdAt: String(r.createdAt),
          action: String(r.action),
          line: String(r.line || ''),
          fields: r.fields || parseJsonObject(r.fieldsJson),
        }));
    },

    async listAppLogs(limit = 200, actions = [], offset = 0, hookCheck = '', search = null) {
      const filtered = await filterFileAppLogs(actions, hookCheck, search);
      const start = Math.max(0, Number(offset) || 0);
      return filtered.slice(start, start + limit);
    },

    /** 日志页分页要按类型（以及 Hook 检查筛选）计总数。 */
    async countAppLogs(actions = [], hookCheck = '', search = null) {
      return (await filterFileAppLogs(actions, hookCheck, search)).length;
    },

    async pruneLoginEvents(max = LOGIN_EVENTS_MAX) {
      const rows = await readJson(paths.login, []);
      const list = Array.isArray(rows) ? rows : [];
      if (list.length > max) {
        list.length = max;
        await writeJson(paths.login, list);
      }
    },

    async pruneReportEvents(max = REPORT_EVENTS_MAX) {
      const rows = await readJson(paths.report, []);
      const list = Array.isArray(rows) ? rows : [];
      if (list.length > max) {
        list.length = max;
        await writeJson(paths.report, list);
      }
    },

    async pruneApplications(max = APPLICATIONS_MAX) {
      const rows = await this.listApplications();
      if (rows.length > max) {
        rows.length = max;
        await writeJson(paths.applications, rows);
      }
    },

    async pruneAppLogsBefore(isoCutoff) {
      const rows = await readJson(paths.appLogs, []);
      const list = (Array.isArray(rows) ? rows : []).filter(
        (r) => String(r.createdAt || '') >= isoCutoff,
      );
      await writeJson(paths.appLogs, list);
    },

    async pruneSwitchLogs(max = SWITCH_LOGS_MAX) {
      const parsed = await readJson(paths.switchLogs, { logs: [] });
      const list = Array.isArray(parsed?.logs)
        ? parsed.logs
        : Array.isArray(parsed)
          ? parsed
          : [];
      if (list.length > max) {
        list.length = max;
        await writeJson(paths.switchLogs, { logs: list });
      }
    },

    async prunePresenceBefore(isoCutoff) {
      const map = await readJson(paths.presence, {});
      if (!map || typeof map !== 'object') return;
      for (const [key, row] of Object.entries(map)) {
        if (String(row?.lastSeenAt || '') < isoCutoff) delete map[key];
      }
      await writeJson(paths.presence, map);
    },

    async listMemberSessions(memberId) {
      const rows = await readJson(paths.sessions, []);
      const list = Array.isArray(rows) ? rows : [];
      return memberId ? list.filter((r) => r.memberId === memberId) : list;
    },

    async getMemberSession(id) {
      const rows = await this.listMemberSessions();
      return rows.find((r) => r.id === id) || null;
    },

    async saveMemberSession(row) {
      const rows = await this.listMemberSessions();
      const idx = rows.findIndex((r) => r.id === row.id);
      if (idx >= 0) rows[idx] = row;
      else rows.push(row);
      await writeJson(paths.sessions, rows);
      return row;
    },

    async deleteMemberSessions(memberId) {
      const rows = await this.listMemberSessions();
      await writeJson(
        paths.sessions,
        rows.filter((r) => r.memberId !== memberId),
      );
    },

    async deleteMemberSession(id) {
      const rows = await this.listMemberSessions();
      await writeJson(
        paths.sessions,
        rows.filter((r) => r.id !== id),
      );
    },

    async listSwitchApprovals(sinceIso) {
      const rows = await readJson(paths.approvals, []);
      return (Array.isArray(rows) ? rows : [])
        .filter((r) => String(r.createdAt || '') >= sinceIso)
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    },

    async saveSwitchApproval(row) {
      const keepSince = approvalKeepSince();
      const rows = (await this.listSwitchApprovals(keepSince)).filter((r) => r.id !== row.id);
      rows.unshift(row);
      await writeJson(paths.approvals, rows);
    },

    async insertTurnUsage(rows, keepSinceMs) {
      const prev = await readJson(paths.turnUsage, []);
      const merged = new Map();
      for (const row of [...(Array.isArray(prev) ? prev : []), ...rows]) {
        const key = `${row.username}\n${row.turnId}`;
        if (row.tsMs >= keepSinceMs && !merged.has(key)) merged.set(key, row);
      }
      await writeJson(paths.turnUsage, [...merged.values()]);
    },

    async listTurnUsage(username, sinceMs) {
      const rows = await readJson(paths.turnUsage, []);
      return (Array.isArray(rows) ? rows : []).filter((r) => r.username === username && r.tsMs >= sinceMs);
    },

    async listTurnUsageForMember(memberId, sinceMs) {
      const rows = await readJson(paths.turnUsage, []);
      return (Array.isArray(rows) ? rows : [])
        .filter((r) => r.memberId === memberId && r.tsMs >= sinceMs)
        .sort((x, y) => y.tsMs - x.tsMs);
    },

    async listTurnUsageRange(startMs, endMs) {
      const rows = await readJson(paths.turnUsage, []);
      return (Array.isArray(rows) ? rows : []).filter((r) => r.tsMs >= startMs && r.tsMs < endMs);
    },
  };
}

const TURN_USAGE_INSERT = `INSERT INTO turn_usage (username, turn_id, ts_ms, hostname, member_id, account, model,
  input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)`;

/** 列顺序须与 TURN_USAGE_INSERT 一致。 @param {any} row */
function turnUsageParams(row) {
  return [
    row.username,
    row.turnId,
    row.tsMs,
    row.hostname ?? null,
    row.memberId ?? null,
    row.account ?? null,
    row.model,
    row.inputTokens,
    row.outputTokens,
    row.cacheReadTokens,
    row.cacheWriteTokens,
  ];
}

/** PG 的 BIGINT 回来是字符串，汇总前统一成数字。 @param {any} row */
function turnUsageFromDb(row) {
  return {
    username: String(row.username),
    turnId: String(row.turn_id),
    tsMs: Number(row.ts_ms),
    hostname: row.hostname ?? null,
    memberId: row.member_id ?? null,
    account: row.account ?? null,
    model: String(row.model),
    inputTokens: Number(row.input_tokens) || 0,
    outputTokens: Number(row.output_tokens) || 0,
    cacheReadTokens: Number(row.cache_read_tokens) || 0,
    cacheWriteTokens: Number(row.cache_write_tokens) || 0,
  };
}

/** 审批记录只留 30 天，够查近期谁批了谁。 */
function approvalKeepSince() {
  return new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
}

/** @param {any} row */
function approvalRowParams(row) {
  return [
    row.id,
    row.memberId,
    row.requester,
    row.status,
    row.createdAt,
    row.decidedBy ?? null,
    row.decidedAt ?? null,
    row.usedAt ?? null,
  ];
}

/** @param {any} row */
function approvalRowFromDb(row) {
  return {
    id: String(row.id),
    memberId: String(row.member_id),
    requester: String(row.requester),
    status: String(row.status),
    createdAt: toIso(row.created_at),
    decidedBy: row.decided_by ?? null,
    decidedAt: toIso(row.decided_at),
    usedAt: toIso(row.used_at),
  };
}

/** @param {(sql: string) => void} run */
function ensureIndexes(run) {
  run(`CREATE INDEX IF NOT EXISTS idx_login_events_created ON login_events (created_at DESC)`);
  run(`CREATE INDEX IF NOT EXISTS idx_report_events_created ON report_events (created_at DESC)`);
  run(
    `CREATE INDEX IF NOT EXISTS idx_report_events_member_created ON report_events (member_id, created_at DESC)`,
  );
  run(
    `CREATE INDEX IF NOT EXISTS idx_applications_user_updated ON applications (username, updated_at DESC)`,
  );
  run(`CREATE INDEX IF NOT EXISTS idx_app_logs_created ON app_logs (created_at DESC)`);
  run(
    `CREATE INDEX IF NOT EXISTS idx_app_logs_action_created ON app_logs (action, created_at DESC)`,
  );
  run(
    `CREATE INDEX IF NOT EXISTS idx_account_presence_member ON account_presence (member_id)`,
  );
  run(
    `CREATE INDEX IF NOT EXISTS idx_account_presence_seen ON account_presence (last_seen_at)`,
  );
  run(
    `CREATE INDEX IF NOT EXISTS idx_switch_logs_created ON account_switch_logs (created_at DESC)`,
  );
  run(
    `CREATE INDEX IF NOT EXISTS idx_switch_logs_operator ON account_switch_logs (operator_username, created_at DESC)`,
  );
  run(
    `CREATE INDEX IF NOT EXISTS idx_switch_logs_member ON account_switch_logs (member_id, created_at DESC)`,
  );
  run(`CREATE INDEX IF NOT EXISTS idx_members_updated ON members (updated_at)`);
}

/** @param {(sql: string) => Promise<any>} query */
async function ensureIndexesPg(query) {
  await query(`CREATE INDEX IF NOT EXISTS idx_login_events_created ON login_events (created_at DESC)`);
  await query(
    `CREATE INDEX IF NOT EXISTS idx_report_events_created ON report_events (created_at DESC)`,
  );
  await query(
    `CREATE INDEX IF NOT EXISTS idx_report_events_member_created ON report_events (member_id, created_at DESC)`,
  );
  await query(
    `CREATE INDEX IF NOT EXISTS idx_applications_user_updated ON applications (username, updated_at DESC)`,
  );
  await query(`CREATE INDEX IF NOT EXISTS idx_app_logs_created ON app_logs (created_at DESC)`);
  await query(
    `CREATE INDEX IF NOT EXISTS idx_app_logs_action_created ON app_logs (action, created_at DESC)`,
  );
  await query(
    `CREATE INDEX IF NOT EXISTS idx_account_presence_member ON account_presence (member_id)`,
  );
  await query(
    `CREATE INDEX IF NOT EXISTS idx_account_presence_seen ON account_presence (last_seen_at)`,
  );
  await query(
    `CREATE INDEX IF NOT EXISTS idx_switch_logs_created ON account_switch_logs (created_at DESC)`,
  );
  await query(
    `CREATE INDEX IF NOT EXISTS idx_switch_logs_operator ON account_switch_logs (operator_username, created_at DESC)`,
  );
  await query(
    `CREATE INDEX IF NOT EXISTS idx_switch_logs_member ON account_switch_logs (member_id, created_at DESC)`,
  );
  await query(`CREATE INDEX IF NOT EXISTS idx_members_updated ON members (updated_at)`);
}

/** @param {string} name */
async function readLegacyJsonObject(name) {
  try {
    const parsed = JSON.parse(await readFile(path.join(DATA_DIR, name), 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** @param {string} name */
async function readLegacyJsonArray(name) {
  try {
    const parsed = JSON.parse(await readFile(path.join(DATA_DIR, name), 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** @param {string} name */
async function renameLegacy(name) {
  const file = path.join(DATA_DIR, name);
  try {
    await rename(file, `${file}.migrated`);
  } catch {
    /* 无文件或已迁过 */
  }
}

/** @param {any} row */
function sessionRowFromDb(row) {
  return {
    id: String(row.id),
    memberId: String(row.member_id || row.memberId || ''),
    role: String(row.role || 'seat'),
    cookieValue: String(row.cookie_value || row.cookieValue || ''),
    refreshToken: row.refresh_token ?? row.refreshToken ?? null,
    tokenExpiresAt: toIso(row.token_expires_at || row.tokenExpiresAt),
    status: String(row.status || 'idle'),
    lastError: row.last_error ?? row.lastError ?? null,
    occupiedHostname: row.occupied_hostname ?? row.occupiedHostname ?? null,
    occupiedUsername: row.occupied_username ?? row.occupiedUsername ?? null,
    reservedUntil: toIso(row.reserved_until || row.reservedUntil),
    ticketId: row.ticket_id ?? row.ticketId ?? null,
    createdAt: toIso(row.created_at || row.createdAt) || new Date().toISOString(),
    updatedAt: toIso(row.updated_at || row.updatedAt) || new Date().toISOString(),
  };
}

/** @param {any} row */
function sessionRowParams(row) {
  return [
    row.id,
    row.memberId,
    row.role,
    row.cookieValue,
    row.refreshToken ?? null,
    row.tokenExpiresAt ?? null,
    row.status,
    row.lastError ?? null,
    row.occupiedHostname ?? null,
    row.occupiedUsername ?? null,
    row.reservedUntil ?? null,
    row.ticketId ?? null,
    row.createdAt,
    row.updatedAt,
  ];
}

/** @param {any} row */
function pluginRowFromDb(row) {
  return {
    version: row.version ?? null,
    build: row.build ?? null,
    installedAt: toIso(row.installed_at),
    reportVersion: row.report_version ?? null,
    reportBuild: row.report_build ?? null,
    reportedAt: toIso(row.reported_at),
    heartbeatAt: toIso(row.heartbeat_at),
    hostname: row.hostname ?? null,
    hookVerify: parseHookVerify(row.hook_verify),
    grokVersion: row.grok_version ?? null,
  };
}

/** @param {unknown} raw */
function parseHookVerify(raw) {
  const obj = parseJsonObject(raw);
  if (!obj || typeof obj !== 'object' || !obj.reason) return null;
  return {
    at: obj.at ? toIso(obj.at) : null,
    ok: obj.ok === true,
    reason: String(obj.reason),
    detail: obj.detail != null ? String(obj.detail) : null,
    source: obj.source === 'hook' || obj.source === 'ide' ? obj.source : null,
  };
}

/** @param {any} row */
function loginRowFromDb(row) {
  return {
    id: String(row.id),
    username: String(row.username),
    ok: Boolean(row.ok),
    role: row.role ?? null,
    ip: row.ip ?? null,
    userAgent: row.user_agent ?? null,
    createdAt: toIso(row.created_at) || new Date().toISOString(),
  };
}

/** @param {any} row */
function reportRowFromDb(row) {
  const payload = typeof row.payload === 'object' ? row.payload : parseJsonObject(row.payload);
  return {
    id: String(row.id),
    createdAt: toIso(row.created_at) || new Date().toISOString(),
    operatorUsername: row.operator_username ?? null,
    memberId: row.member_id ?? null,
    memberDisplayName: row.member_display_name ?? null,
    memberEmail: row.member_email ?? null,
    hostname: row.hostname ?? null,
    hostRemark: row.host_remark ?? null,
    pluginVersion: row.plugin_version ?? null,
    pluginBuild: row.plugin_build ?? null,
    ok: row.ok == null ? null : Boolean(row.ok),
    error: row.error ?? null,
    ...payload,
  };
}

/** @param {any} row */
function reportHostFromDb(row) {
  return {
    memberId: String(row.member_id),
    hostname: String(row.hostname),
    operatorUsername: row.operator_username ?? null,
    lastAt: toIso(row.last_at),
    hookAt: toIso(row.hook_at),
    hookCount: Number(row.hook_count) || 0,
    ideCount: Number(row.ide_count) || 0,
  };
}

/** @param {any} row */
function appRowFromDb(row) {
  return {
    token: String(row.token),
    username: String(row.username),
    status: String(row.status),
    createdAt: toIso(row.created_at) || new Date().toISOString(),
    updatedAt: toIso(row.updated_at) || new Date().toISOString(),
  };
}

/** @param {any} input */
function pickReportKnown(input) {
  const {
    id,
    createdAt,
    operatorUsername,
    memberId,
    memberDisplayName,
    memberEmail,
    hostname,
    hostRemark,
    pluginVersion,
    pluginBuild,
    ok,
    error,
    ...rest
  } = input || {};
  return {
    id: String(id || randomUUID()),
    createdAt: String(createdAt || new Date().toISOString()),
    operatorUsername: operatorUsername != null ? String(operatorUsername) : null,
    memberId: memberId != null ? String(memberId) : null,
    memberDisplayName: memberDisplayName != null ? String(memberDisplayName) : null,
    memberEmail: memberEmail != null ? String(memberEmail) : null,
    hostname: hostname != null ? String(hostname) : null,
    hostRemark: hostRemark != null ? String(hostRemark) : null,
    pluginVersion: pluginVersion != null ? String(pluginVersion) : null,
    pluginBuild: pluginBuild != null ? String(pluginBuild) : null,
    ok: ok == null ? null : Boolean(ok),
    error: error != null ? String(error) : null,
    payload: Object.keys(rest).length ? JSON.stringify(rest) : null,
  };
}

/** @param {unknown} raw */
function parseJsonObject(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return /** @type {Record<string, unknown>} */ (raw);
  try {
    const parsed = JSON.parse(String(raw));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** @param {unknown} v */
function toIso(v) {
  if (v == null) return null;
  if (v instanceof Date) return v.toISOString();
  const s = String(v);
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t).toISOString() : s;
}

/**
 * 构造一条应用日志行（供 writeAppLog 落库）。
 * @param {string} action
 * @param {Record<string, unknown>} fields
 * @param {string} line
 */
export function buildAppLogRow(action, fields, line) {
  return {
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    action: String(action || ''),
    line: String(line || ''),
    fieldsJson: JSON.stringify(fields || {}),
    fields,
  };
}

/** 生成注册申请 token。 */
export function newApplicationToken() {
  return randomBytes(24).toString('base64url');
}

/**
 * 尝试导入旧按日文本日志里的上报行到 app_logs（仅当库中尚无 app_logs 时由调用方决定）。
 * 这里只提供读文本解析，真正写入由 api.insertAppLog。
 * @param {number} [retentionDays]
 */
export async function readLegacyTextLogLines(retentionDays = 7) {
  const logDir = path.join(DATA_DIR, 'log');
  let names = [];
  try {
    names = await readdir(logDir);
  } catch {
    return [];
  }
  const cutoff = Date.now() - retentionDays * 86400000;
  /** @type {Array<{ createdAt: string, action: string, line: string, fields: Record<string, unknown> }>} */
  const out = [];
  for (const name of names.sort().reverse()) {
    if (!/^\d{4}-\d{2}-\d{2}\.log$/.test(name)) continue;
    let text = '';
    try {
      text = await readFile(path.join(logDir, name), 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      if (!line) continue;
      const time = line.match(/^\[([^\]]+)\]/)?.[1];
      const action = line.match(/\]\s*\[([^\]]+)\]/)?.[1];
      if (!time || !action) continue;
      const createdAt = new Date(time.replace(' ', 'T')).toISOString();
      if (Date.parse(createdAt) < cutoff) continue;
      out.push({ createdAt, action, line, fields: {} });
    }
  }
  return out;
}
