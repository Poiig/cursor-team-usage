#!/usr/bin/env node
/**
 * Cursor Hook：读本机登录态 → POST 看板 /api/agent/report。
 * 打开即报（sessionStart / workspaceOpen）；不节流，每次触发都交给后台立刻 POST。
 * 每轮对话结束（stop）只在本机落盘，触发日志和用量由同一个后台进程补发。
 * 上报成功后可后台检查看板插件版本，经 cursor CLI 安装（Win/mac/Linux），
 * 装完把新扩展里的 hook 脚本覆盖到 ~/.cursor/ctu-presence，下次打开用新脚本。
 * 与扩展共用 ~/.cursor/ctu-presence/report.state.json，供 IDE 备份上报让路。
 * Win/mac/Linux：入口分别走 run-report.cmd / .sh；密文解密与扩展同口径。
 */
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import http from 'node:http';
import https from 'node:https';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
  unlinkSync,
  statSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * 扩展包里依赖在上两级；落到用户插件目录后在上一级。先找近的，避免扫到别的副本。
 * @param {string} name
 */
async function loadHookDep(name) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const rel of ['..', '../..']) {
    const candidate = path.join(here, rel, name);
    if (existsSync(candidate)) return import(pathToFileURL(candidate).href);
  }
  throw new Error(`找不到依赖 ${name}`);
}

const fileLog = await loadHookDep('ctu-file-log.mjs');
const skip = await loadHookDep('presence-skip.mjs');
const userHooks = await loadHookDep('presence-user-hooks.mjs');
const { CTU_DATA_DIR, CTU_LOG_RETENTION_DAYS, ctuLog, pruneCtuLogs, recentCtuErrorLogs } = fileLog;
const {
  HOOK_UPDATE_CHECK_MIN_INTERVAL_MS,
  cursorCliFromNodeExecPath,
  cursorCliSpawnSpec,
  cursorCliWellKnownPaths,
  cursorHelperNodeFromCliPath,
  cursorHelperNodeFromCursorExe,
  cursorHelperNodeWellKnownPaths,
  isNewerVersion,
  pickCursorCliFromLookup,
  reporterInstallFolderName,
  resolveWindowsCursorCli,
  shouldSkipByLastOk,
} = skip;
const { findNewestReporterExtensionRoot, syncPresenceUserHooks, syncPresenceUserHooksIfNewer } = userHooks;

const HOOK_DIR = path.dirname(fileURLToPath(import.meta.url));
const HOOK_SCRIPT = fileURLToPath(import.meta.url);
const DATA_DIR = CTU_DATA_DIR;
const STATE = path.join(DATA_DIR, 'report.state.json');
const VERIFY_RESULT = path.join(DATA_DIR, 'hook-verify.json');
const TURN_USAGE_DIR = path.join(DATA_DIR, 'turn-usage');
const TURN_USAGE_FLUSH_LOCK = path.join(DATA_DIR, 'turn-usage.flush.lock');
const BUILD_INFO_CACHE = path.join(DATA_DIR, 'build-info.path');
const TURN_USAGE_WINDOW_MS = 24 * 60 * 60 * 1000;
const FLUSH_LOCK_STALE_MS = 2 * 60 * 1000;
/** 后台等上一轮补发结束的上限，避免新一轮用量空等下一次 Hook。 */
const FLUSH_LOCK_WAIT_MS = 20_000;
/** 对话结束不能为了读库卡住；锁冲突就只用事件里的邮箱。 */
const TURN_ACCOUNT_BUSY_MS = 400;
/** 须不超过服务端单批上限。 */
const TURN_USAGE_BATCH = 100;
/** IDE 每日首次上报时拉起本脚本做自检，不写席位。 */
const VERIFYING = process.env.CTU_HOOK_VERIFY === '1';
/** 同一失败原因 10 分钟内不重复上报，避免 sessionStart/workspaceOpen 刷屏。 */
const HOOK_ERROR_REPORT_MS = 10 * 60 * 1000;
/** 当前 Hook 事件名，失败上报时带上便于对日志。 */
let currentHookEvent = process.env.CTU_HOOK_EVENT || '';
const UPDATE_LOCK = path.join(DATA_DIR, 'update.lock');
const UPDATE_CHECK_MS =
  Number(process.env.CTU_HOOK_UPDATE_CHECK_MS) || HOOK_UPDATE_CHECK_MIN_INTERVAL_MS;
const UPDATE_LOCK_STALE_MS = 10 * 60 * 1000;
const SAFE_PREFIX = 'cursor-safe-storage:v1:';
const WIN_VERSION = 'v10';
const WIN_NONCE_LEN = 12;
const WIN_TAG_LEN = 16;
const WIN_KEY_LEN = 32;
const DPAPI_PREFIX = 'DPAPI';
const MAC_SALT = 'saltysalt';
const MAC_ITERATIONS = 1003;
const MAC_KEY_LEN = 16;
const MAC_IV = Buffer.alloc(16, 0x20);
const MIN_NODE_MAJOR = 16;
const SQLJS_MAX_BYTES = 400 * 1024 * 1024;
const BUSY_RETRY_TOTAL_MS = 8_000;

/** @type {Buffer | null | undefined} */
let cachedOsCryptKey;

function ensureDataDir() {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
  } catch {
    /* ignore */
  }
}

function log(line) {
  ctuLog('info', 'hook', line);
  try {
    process.stderr.write(`[hook] ${line}\n`);
  } catch {
    /* ignore */
  }
}

function nodeMajor() {
  const m = String(process.versions.node || '').split('.')[0];
  return Number(m) || 0;
}

function readStdin() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) {
      resolve(null);
      return;
    }
    const chunks = [];
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve(null);
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve(null);
      }
    };
    process.stdin.on('data', (c) => chunks.push(c));
    process.stdin.on('end', done);
    process.stdin.on('error', () => done());
    setTimeout(done, 2000);
  });
}

/** @param {string} p */
function readBuildInfoFile(p) {
  if (!p || !existsSync(p)) return null;
  try {
    const j = JSON.parse(readFileSync(p, 'utf8'));
    if (j.apiBaseUrl && j.accessKey && j.operatorUsername && j.operatorProof) {
      return { ...j, path: p };
    }
  } catch {
    /* 坏文件当没找到 */
  }
  return null;
}

/** 升级后旧扩展目录常还在，缓存路径仍可读，必须和副本、已装扩展比版本。 */
function findBuildInfo() {
  let found = null;
  const take = (p) => {
    const info = readBuildInfoFile(p);
    if (info && (!found || isNewerVersion(String(info.version || ''), String(found.version || '')))) {
      found = info;
    }
  };

  try {
    take(readFileSync(BUILD_INFO_CACHE, 'utf8').trim());
  } catch {
    /* 无缓存再扫 */
  }

  const pluginRoot = process.env.CURSOR_PLUGIN_ROOT || '';
  if (pluginRoot) {
    take(path.join(pluginRoot, '..', 'build-info.json'));
    take(path.join(pluginRoot, 'build-info.json'));
  }
  // .../extension/cursor-plugin/hooks → 扩展根目录 build-info.json
  take(path.join(HOOK_DIR, '..', '..', 'build-info.json'));
  take(path.join(HOOK_DIR, '..', 'build-info.json'));

  const roots = [
    path.join(os.homedir(), '.cursor', 'extensions'),
    path.join(os.homedir(), '.vscode', 'extensions'),
  ];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const d of readdirSync(root)) {
      if (d.startsWith('poiig.cursor-team-usage-reporter-')) {
        take(path.join(root, d, 'build-info.json'));
      }
    }
  }
  if (found) {
    try {
      ensureDataDir();
      writeFileSync(BUILD_INFO_CACHE, `${found.path}\n`);
    } catch {
      /* 缓存失败下次再扫 */
    }
  }
  return found;
}

function vscdbPath() {
  if (process.platform === 'darwin') {
    return path.join(
      os.homedir(),
      'Library',
      'Application Support',
      'Cursor',
      'User',
      'globalStorage',
      'state.vscdb',
    );
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'Cursor', 'User', 'globalStorage', 'state.vscdb');
  }
  return path.join(os.homedir(), '.config', 'Cursor', 'User', 'globalStorage', 'state.vscdb');
}

function candidateLocalStatePaths() {
  const home = os.homedir();
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return [path.join(appData, 'Cursor', 'Local State')];
  }
  if (process.platform === 'darwin') {
    return [path.join(home, 'Library', 'Application Support', 'Cursor', 'Local State')];
  }
  return [path.join(home, '.config', 'Cursor', 'Local State')];
}

function winPowerShellExe() {
  return path.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
}

/** Windows DPAPI CurrentUser 解包。 */
function windowsDpapiUnprotect(blob) {
  const b64 = blob.toString('base64');
  const ps = [
    'Add-Type -AssemblyName System.Security',
    `$bytes = [Convert]::FromBase64String('${b64}')`,
    '$plain = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Convert]::ToBase64String($plain)',
  ].join('; ');
  const r = spawnSync(
    winPowerShellExe(),
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
    { encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 4 * 1024 * 1024 },
  );
  if (r.error || r.status !== 0) {
    throw new Error(`DPAPI 解包失败：${r.stderr || r.stdout || r.error?.message || 'unknown'}`);
  }
  return Buffer.from(String(r.stdout || '').trim(), 'base64');
}

function loadWindowsOsCryptKey() {
  const localStatePath = candidateLocalStatePaths().find((p) => existsSync(p));
  if (!localStatePath) throw new Error('未找到 Cursor Local State');
  const parsed = JSON.parse(readFileSync(localStatePath, 'utf8'));
  const encKeyB64 = parsed?.os_crypt?.encrypted_key;
  if (!encKeyB64) throw new Error('Local State 无 os_crypt.encrypted_key');
  const encKey = Buffer.from(encKeyB64, 'base64');
  if (encKey.subarray(0, DPAPI_PREFIX.length).toString('latin1') !== DPAPI_PREFIX) {
    throw new Error(`os_crypt 前缀异常：${encKey.subarray(0, 5).toString('latin1')}`);
  }
  const key = windowsDpapiUnprotect(encKey.subarray(DPAPI_PREFIX.length));
  if (key.length !== WIN_KEY_LEN) {
    throw new Error(`os_crypt 密钥长度 ${key.length}，期望 ${WIN_KEY_LEN}`);
  }
  return key;
}

/** @param {Buffer} payload @param {Buffer} key32 */
export function decryptWindowsV10(payload, key32) {
  if (payload.subarray(0, 3).toString('latin1') !== WIN_VERSION) {
    throw new Error(`非 v10 信封：${payload.subarray(0, 3).toString('latin1')}`);
  }
  if (payload.length < 3 + WIN_NONCE_LEN + WIN_TAG_LEN) {
    throw new Error('v10 密文过短');
  }
  const nonce = payload.subarray(3, 3 + WIN_NONCE_LEN);
  const tag = payload.subarray(payload.length - WIN_TAG_LEN);
  const ciphertext = payload.subarray(3 + WIN_NONCE_LEN, payload.length - WIN_TAG_LEN);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key32, nonce);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

/** @param {Buffer} payload @param {string} password */
export function decryptMacV10(payload, password) {
  if (payload.subarray(0, 3).toString('latin1') !== WIN_VERSION) {
    throw new Error(`非 v10 信封：${payload.subarray(0, 3).toString('latin1')}`);
  }
  const key = crypto.pbkdf2Sync(password, MAC_SALT, MAC_ITERATIONS, MAC_KEY_LEN, 'sha1');
  const decipher = crypto.createDecipheriv('aes-128-cbc', key, MAC_IV);
  const body = payload.subarray(3);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
}

/** @param {Buffer} payload */
export function decryptLinuxPeanutsV10(payload) {
  if (payload.subarray(0, 3).toString('latin1') !== WIN_VERSION) {
    throw new Error(`非 v10 信封：${payload.subarray(0, 3).toString('latin1')}`);
  }
  const key = crypto.pbkdf2Sync('peanuts', MAC_SALT, 1, MAC_KEY_LEN, 'sha1');
  const decipher = crypto.createDecipheriv('aes-128-cbc', key, MAC_IV);
  const body = payload.subarray(3);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
}

/** 最近一次解开失败原因，给检查详情；失败密钥也缓存，避免同进程反复打 DPAPI。 */
let lastUnwrapError = null;

function resolveOsCryptKey() {
  if (cachedOsCryptKey !== undefined) return cachedOsCryptKey;
  try {
    if (process.platform === 'win32') {
      cachedOsCryptKey = loadWindowsOsCryptKey();
      return cachedOsCryptKey;
    }
  } catch (e) {
    cachedOsCryptKey = null;
    lastUnwrapError = e?.message || String(e);
    return null;
  }
  cachedOsCryptKey = null;
  lastUnwrapError = '当前平台读不到系统密钥';
  return null;
}

/**
 * 明文原样返回；密文按平台解开（与扩展 cursorSafeStorage 同口径）。
 * @param {string | null | undefined} raw
 * @returns {string | null}
 */
export function unwrapCursorAuthToken(raw) {
  lastUnwrapError = null;
  if (!raw) return null;
  if (!raw.startsWith(SAFE_PREFIX)) return raw;

  const payload = Buffer.from(raw.slice(SAFE_PREFIX.length), 'base64');
  try {
    if (process.platform === 'win32') {
      const key = resolveOsCryptKey();
      if (!key) {
        lastUnwrapError = lastUnwrapError || '无法读取系统密钥';
        return null;
      }
      return decryptWindowsV10(payload, key);
    }
    if (process.platform === 'darwin') {
      const r = spawnSync(
        'security',
        ['find-generic-password', '-w', '-s', 'Cursor Safe Storage', '-a', 'Cursor Key'],
        { encoding: 'utf8', timeout: 10000 },
      );
      if (r.error || r.status !== 0) {
        throw new Error(`读取 Keychain 失败：${r.stderr || r.stdout || r.error?.message || 'unknown'}`);
      }
      const password = String(r.stdout || '').replace(/\r?\n$/, '');
      if (!password) throw new Error('Keychain 口令为空');
      return decryptMacV10(payload, password);
    }
    return decryptLinuxPeanutsV10(payload);
  } catch (e) {
    lastUnwrapError = e?.message || String(e);
    return null;
  }
}

/** 读本机 Grok Build 应用版本；Hook 可能跑在 helper node 或 PATH node 下。 */
export function grokBuildVersion() {
  const files = [path.resolve(path.dirname(process.execPath), '..', '..', 'product.json')];
  if (process.platform === 'darwin') {
    files.push('/Applications/Grok Build.app/Contents/Resources/app/product.json');
    files.push('/Applications/Cursor.app/Contents/Resources/app/product.json');
  } else if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || '';
    const pf = process.env.ProgramFiles || '';
    files.push(path.join(local, 'Programs', 'cursor', 'resources', 'app', 'product.json'));
    files.push(path.join(local, 'Programs', 'Grok Build', 'resources', 'app', 'product.json'));
    files.push(path.join(pf, 'Cursor', 'resources', 'app', 'product.json'));
    files.push(path.join(pf, 'Grok Build', 'resources', 'app', 'product.json'));
  } else {
    files.push('/usr/share/cursor/resources/app/product.json');
    files.push(path.join(os.homedir(), '.local', 'share', 'cursor', 'resources', 'app', 'product.json'));
  }
  for (const file of files) {
    if (!file || !existsSync(file)) continue;
    try {
      const version = String(JSON.parse(readFileSync(file, 'utf8'))?.version || '').trim();
      if (version) return version;
    } catch {
      /* 下一个候选 */
    }
  }
  return '';
}

function resolveSqlite3() {
  const candidates = ['/usr/bin/sqlite3', '/opt/homebrew/bin/sqlite3', 'sqlite3'];
  for (const bin of candidates) {
    if (bin !== 'sqlite3' && !existsSync(bin)) continue;
    const r = spawnSync(bin, ['-version'], { encoding: 'utf8', timeout: 5000 });
    if (r.status === 0) return bin;
  }
  return null;
}

function readAuthValueViaSqlite3(dbPath, key) {
  const bin = resolveSqlite3();
  if (!bin) return null;
  const esc = String(key).replace(/'/g, "''");
  const sql = `SELECT value FROM ItemTable WHERE key = '${esc}'`;
  let r = spawnSync(bin, [dbPath, '-readonly', '-batch', sql], {
    encoding: 'utf8',
    timeout: 10000,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (r.status !== 0) {
    r = spawnSync(bin, [dbPath, '-batch', sql], {
      encoding: 'utf8',
      timeout: 10000,
      maxBuffer: 4 * 1024 * 1024,
    });
  }
  if (r.status !== 0) return null;
  const line = String(r.stdout || '').replace(/\r?\n$/, '');
  return line || null;
}

async function withBusyRetry(fn, totalMs = BUSY_RETRY_TOTAL_MS) {
  const deadline = Date.now() + totalMs;
  for (;;) {
    try {
      return await fn();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!/locked|busy/i.test(msg) || Date.now() >= deadline) throw e;
      await new Promise((r) => setTimeout(r, 150));
    }
  }
}

/** @type {Promise<{ DatabaseSync: new (path: string, opts?: object) => any } | null> | null} */
let nodeSqliteLoad = null;

/** @returns {Promise<{ DatabaseSync: new (path: string, opts?: object) => any } | null>} */
function loadNodeSqlite() {
  if (!nodeSqliteLoad) {
    nodeSqliteLoad = import('node:sqlite').catch(() => null);
  }
  return nodeSqliteLoad;
}

/** @param {any} sqlite @param {string} dbPath @param {string[]} keys */
function readAuthValuesViaNodeSqlite(sqlite, dbPath, keys) {
  const db = new sqlite.DatabaseSync(dbPath, { readOnly: true, timeout: 200 });
  try {
    const stmt = db.prepare('SELECT value FROM ItemTable WHERE key = ?');
    /** @type {Record<string, string | null>} */
    const out = {};
    for (const key of keys) {
      const row = stmt.get(key);
      out[key] = row?.value != null ? String(row.value) : null;
    }
    return out;
  } finally {
    db.close();
  }
}

/** sql.js 要把整个 vscdb 读进内存，同一轮只加载一次。 @param {string} dbPath @param {string[]} keys */
async function readAuthValuesViaSqlJs(dbPath, keys) {
  const wasmPath = path.join(HOOK_DIR, '..', '..', 'dist', 'sql-wasm-inline.js');
  if (!existsSync(wasmPath)) return null;
  try {
    if (statSync(dbPath).size > SQLJS_MAX_BYTES) return null;
    const require = createRequire(import.meta.url);
    const initSqlJs = require(wasmPath);
    const SQL = await initSqlJs();
    const db = new SQL.Database(new Uint8Array(readFileSync(dbPath)));
    try {
      /** @type {Record<string, string | null>} */
      const out = {};
      const stmt = db.prepare('SELECT value FROM ItemTable WHERE key = $k');
      for (const key of keys) {
        stmt.bind({ $k: key });
        let value = null;
        if (stmt.step()) {
          const row = stmt.getAsObject();
          if (row?.value != null) value = String(row.value);
        }
        stmt.reset();
        out[key] = value;
      }
      stmt.free();
      return out;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/**
 * 优先 node:sqlite（Cursor helpers Node 自带），再 sql.js / sqlite3 CLI。
 * @param {string} dbPath
 * @param {string[]} keys
 * @param {number} [busyMs]
 */
async function readAuthValues(dbPath, keys, busyMs = BUSY_RETRY_TOTAL_MS) {
  /** @type {Record<string, string | null>} */
  const empty = Object.fromEntries(keys.map((key) => [key, null]));
  const sqlite = await loadNodeSqlite();
  if (sqlite) {
    try {
      return await withBusyRetry(() => readAuthValuesViaNodeSqlite(sqlite, dbPath, keys), busyMs);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!/locked|busy/i.test(msg)) {
        /* 非锁错误再试旁路 */
      } else {
        log(`warn: sqlite busy ${msg}`);
        return empty;
      }
    }
  }

  const viaSqlJs = await readAuthValuesViaSqlJs(dbPath, keys);
  if (viaSqlJs) return viaSqlJs;

  const out = { ...empty };
  for (const key of keys) out[key] = readAuthValueViaSqlite3(dbPath, key);
  return out;
}

async function readAuthValue(dbPath, key) {
  const values = await readAuthValues(dbPath, [key]);
  return values[key];
}

function decodeJwt(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

function userIdFromSub(sub) {
  const i = String(sub).indexOf('|');
  return i >= 0 ? String(sub).slice(i + 1) : String(sub);
}

function readState() {
  try {
    return JSON.parse(readFileSync(STATE, 'utf8'));
  } catch {
    return {};
  }
}

/** @param {string} rawToken */
function tokenFingerprint(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken)).digest('hex');
}

/**
 * 同一枚登录票不必每次打开都解密。票变了或过期就重新解。
 * @param {string} rawToken
 */
function cachedAuthIdentity(rawToken) {
  const cached = readState().authIdentity;
  if (!cached || cached.tokenHash !== tokenFingerprint(rawToken) || !cached.userId) return null;
  if (typeof cached.exp === 'number' && cached.exp * 1000 < Date.now()) return null;
  return cached;
}

/**
 * @param {string} rawToken
 * @param {string} userId
 * @param {number} [exp]
 */
function rememberAuthIdentity(rawToken, userId, exp) {
  writeState({
    authIdentity: {
      tokenHash: tokenFingerprint(rawToken),
      userId,
      exp: typeof exp === 'number' ? exp : 0,
    },
  });
}

/** 打开会话的上报丢到后台，Cursor 这边只负责把事件交出去。 */
function schedulePresenceReport(hook) {
  try {
    ensureDataDir();
    const file = path.join(DATA_DIR, `presence-${process.pid}-${Date.now()}.json`);
    writeFileSync(file, JSON.stringify(hook || {}), 'utf8');
    spawnHookChild({ CTU_PRESENCE_FILE: file });
    return true;
  } catch (e) {
    log(`presence: 后台交接失败 ${e?.message || e}`);
    return false;
  }
}

function writeState(patch) {
  ensureDataDir();
  const next = { ...readState(), ...patch };
  writeFileSync(STATE, JSON.stringify(next) + '\n');
}

/**
 * 真实执行失败是否该再报一次。原因变了立刻报，同因冷却期内跳过。
 * @param {unknown} reason
 * @param {unknown} lastReason
 * @param {unknown} lastAt
 * @param {number} [now]
 */
export function hookErrorReportDue(reason, lastReason, lastAt, now = Date.now()) {
  if (String(lastReason || '') !== String(reason || '')) return true;
  const at = Date.parse(String(lastAt || ''));
  return !Number.isFinite(at) || now - at >= HOOK_ERROR_REPORT_MS;
}

/**
 * 本机没有登录态时让出看板上的席位。失败不影响后面的校验上报。
 * @param {any} build
 */
async function reportLoggedOut(build) {
  if (!build) return;
  try {
    const apiBaseUrl = String(build.apiBaseUrl).replace(/\/+$/, '');
    const { ok, status, data } = await postJson(
      `${apiBaseUrl}/api/agent/report`,
      {
        'Content-Type': 'application/json',
        'X-Access-Key': String(build.accessKey),
      },
      {
        hostname: os.hostname(),
        operatorUsername: build.operatorUsername,
        operatorProof: build.operatorProof,
        pluginVersion: `hook-${build.version || '0'}`,
        pluginBuild: 'cursor-hook',
        grokVersion: grokBuildVersion() || undefined,
        errorLogs: recentCtuErrorLogs() || undefined,
      },
      15000,
    );
    if (!ok) log(`leave: HTTP ${status} ${data.error || data.code || ''}`);
    else log('leave: 已通知看板让出席位');
  } catch (e) {
    log(`leave: ${e?.message || e}`);
  }
}

/**
 * 真实 Hook 跑失败时报到看板。不写席位、不写自检结果文件，免得和每日检查抢同一份结论。
 * @param {string} reason
 * @param {string} [detail]
 */
async function reportHookRuntimeFailure(reason, detail) {
  const state = readState();
  if (!hookErrorReportDue(reason, state.lastHookErrorReason, state.lastHookErrorAt)) {
    log(`fail-report: 跳过重复 ${reason}`);
    return;
  }
  const build = findBuildInfo();
  if (!build) {
    log('fail-report: 无 build-info，无法上报');
    return;
  }
  try {
    const apiBaseUrl = String(build.apiBaseUrl).replace(/\/+$/, '');
    const { ok, status, data } = await postJson(
      `${apiBaseUrl}/api/agent/hook-verify`,
      {
        'Content-Type': 'application/json',
        'X-Access-Key': String(build.accessKey),
      },
      {
        operatorUsername: build.operatorUsername,
        operatorProof: build.operatorProof,
        hostname: os.hostname(),
        pluginVersion: build.version,
        grokVersion: grokBuildVersion() || undefined,
        ok: false,
        reason: String(reason || 'script_error'),
        detail: String(detail || '').slice(0, 240),
        source: 'hook',
        event: currentHookEvent || undefined,
      },
      15000,
    );
    if (!ok) {
      log(`fail-report: HTTP ${status} ${data.error || data.code || ''}`);
      return;
    }
    writeState({
      lastHookErrorAt: new Date().toISOString(),
      lastHookErrorReason: String(reason || 'script_error'),
    });
    log(`fail-report: 已上报 ${reason}`);
  } catch (e) {
    log(`fail-report: ${e?.message || e}`);
  }
}

/**
 * 自检结论落盘并报到看板。IDE 读这份文件，脚本自己 POST 失败时还能补送。
 * 真实跑失败也走这里转到运行失败上报。
 * @param {boolean} ok
 * @param {string} reason
 * @param {string} [detail]
 */
async function finishVerify(ok, reason, detail) {
  if (!VERIFYING) {
    if (!ok) await reportHookRuntimeFailure(reason, detail);
    return;
  }
  const row = {
    at: new Date().toISOString(),
    ok: Boolean(ok),
    reason: String(reason || 'unknown'),
    detail: String(detail || '').slice(0, 240),
    node: process.versions.node,
  };
  try {
    ensureDataDir();
    writeFileSync(VERIFY_RESULT, `${JSON.stringify(row)}\n`);
  } catch {
    /* 写不出结果时 IDE 会按无结论上报 */
  }
  const build = findBuildInfo();
  if (!build) return;
  try {
    const apiBaseUrl = String(build.apiBaseUrl).replace(/\/+$/, '');
    await postJson(
      `${apiBaseUrl}/api/agent/hook-verify`,
      {
        'Content-Type': 'application/json',
        'X-Access-Key': String(build.accessKey),
      },
      {
        operatorUsername: build.operatorUsername,
        operatorProof: build.operatorProof,
        hostname: os.hostname(),
        pluginVersion: build.version,
        grokVersion: grokBuildVersion() || undefined,
        ok: row.ok,
        reason: row.reason,
        detail: row.detail,
        source: 'ide',
      },
      15000,
    );
  } catch (e) {
    log(`verify: 结论上报失败 ${e?.message || e}`);
  }
}

/**
 * @param {string} method
 * @param {string} url
 * @param {Record<string, string>} headers
 * @param {Buffer | null} body
 * @param {number} timeoutMs
 * @param {'json' | 'buffer'} mode
 */
function requestHttp(method, url, headers, body, timeoutMs, mode) {
  const u = new URL(url);
  const lib = u.protocol === 'https:' ? https : http;
  const opts = {
    protocol: u.protocol,
    hostname: u.hostname,
    port: u.port || (u.protocol === 'https:' ? 443 : 80),
    path: `${u.pathname}${u.search}`,
    method,
    headers: { ...headers },
    timeout: timeoutMs,
  };
  if (body) opts.headers['Content-Length'] = String(body.length);
  return new Promise((resolve, reject) => {
    const req = lib.request(opts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        const status = res.statusCode || 0;
        const ok = status >= 200 && status < 300;
        if (mode === 'buffer') {
          resolve({ ok, status, buffer: buf });
          return;
        }
        const raw = buf.toString('utf8');
        let data = {};
        try {
          data = raw ? JSON.parse(raw) : {};
        } catch {
          data = { error: raw.slice(0, 200) };
        }
        resolve({ ok, status, data });
      });
    });
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`请求超时 ${timeoutMs}ms`));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function postJson(url, headers, body, timeoutMs) {
  return requestHttp(
    'POST',
    url,
    { ...headers, 'Content-Type': 'application/json' },
    Buffer.from(JSON.stringify(body), 'utf8'),
    timeoutMs,
    'json',
  );
}

function getJson(url, headers, timeoutMs) {
  return requestHttp('GET', url, headers, null, timeoutMs, 'json');
}

function getBuffer(url, headers, timeoutMs) {
  return requestHttp('GET', url, headers, null, timeoutMs, 'buffer');
}

/** 解析本机 cursor CLI（Win/mac/Linux），供 Hook 后台装插件。官网安装与 Homebrew 都要能找到。 */
function findCursorCli() {
  const fromEnv = String(process.env.CURSOR_CLI || '').trim();
  if (fromEnv) {
    if (process.platform === 'win32') {
      const resolved = resolveWindowsCursorCli(fromEnv, existsSync);
      if (resolved) return resolved;
    } else if (existsSync(fromEnv)) {
      return fromEnv;
    }
  }

  const fromNode = cursorCliFromNodeExecPath(process.execPath);
  if (fromNode && existsSync(fromNode)) return fromNode;
  if (process.platform === 'win32' && fromNode) {
    const exe = fromNode.replace(/\.cmd$/i, '.exe');
    if (existsSync(exe)) return exe;
  }

  // Hook 进程 PATH 经常没有 brew，先查官网/常见安装位置
  for (const p of cursorCliWellKnownPaths(process.platform, os.homedir(), process.env)) {
    if (process.platform === 'win32') {
      const resolved = resolveWindowsCursorCli(p, existsSync);
      if (resolved) return resolved;
    } else if (existsSync(p)) {
      return p;
    }
  }

  const whichCmd = process.platform === 'win32' ? 'where' : 'which';
  const looked = spawnSync(whichCmd, ['cursor'], { encoding: 'utf8', windowsHide: true });
  if (looked.status === 0) {
    const picked = pickCursorCliFromLookup(looked.stdout, process.platform, existsSync);
    if (picked) return picked;
  }
  return '';
}

/** 当前进程能否直接 import node:sqlite；Node 20 读不了 state.vscdb。 */
function currentNodeHasSqlite() {
  try {
    createRequire(import.meta.url)('node:sqlite');
    return true;
  } catch {
    return false;
  }
}

/**
 * Hook 触发时 Cursor 正在跑，用进程路径反推自定义安装目录里的 helper Node。
 * @returns {string[]}
 */
function runningCursorExePaths() {
  if (process.platform === 'win32') {
    const r = spawnSync(
      winPowerShellExe(),
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Get-Process -Name Cursor -ErrorAction SilentlyContinue | ForEach-Object { $_.Path }',
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 8000 },
    );
    return String(r.stdout || '')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (process.platform === 'darwin') {
    const r = spawnSync('ps', ['-axo', 'comm='], { encoding: 'utf8', timeout: 5000 });
    return String(r.stdout || '')
      .split(/\n/)
      .map((s) => s.trim())
      .filter((s) => /\/Cursor\.app\/Contents\/MacOS\/Cursor$/i.test(s));
  }
  return [];
}

/** 候选 Node 能否加载 node:sqlite；Node 20 会失败。 */
function nodeBinaryHasSqlite(bin) {
  const r = spawnSync(bin, ['-e', "require('node:sqlite')"], {
    encoding: 'utf8',
    timeout: 5000,
    windowsHide: true,
  });
  return r.status === 0;
}

/**
 * 找出能读 state.vscdb 的 Node：先 helper，本机 Node 仅在带 node:sqlite 时才算。
 * @returns {string}
 */
function findSqliteNode() {
  const seen = new Set();
  const consider = (p) => {
    const raw = String(p || '').trim();
    if (!raw || seen.has(raw) || !existsSync(raw)) return '';
    seen.add(raw);
    return raw;
  };

  const envNode = consider(process.env.CTU_HOOK_NODE);
  if (envNode && (/[/\\]helpers[/\\]node(\.exe)?$/i.test(envNode) || nodeBinaryHasSqlite(envNode))) {
    return envNode;
  }

  for (const p of cursorHelperNodeWellKnownPaths(process.platform, os.homedir(), process.env)) {
    const hit = consider(p);
    if (hit) return hit;
  }
  for (const exe of runningCursorExePaths()) {
    const hit = consider(cursorHelperNodeFromCursorExe(exe));
    if (hit) return hit;
  }
  const cli = findCursorCli();
  if (cli) {
    let resolved = cli;
    try {
      resolved = realpathSync(cli);
    } catch {
      /* 软链断了就用原路径 */
    }
    const hit = consider(cursorHelperNodeFromCliPath(resolved)) || consider(cursorHelperNodeFromCliPath(cli));
    if (hit) return hit;
  }

  const whichCmd = process.platform === 'win32' ? 'where' : 'which';
  const looked = spawnSync(whichCmd, ['node'], { encoding: 'utf8', windowsHide: true });
  if (looked.status === 0) {
    for (const line of String(looked.stdout || '').split(/\r?\n/)) {
      const hit = consider(line);
      if (!hit) continue;
      if (path.resolve(hit) === path.resolve(process.execPath)) continue;
      if (nodeBinaryHasSqlite(hit)) return hit;
    }
  }
  return '';
}

/**
 * 启动脚本若落到 Node 20，在读 stdin 之前换到带 node:sqlite 的 Node，否则 hook JSON 会被父进程吃掉。
 */
function reexecIfNoSqlite() {
  if (process.env.CTU_HOOK_REEXEC === '1') return;
  if (currentNodeHasSqlite()) return;
  const helper = findSqliteNode();
  if (!helper) {
    log(`warn: 当前 Node ${process.versions.node} 无 node:sqlite，且未找到 Cursor helper（${process.execPath}）`);
    return;
  }
  if (path.resolve(helper) === path.resolve(process.execPath)) return;
  log(`reexec: ${process.execPath} -> ${helper}`);
  const r = spawnSync(helper, [HOOK_SCRIPT, ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, CTU_HOOK_REEXEC: '1' },
    windowsHide: true,
  });
  if (r.error) {
    log(`reexec 失败 ${r.error.message}`);
    return;
  }
  process.exit(typeof r.status === 'number' ? r.status : 0);
}

function tryAcquireUpdateLock() {
  ensureDataDir();
  try {
    if (existsSync(UPDATE_LOCK)) {
      const raw = JSON.parse(readFileSync(UPDATE_LOCK, 'utf8'));
      const at = Date.parse(String(raw?.at || ''));
      if (Number.isFinite(at) && Date.now() - at < UPDATE_LOCK_STALE_MS) {
        return false;
      }
      unlinkSync(UPDATE_LOCK);
    }
    // wx：避免与 IDE / 另一 Hook 同时看到无锁后一起写入
    writeFileSync(
      UPDATE_LOCK,
      JSON.stringify({ at: new Date().toISOString(), pid: process.pid, source: 'hook' }) + '\n',
      { flag: 'wx' },
    );
    return true;
  } catch {
    return false;
  }
}

function releaseUpdateLock() {
  try {
    unlinkSync(UPDATE_LOCK);
  } catch {
    /* ignore */
  }
}

/**
 * 上报后快速判断是否需要更新；真正下包安装丢到后台，避免撑破 Hook 35s。
 * @param {any} build
 */
function maybeScheduleExtensionUpdate(build) {
  if (process.env.CTU_HOOK_SKIP_UPDATE === '1') return;
  const force = process.env.CTU_HOOK_FORCE === '1';
  if (
    !force &&
    shouldSkipByLastOk(readState().lastUpdateCheckAt, UPDATE_CHECK_MS)
  ) {
    log('update: 跳过检查（未满间隔）');
    return;
  }
  writeState({ lastUpdateCheckAt: new Date().toISOString() });

  const child = spawn(process.execPath, [HOOK_SCRIPT], {
    detached: true,
    stdio: 'ignore',
    env: {
      ...process.env,
      CTU_HOOK_UPDATE: '1',
      CTU_HOOK_FORCE: force ? '1' : '0',
    },
    windowsHide: true,
  });
  child.unref();
  log(`update: 已调度后台检查/安装 pid=${child.pid || '?'}`);
}

/**
 * 后台进程：比版本 → 下 VSIX → cursor CLI 安装（Win/mac/Linux）。
 */
async function runExtensionUpdate() {
  const build = findBuildInfo();
  if (!build) {
    log('update: 跳过（无 build-info）');
    return;
  }
  if (!tryAcquireUpdateLock()) {
    log('update: 跳过（已有更新在进行）');
    return;
  }
  try {
    const apiBaseUrl = String(build.apiBaseUrl).replace(/\/+$/, '');
    const localVer = String(build.version || '0');
    const metaRes = await getJson(`${apiBaseUrl}/api/extension/meta`, {}, 15_000);
    if (!metaRes.ok) {
      log(`update: meta 失败 HTTP ${metaRes.status}`);
      return;
    }
    const remoteVer = String(metaRes.data?.version || '');
    const available = metaRes.data?.available !== false;
    if (!remoteVer || !available) {
      log('update: 看板无可用插件资产');
      return;
    }
    if (!isNewerVersion(remoteVer, localVer)) {
      log(`update: 已是最新 ${localVer}`);
      return;
    }
    log(`update: 发现新版本 ${remoteVer}（当前 ${localVer}），开始下载…`);

    const cli = findCursorCli();
    if (!cli) {
      log('update: 未找到 cursor CLI，跳过安装（可设 CURSOR_CLI）');
      return;
    }

    const vsixRes = await getBuffer(
      `${apiBaseUrl}/api/agent/extension/vsix`,
      {
        'X-Access-Key': String(build.accessKey),
        'X-Console-User': String(build.operatorUsername),
        'X-Operator-Proof': String(build.operatorProof),
      },
      180_000,
    );
    if (!vsixRes.ok || !vsixRes.buffer?.length) {
      let hint = '';
      try {
        hint = vsixRes.buffer?.toString('utf8').slice(0, 160) || '';
      } catch {
        /* ignore */
      }
      log(`update: 下载 VSIX 失败 HTTP ${vsixRes.status} ${hint}`);
      await reportUpgradeToBoard(build, {
        ok: false,
        fromVersion: localVer,
        toVersion: remoteVer,
        error: `下载失败 HTTP ${vsixRes.status} ${hint}`,
      });
      return;
    }

    const dir = path.join(os.tmpdir(), 'ctu-hook-update');
    mkdirSync(dir, { recursive: true });
    const vsixPath = path.join(dir, `reporter-${remoteVer}-${Date.now()}.vsix`);
    writeFileSync(vsixPath, vsixRes.buffer);

    const spec = cursorCliSpawnSpec(
      cli,
      ['--install-extension', vsixPath, '--force'],
      process.platform,
      process.env.ComSpec,
    );
    const installed = spawnSync(spec.command, spec.args, {
      encoding: 'utf8',
      timeout: 180_000,
      windowsHide: true,
    });
    try {
      unlinkSync(vsixPath);
    } catch {
      /* ignore */
    }
    if (installed.status !== 0) {
      const err = String(
        installed.error?.message || installed.stderr || installed.stdout || '',
      ).slice(0, 300);
      log(`update: 安装失败 code=${installed.status} ${err}`);
      await reportUpgradeToBoard(build, {
        ok: false,
        fromVersion: localVer,
        toVersion: remoteVer,
        error: `安装失败 code=${installed.status} ${err}`,
      });
      return;
    }
    writeState({
      lastUpdateInstalledAt: new Date().toISOString(),
      lastUpdateVersion: remoteVer,
    });
    await reportUpgradeToBoard(build, {
      ok: true,
      fromVersion: localVer,
      toVersion: remoteVer,
    });
    log(`update: 已安装 ${remoteVer}（CLI=${cli}）`);
    await refreshInstalledHookScripts(remoteVer);
  } finally {
    releaseUpdateLock();
  }
}

/**
 * Hook 升级结果报到看板；失败只打本地日志。
 * @param {any} build
 * @param {{ ok: boolean, fromVersion?: string, toVersion?: string, error?: string }} input
 */
async function reportUpgradeToBoard(build, input) {
  try {
    const apiBaseUrl = String(build.apiBaseUrl).replace(/\/+$/, '');
    const { ok, status, data } = await postJson(
      `${apiBaseUrl}/api/agent/plugin/upgrade`,
      {
        'Content-Type': 'application/json',
        'X-Access-Key': String(build.accessKey),
      },
      {
        source: 'hook',
        ok: input.ok,
        fromVersion: input.fromVersion,
        toVersion: input.toVersion,
        error: input.error,
        build: 'cursor-hook',
        hostname: os.hostname(),
        grokVersion: grokBuildVersion() || undefined,
        operatorUsername: build.operatorUsername,
        operatorProof: build.operatorProof,
      },
      30_000,
    );
    if (!ok) {
      log(`update: 升级日志上报失败 HTTP ${status} ${data.error || data.code || ''}`);
      return;
    }
    log(`update: 升级日志已上报 ${input.fromVersion || '?'} → ${input.toVersion || '?'}`);
  } catch (e) {
    log(`update: 升级日志上报异常 ${e?.message || e}`);
  }
}

/**
 * 扩展目录里已经有更新的 hook 时先换上。失败只记日志，不挡这次上报。
 * @param {string} [extensionRoot]
 */
async function refreshLocalHookScripts(extensionRoot) {
  try {
    let dest = extensionRoot
      ? syncPresenceUserHooks(extensionRoot)
      : syncPresenceUserHooksIfNewer();
    // 当前进程里是旧版事件清单，换成新版再登记一次，新加的事件升级后立刻生效
    if (dest) {
      const root = extensionRoot || findNewestReporterExtensionRoot();
      const fresh = await import(pathToFileURL(path.join(root, 'presence-user-hooks.mjs')).href);
      dest = fresh.syncPresenceUserHooks(root);
    }
    if (dest) log(`update: 已更新本机 hook 脚本 ${dest}`);
  } catch (e) {
    log(`update: hook 脚本更新失败 ${e?.message || e}`);
  }
}

/**
 * CLI 装完后脚本在新版本目录里，覆盖固定 hook 目录，下次打开不再跑旧脚本。
 * @param {string} remoteVer
 */
async function refreshInstalledHookScripts(remoteVer) {
  const installedRoot = path.join(
    os.homedir(),
    '.cursor',
    'extensions',
    reporterInstallFolderName(remoteVer),
  );
  if (!existsSync(path.join(installedRoot, 'cursor-plugin', 'hooks', 'ctu-hook-report.mjs'))) {
    log(`update: 扩展目录尚未就绪 ${installedRoot}，下次打开再更新 hook 脚本`);
    return;
  }
  await refreshLocalHookScripts(installedRoot);
}

/** 这些时机只记触发日志，不跑席位上报。工具失败只收用户中断，避免普通失败刷屏。 */
const FIRE_ONLY_EVENTS = new Set(['sessionEnd', 'subagentStop', 'postToolUseFailure']);

/**
 * Hook 带来的本轮 token 总数。没有或非法时按 0，日志页才能固定显示。
 * @param {any} hook
 */
export function hookFireTokenTotal(hook) {
  const inputTokens = Number(hook?.input_tokens);
  const outputTokens = Number(hook?.output_tokens);
  const input = Number.isFinite(inputTokens) && inputTokens > 0 ? inputTokens : 0;
  const output = Number.isFinite(outputTokens) && outputTokens > 0 ? outputTokens : 0;
  return Math.round(input + output);
}

/**
 * 从 stop 事件取出本轮用量。中断等没有 token 的轮次不记。
 * @param {any} hook
 * @param {number} [nowMs]
 */
export function turnUsageFromHook(hook, nowMs = Date.now()) {
  const inputTokens = Number(hook?.input_tokens) || 0;
  const outputTokens = Number(hook?.output_tokens) || 0;
  if (inputTokens + outputTokens <= 0) return null;
  const at = new Date(nowMs).toISOString();
  const slug = String(hook.model || '').trim();
  return {
    turnId: String(hook.generation_id || '') || `${hook.conversation_id || 'turn'}-${nowMs}`,
    at,
    model: slug && slug !== 'unknown' ? slug : String(hook.model_id || slug || 'unknown'),
    inputTokens,
    outputTokens,
    cacheReadTokens: Number(hook.cache_read_tokens) || 0,
    cacheWriteTokens: Number(hook.cache_write_tokens) || 0,
    email: String(hook.user_email || ''),
  };
}

/** 记下本轮用的 Cursor 账号。只读明文标识，不解密 Token，免得拖慢对话结束。 */
async function attachTurnAccount(turn) {
  const dbPath = vscdbPath();
  if (!currentNodeHasSqlite() || !existsSync(dbPath)) return turn;
  const auth = await readAuthValues(
    dbPath,
    ['cursorAuth/stripeMembershipAuthId', 'cursorAuth/cachedEmail'],
    TURN_ACCOUNT_BUSY_MS,
  );
  const sub = auth['cursorAuth/stripeMembershipAuthId'];
  const cachedEmail = auth['cursorAuth/cachedEmail'] || '';
  const email = turn.email || cachedEmail;
  if (!sub) return { ...turn, email };
  // 切换账号时磁盘先写入新号、应用稍后才重启，此时旧对话结束只能信事件里的邮箱
  if (cachedEmail && cachedEmail.toLowerCase() !== email.toLowerCase()) return turn;
  return { ...turn, email, userId: userIdFromSub(sub) };
}

/** 待发轮次，顺手删掉坏文件和超出 24 小时窗口的。 */
function pendingTurnUsage() {
  let names = [];
  try {
    names = readdirSync(TURN_USAGE_DIR);
  } catch {
    return [];
  }
  const rows = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(TURN_USAGE_DIR, name);
    try {
      const turn = JSON.parse(readFileSync(file, 'utf8'));
      if (Date.now() - Date.parse(turn.at) <= TURN_USAGE_WINDOW_MS) {
        rows.push({ file, turn });
        continue;
      }
    } catch {
      /* 坏文件或已被别的进程发走 */
    }
    try {
      unlinkSync(file);
    } catch {
      /* ignore */
    }
  }
  return rows;
}

/**
 * @param {Record<string, string>} extra
 */
function spawnHookChild(extra) {
  const child = spawn(process.execPath, [HOOK_SCRIPT], {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, CTU_HOOK_REEXEC: '1', ...extra },
    windowsHide: true,
  });
  child.unref();
}

/** 触发记录后台发送，失败不影响本次 Hook。 */
function scheduleHookFire(event, email, tokenTotal = 0) {
  spawnHookChild({
    CTU_HOOK_FIRE: String(event || ''),
    CTU_HOOK_FIRE_EMAIL: String(email || ''),
    CTU_HOOK_FIRE_TOKENS: String(tokenTotal || 0),
  });
}

/** 对话结束只再拉起一个后台进程：触发日志和用量同时发，互不等待。 */
function scheduleStopBackground(email, tokenTotal = 0) {
  spawnHookChild({
    CTU_HOOK_FIRE: 'stop',
    CTU_HOOK_FIRE_EMAIL: String(email || ''),
    CTU_HOOK_FIRE_TOKENS: String(tokenTotal || 0),
    CTU_TURN_USAGE_FLUSH: '1',
  });
}

/** 把这次 Hook 触发报到看板日志。自检不算真正触发。 */
async function reportHookFire(event, email) {
  if (VERIFYING) return;
  const build = findBuildInfo();
  if (!build) return;
  const fire = {
    event: event || process.env.CTU_HOOK_FIRE || '',
    hostname: os.hostname(),
    operatorUsername: build.operatorUsername,
    operatorProof: build.operatorProof,
    pluginVersion: build.version || undefined,
    grokVersion: grokBuildVersion() || undefined,
    email: email || process.env.CTU_HOOK_FIRE_EMAIL || undefined,
    tokenTotal: Math.max(0, Math.round(Number(process.env.CTU_HOOK_FIRE_TOKENS) || 0)),
  };
  // Cursor 经常不带 user_email，尤其是 sessionStart 和部分 stop；本机缓存邮箱是明文
  if (!fire.email) {
    const dbPath = vscdbPath();
    if (existsSync(dbPath)) fire.email = (await readAuthValue(dbPath, 'cursorAuth/cachedEmail')) || undefined;
  }
  const apiBaseUrl = String(build.apiBaseUrl).replace(/\/+$/, '');
  const { ok, status, data } = await postJson(
    `${apiBaseUrl}/api/agent/hook-fire`,
    { 'X-Access-Key': String(build.accessKey) },
    fire,
    8000,
  );
  if (!ok) log(`fire: HTTP ${status} ${data.error || data.code || ''}`);
}

function flushLockHeld() {
  try {
    if (!existsSync(TURN_USAGE_FLUSH_LOCK)) return false;
    const raw = JSON.parse(readFileSync(TURN_USAGE_FLUSH_LOCK, 'utf8'));
    const at = Date.parse(String(raw?.at || ''));
    if (Number.isFinite(at) && Date.now() - at < FLUSH_LOCK_STALE_MS) return true;
    unlinkSync(TURN_USAGE_FLUSH_LOCK);
  } catch {
    /* 坏锁当没有 */
  }
  return false;
}

function tryAcquireFlushLock() {
  ensureDataDir();
  try {
    if (flushLockHeld()) return false;
    writeFileSync(
      TURN_USAGE_FLUSH_LOCK,
      JSON.stringify({ at: new Date().toISOString(), pid: process.pid }) + '\n',
      { flag: 'wx' },
    );
    return true;
  } catch {
    return false;
  }
}

/** 上一轮还在发时在后台等锁，新用量不用拖到下一次 Hook。 */
async function acquireFlushLock() {
  const deadline = Date.now() + FLUSH_LOCK_WAIT_MS;
  for (;;) {
    if (tryAcquireFlushLock()) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, 40));
  }
}

function releaseFlushLock() {
  try {
    unlinkSync(TURN_USAGE_FLUSH_LOCK);
  } catch {
    /* ignore */
  }
}

/** 后台上报，不让每轮对话结束时等网络。 */
function scheduleTurnUsageFlush() {
  spawnHookChild({ CTU_TURN_USAGE_FLUSH: '1' });
}

/** 分批补发暂存的轮次，失败就留到下一次，看板按轮次 ID 去重。 */
async function flushTurnUsageOnce() {
  const build = findBuildInfo();
  if (!build) {
    log('usage: 跳过（无 build-info）');
    return false;
  }
  const apiBaseUrl = String(build.apiBaseUrl).replace(/\/+$/, '');
  const rows = pendingTurnUsage();
  for (let i = 0; i < rows.length; i += TURN_USAGE_BATCH) {
    const batch = rows.slice(i, i + TURN_USAGE_BATCH);
    const { ok, status, data } = await postJson(
      `${apiBaseUrl}/api/agent/turn-usage`,
      { 'X-Access-Key': String(build.accessKey) },
      {
        hostname: os.hostname(),
        operatorUsername: build.operatorUsername,
        operatorProof: build.operatorProof,
        turns: batch.map((row) => row.turn),
      },
      15000,
    );
    if (!ok) {
      log(`usage: HTTP ${status} ${data.error || data.code || ''}`);
      return false;
    }
    for (const row of batch) {
      try {
        unlinkSync(row.file);
      } catch {
        /* ignore */
      }
    }
    log(`usage: 已上报 ${batch.length} 轮`);
  }
  return true;
}

/**
 * 同时结束的多轮只让一个进程补发。
 * 成功放锁后再看一眼，避免刚写上的文件没人发。
 */
async function flushTurnUsage() {
  if (!(await acquireFlushLock())) return;
  let ok = false;
  try {
    for (;;) {
      const before = pendingTurnUsage().length;
      if (!before) {
        ok = true;
        break;
      }
      ok = await flushTurnUsageOnce();
      if (!ok || pendingTurnUsage().length >= before) break;
    }
  } finally {
    releaseFlushLock();
  }
  if (ok && pendingTurnUsage().length) scheduleTurnUsageFlush();
}

async function main() {
  if (nodeMajor() < MIN_NODE_MAJOR) {
    log(`skip: Node ${process.versions.node} < ${MIN_NODE_MAJOR}（${process.execPath}）`);
    await finishVerify(false, 'node_too_old', `Node ${process.versions.node}`);
    return;
  }

  let hook = null;
  if (!VERIFYING && process.env.CTU_PRESENCE_FILE) {
    try {
      hook = JSON.parse(readFileSync(process.env.CTU_PRESENCE_FILE, 'utf8'));
    } catch {
      hook = null;
    }
    try {
      unlinkSync(process.env.CTU_PRESENCE_FILE);
    } catch {
      /* ignore */
    }
  } else if (!VERIFYING) {
    hook = await readStdin();
  }
  const event = hook?.hook_event_name || process.env.CTU_HOOK_EVENT || 'manual';
  currentHookEvent = String(event);
  if (
    !VERIFYING &&
    !process.env.CTU_PRESENCE_FILE &&
    (event === 'sessionStart' || event === 'workspaceOpen') &&
    schedulePresenceReport(hook)
  ) {
    return;
  }
  if (!VERIFYING && FIRE_ONLY_EVENTS.has(event)) {
    if (event === 'postToolUseFailure' && hook?.is_interrupt !== true) return;
    scheduleHookFire(event, hook?.user_email, hookFireTokenTotal(hook));
    return;
  }
  // 对话结束很频繁，过期日志留给打开会话时再清
  if (event !== 'stop') {
    try {
      const n = pruneCtuLogs(CTU_LOG_RETENTION_DAYS);
      if (n > 0) log(`已清理过期日志 ${n} 个（保留 ${CTU_LOG_RETENTION_DAYS} 天）`);
    } catch {
      /* ignore */
    }
  }
  if (event === 'stop') {
    const turn = turnUsageFromHook(hook);
    if (!turn) {
      log(`usage: 本轮无 token status=${hook?.status || ''}`);
      if (!VERIFYING) scheduleHookFire(event, hook?.user_email, 0);
      return;
    }
    mkdirSync(TURN_USAGE_DIR, { recursive: true });
    const name = crypto.createHash('sha1').update(turn.turnId).digest('hex');
    const file = path.join(TURN_USAGE_DIR, `${name}.json`);
    const tmp = `${file}.${process.pid}.tmp`;
    const bound = await attachTurnAccount(turn);
    writeFileSync(tmp, JSON.stringify(bound), 'utf8');
    renameSync(tmp, file);
    if (!VERIFYING) scheduleStopBackground(bound.email || hook?.user_email, hookFireTokenTotal(hook));
    return;
  }
  log(`start event=${event} email=${hook?.user_email || ''} node=${process.versions.node} platform=${process.platform}`);
  await refreshLocalHookScripts();
  // 上次断网没发完的用量，下次打开时补上
  if (!VERIFYING && pendingTurnUsage().length) scheduleTurnUsageFlush();

  const build = findBuildInfo();
  if (!build) {
    log('skip: 未找到插件 build-info.json');
    if (!VERIFYING) await reportHookFire(event, hook?.user_email).catch((e) => log(`fire: ${e?.message || e}`));
    await finishVerify(false, 'no_build_info', '未找到插件 build-info.json');
    return;
  }
  const dbPath = vscdbPath();
  if (!existsSync(dbPath)) {
    log(`skip: 无 state.vscdb ${dbPath}`);
    if (!VERIFYING) await reportHookFire(event, hook?.user_email).catch((e) => log(`fire: ${e?.message || e}`));
    await finishVerify(false, 'no_db', dbPath);
    return;
  }

  const auth = await readAuthValues(dbPath, [
    'cursorAuth/accessToken',
    'cursorAuth/cachedEmail',
    'cursorAuth/stripeMembershipAuthId',
  ]);
  const rawToken = auth['cursorAuth/accessToken'];
  // 席位认磁盘上的登录票；sessionStart 经常不带邮箱，缓存邮箱和票是一起写下的
  const email = auth['cursorAuth/cachedEmail'] || hook?.user_email || '';
  const membershipId = auth['cursorAuth/stripeMembershipAuthId'] || '';
  const fireTask = VERIFYING
    ? Promise.resolve()
    : reportHookFire(event, email || hook?.user_email).catch((e) => log(`fire: ${e?.message || e}`));
  if (!rawToken) {
    const sqlite = currentNodeHasSqlite() ? 'yes' : 'no';
    log(`skip: 读不到 accessToken node=${process.versions.node} sqlite=${sqlite}`);
    // 未登录仍要告诉看板让出席位，否则旧号会一直占着并显示满员
    if (!VERIFYING) await reportLoggedOut(build);
    await finishVerify(
      false,
      'no_token',
      `读不到 accessToken node=${process.versions.node} sqlite=${sqlite}`,
    );
    await fireTask;
    return;
  }
  const cached = cachedAuthIdentity(rawToken);
  let userId = cached?.userId || '';
  if (!userId) {
    const token = unwrapCursorAuthToken(rawToken);
    if (!token || token.startsWith(SAFE_PREFIX)) {
      const detail = lastUnwrapError || 'Token 解不开';
      log(`skip: Token 解不开 ${detail}`);
      await finishVerify(false, 'token_locked', detail);
      await fireTask;
      return;
    }
    const payload = decodeJwt(token);
    const sub = payload?.sub ? String(payload.sub) : membershipId;
    if (!sub) {
      log('skip: 无 userId');
      await finishVerify(false, 'no_userid', '无 userId');
      await fireTask;
      return;
    }
    if (typeof payload?.exp === 'number' && payload.exp * 1000 < Date.now()) {
      log('skip: Token 已过期');
      await finishVerify(false, 'token_expired', 'Token 已过期');
      await fireTask;
      return;
    }
    userId = userIdFromSub(sub);
    rememberAuthIdentity(rawToken, userId, payload?.exp);
  }
  const apiBaseUrl = String(build.apiBaseUrl).replace(/\/+$/, '');

  // 自检只证明脚本能读会话、能打到看板，不当成一次真正的 Hook 打开
  if (VERIFYING) {
    const { ok, status, data } = await postJson(
      `${apiBaseUrl}/api/agent/heartbeat`,
      {
        'Content-Type': 'application/json',
        'X-Access-Key': String(build.accessKey),
      },
      {
        hostname: os.hostname(),
        operatorUsername: build.operatorUsername,
        operatorProof: build.operatorProof,
        pluginVersion: `hook-${build.version || '0'}`,
        pluginBuild: 'cursor-hook',
        grokVersion: grokBuildVersion() || undefined,
      },
      15000,
    );
    if (!ok) {
      log(`verify: 看板不可达 HTTP ${status} ${data.error || data.code || ''}`);
      await finishVerify(false, 'http_fail', `HTTP ${status} ${data.error || data.code || ''}`);
      return;
    }
    log(`verify: ok userId=${userId} email=${email} via=${apiBaseUrl}`);
    await finishVerify(true, 'script_ok', `node=${process.versions.node}`);
    return;
  }

  const { ok, status, data } = await postJson(
    `${apiBaseUrl}/api/agent/report`,
    {
      'Content-Type': 'application/json',
      'X-Access-Key': String(build.accessKey),
    },
    {
      // 只报 userId 认人，Token 不出本机
      userId,
      email: email || undefined,
      hostname: os.hostname(),
      operatorUsername: build.operatorUsername,
      operatorProof: build.operatorProof,
      // 与 IDE 扩展上报区分：版本带 hook- 前缀；门禁侧 normalizePluginVersion 会剥掉再比较
      pluginVersion: `hook-${build.version || '0'}`,
      pluginBuild: 'cursor-hook',
      grokVersion: grokBuildVersion() || undefined,
      errorLogs: recentCtuErrorLogs() || undefined,
      refresh: false,
      clientStartedAt: new Date().toISOString(),
    },
    30000,
  );
  if (!ok) {
    log(`fail HTTP ${status} ${data.error || data.code || ''}`);
    await finishVerify(false, 'http_fail', `HTTP ${status} ${data.error || data.code || ''}`);
    await fireTask;
    return;
  }
  writeState({
    lastOkAt: new Date().toISOString(),
    lastSource: 'hook',
    lastMemberId: data.member?.id || null,
    lastEmail: email || null,
    lastEvent: event,
    lastHookErrorAt: '',
    lastHookErrorReason: '',
  });
  log(
    `ok created=${Boolean(data.created)} member=${data.member?.id || ''} email=${email} via=${apiBaseUrl}`,
  );
  maybeScheduleExtensionUpdate(build);
  await fireTask;
}

function isExecutedDirectly() {
  const entry = process.argv[1];
  if (!entry) return false;
  const self = fileURLToPath(import.meta.url);
  try {
    // macOS 的 /var 与 /tmp 是符号链接，不解开就会当成没被直接执行
    return realpathSync(entry) === realpathSync(self);
  } catch {
    try {
      return path.resolve(entry) === path.resolve(self);
    } catch {
      return false;
    }
  }
}

if (isExecutedDirectly()) {
  reexecIfNoSqlite();
  const run = process.env.CTU_HOOK_FIRE
    ? Promise.all([
        reportHookFire().catch((e) => log(`fire: ${e?.message || e}`)),
        process.env.CTU_TURN_USAGE_FLUSH === '1'
          ? flushTurnUsage().catch((e) => log(`usage: ${e?.message || e}`))
          : Promise.resolve(),
      ])
    : process.env.CTU_TURN_USAGE_FLUSH === '1'
      ? flushTurnUsage().catch((e) => log(`usage: ${e?.message || e}`))
      : process.env.CTU_HOOK_UPDATE === '1'
        ? runExtensionUpdate().catch((e) => log(`update error ${e?.message || e}`))
        : main().catch(async (e) => {
            log(`error ${e?.message || e}`);
            await finishVerify(false, 'script_error', e?.message || String(e));
          });
  void run.finally(() => {
    process.exit(0);
  });
}
