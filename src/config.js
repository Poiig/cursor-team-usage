/**
 * 运行时配置：加载仓库根目录 .env，再读 process.env（已存在的环境变量优先）。
 * 模板见 .env.example；改完需重启进程。
 */

import { access, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const ENV_PATH = path.join(ROOT_DIR, '.env');
/** 容器重建后 .env 可能不在，签名密钥跟 data 卷走，避免已装插件全部失效。 */
const SESSION_SECRET_FILE = path.join(DATA_DIR, 'session-secret');
const ENV_EXAMPLE_PATH = path.join(ROOT_DIR, '.env.example');
const DEFAULT_SQLITE = path.join(DATA_DIR, 'app.sqlite');

/**
 * 出厂默认 Access Key，便于开箱联调插件。
 * 生产环境请在 .env 与扩展设置中同时改成自有密钥。
 */
export const DEFAULT_ACCESS_KEY = 'ctu-change-me';

/**
 * @typedef {{ normal: number, expiring: number }} SeatLimit
 *
 * @typedef {{
 *   storeDriver: 'sqlite' | 'postgres' | 'file',
 *   databaseUrl: string,
 *   sqlitePath: string,
 *   accessKey: string,
 *   autoRefreshSec: number,
 *   sessionSecret: string,
 *   logRetentionDays: number,
 *   proMaxUsers: SeatLimit,
 *   proPlusMaxUsers: SeatLimit,
 *   xMaxUsers: SeatLimit,
 *   xTierMaxUsers: Partial<Record<'plus' | 'premium' | 'super' | 'ultra', SeatLimit>>,
 *   notifyChannel: string,
 *   notifyBotId: string,
 *   notifyHour: number,
 *   notifyMinute: number,
 *   expiringWithinDays: number,
 *   expiringWithinDaysWeekly: number,
 *   blockSpeedingSwitch: boolean,
 *   switchApproval: boolean,
 *   maxComputers24h: number,
 * }} AppConfig
 */

/** 首次从 .env 文件读到的键；reload 时只回写这些键，避免覆盖外部注入（Docker/CI）变量。 */
let fileEnvKeys = new Set();

/** @type {AppConfig} */
let runtime = {
  storeDriver: 'sqlite',
  databaseUrl: '',
  sqlitePath: DEFAULT_SQLITE,
  accessKey: DEFAULT_ACCESS_KEY,
  autoRefreshSec: 300,
  sessionSecret: '',
  logRetentionDays: 30,
  proMaxUsers: { normal: 3, expiring: 3 },
  proPlusMaxUsers: { normal: 5, expiring: 5 },
  xMaxUsers: { normal: 3, expiring: 3 },
  xTierMaxUsers: {},
  notifyChannel: '',
  notifyBotId: '',
  notifyHour: 9,
  notifyMinute: 30,
  expiringWithinDays: 7,
  expiringWithinDaysWeekly: 4,
  blockSpeedingSwitch: false,
  switchApproval: true,
  maxComputers24h: 6,
};

/**
 * 解析 .env 文本为键值表；支持 # 注释与引号包裹的值。
 * @param {string} text
 * @returns {Record<string, string>}
 */
export function parseEnvFile(text) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let val = trimmed.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

/**
 * 归一化驱动名：空 / 未知 → sqlite；兼容 pg 别名与遗留 file。
 * @param {unknown} value
 * @returns {'sqlite' | 'postgres' | 'file'}
 */
export function normalizeStoreDriver(value) {
  const s = String(value || '')
    .toLowerCase()
    .trim();
  if (s === 'postgres' || s === 'pg' || s === 'postgresql') return 'postgres';
  if (s === 'file' || s === 'json') return 'file';
  return 'sqlite';
}

/**
 * 解析席位上限：支持「正常,临期」两档（如 "2,3"）或单值（"3" 两档同用）。
 * 非法 / 空值回退到默认档。
 * @param {unknown} raw
 * @param {number} fallbackNormal
 * @returns {SeatLimit}
 */
export function parseSeatLimit(raw, fallbackNormal) {
  const fallback = { normal: fallbackNormal, expiring: fallbackNormal };
  const text = String(raw ?? '').trim();
  if (!text) return fallback;
  const parts = text.split(',').map((s) => s.trim());
  const normal = Number(parts[0]);
  const expiringRaw = parts[1] != null && parts[1] !== '' ? parts[1] : parts[0];
  const expiring = Number(expiringRaw);
  const out = {
    normal: Number.isFinite(normal) && normal > 0 ? Math.floor(normal) : fallbackNormal,
    expiring:
      Number.isFinite(expiring) && expiring > 0 ? Math.floor(expiring) : fallbackNormal,
  };
  return out;
}

/** 解析布尔型开关：true / 1 / on / yes → true，其余 false（推荐写 true/false）。 */
export function parseBoolFlag(value) {
  const s = String(value ?? '')
    .trim()
    .toLowerCase();
  return s === '1' || s === 'true' || s === 'on' || s === 'yes';
}

/** @returns {AppConfig} */
function defaults() {
  return {
    storeDriver: 'sqlite',
    databaseUrl: '',
    sqlitePath: DEFAULT_SQLITE,
    accessKey: DEFAULT_ACCESS_KEY,
    autoRefreshSec: 300, // 每账号同步用量/events 的周期（秒）
    sessionSecret: '',
    logRetentionDays: 30, // data/log 下日志保留天数，0=不自动删除
    proMaxUsers: { normal: 3, expiring: 3 },
    proPlusMaxUsers: { normal: 5, expiring: 5 },
    xMaxUsers: { normal: 3, expiring: 3 },
    xTierMaxUsers: {},
    notifyChannel: '',
    notifyBotId: '',
    notifyHour: 9,
    notifyMinute: 30,
    expiringWithinDays: 7,
    expiringWithinDaysWeekly: 4,
    blockSpeedingSwitch: false,
    switchApproval: true,
    maxComputers24h: 6,
  };
}

/**
 * 把 .env 键写入 process.env；已有非空环境变量不覆盖（便于 Docker / CI 注入）。
 * @param {Record<string, string>} vars
 */
function applyParsedEnv(vars) {
  for (const [key, value] of Object.entries(vars)) {
    const cur = process.env[key];
    if (cur == null || cur === '') process.env[key] = value;
  }
}

/**
 * 从 process.env 组装运行时配置。
 * @returns {AppConfig}
 */
function configFromProcessEnv() {
  const next = defaults();
  const envDriver = String(process.env.STORE_DRIVER || '').toLowerCase().trim();
  if (envDriver) {
    next.storeDriver = normalizeStoreDriver(envDriver);
  } else if (process.env.DATABASE_URL || process.env.PGHOST) {
    next.storeDriver = 'postgres';
  }

  if (process.env.DATABASE_URL) next.databaseUrl = process.env.DATABASE_URL;
  else if (process.env.PGHOST) {
    const port = process.env.PGPORT || '5432';
    const user = encodeURIComponent(process.env.PGUSER || 'postgres');
    const pass = encodeURIComponent(process.env.PGPASSWORD || '');
    const db = process.env.PGDATABASE || 'cursor_team_usage';
    const auth = pass ? `${user}:${pass}` : user;
    next.databaseUrl = `postgresql://${auth}@${process.env.PGHOST}:${port}/${db}`;
  }

  if (process.env.SQLITE_PATH) {
    next.sqlitePath = String(process.env.SQLITE_PATH).trim() || DEFAULT_SQLITE;
  }

  if (process.env.ACCESS_KEY != null || process.env.AGENT_ACCESS_KEY != null) {
    // 显式设为空字符串表示关闭插件上报；未设置则保留默认值。
    const raw = process.env.ACCESS_KEY ?? process.env.AGENT_ACCESS_KEY ?? '';
    next.accessKey = String(raw).trim();
  }
  if (process.env.AUTO_REFRESH_SEC != null && process.env.AUTO_REFRESH_SEC !== '') {
    const n = Number(process.env.AUTO_REFRESH_SEC);
    if (Number.isFinite(n) && n >= 0) next.autoRefreshSec = Math.floor(n);
  }
  if (process.env.SESSION_SECRET) next.sessionSecret = String(process.env.SESSION_SECRET);
  if (process.env.LOG_RETENTION_DAYS != null && process.env.LOG_RETENTION_DAYS !== '') {
    const n = Number(process.env.LOG_RETENTION_DAYS);
    if (Number.isFinite(n) && n >= 0) next.logRetentionDays = Math.floor(n);
  }
  if (process.env.PRO_MAX_USERS != null && process.env.PRO_MAX_USERS !== '') {
    next.proMaxUsers = parseSeatLimit(process.env.PRO_MAX_USERS, 3);
  }
  if (process.env.PRO_PLUS_MAX_USERS != null && process.env.PRO_PLUS_MAX_USERS !== '') {
    next.proPlusMaxUsers = parseSeatLimit(process.env.PRO_PLUS_MAX_USERS, 5);
  }
  // The X Subscription（Plus / Premium / Super / Ultra）席位；兼容 PREMIUM_MAX_USERS
  const xRaw = process.env.X_MAX_USERS ?? process.env.PREMIUM_MAX_USERS;
  if (xRaw != null && xRaw !== '') {
    next.xMaxUsers = parseSeatLimit(xRaw, 3);
  }
  // 各档单独配置；未配置的档沿用 X_MAX_USERS
  next.xTierMaxUsers = {};
  for (const tier of ['plus', 'premium', 'super', 'ultra']) {
    const raw = process.env[`X_${tier.toUpperCase()}_MAX_USERS`];
    if (raw != null && raw !== '') {
      next.xTierMaxUsers[tier] = parseSeatLimit(raw, next.xMaxUsers.normal);
    }
  }
  if (process.env.BLOCK_SPEEDING_SWITCH != null && process.env.BLOCK_SPEEDING_SWITCH !== '') {
    next.blockSpeedingSwitch = parseBoolFlag(process.env.BLOCK_SPEEDING_SWITCH);
  }
  if (process.env.SWITCH_APPROVAL != null && process.env.SWITCH_APPROVAL !== '') {
    next.switchApproval = parseBoolFlag(process.env.SWITCH_APPROVAL);
  }
  if (process.env.MAX_COMPUTERS_24H != null && process.env.MAX_COMPUTERS_24H !== '') {
    const n = Number(process.env.MAX_COMPUTERS_24H);
    if (Number.isFinite(n) && n >= 0) next.maxComputers24h = Math.floor(n);
  }
  if (process.env.NOTIFY_CHANNEL != null) {
    next.notifyChannel = String(process.env.NOTIFY_CHANNEL).trim().toLowerCase();
  }
  if (process.env.NOTIFY_BOT_ID != null) {
    next.notifyBotId = String(process.env.NOTIFY_BOT_ID).trim();
  }
  if (process.env.NOTIFY_HOUR != null && process.env.NOTIFY_HOUR !== '') {
    const n = Number(process.env.NOTIFY_HOUR);
    if (Number.isFinite(n) && n >= 0 && n <= 23) next.notifyHour = Math.floor(n);
  }
  if (process.env.NOTIFY_MINUTE != null && process.env.NOTIFY_MINUTE !== '') {
    const n = Number(process.env.NOTIFY_MINUTE);
    if (Number.isFinite(n) && n >= 0 && n <= 59) next.notifyMinute = Math.floor(n);
  }
  if (process.env.EXPIRING_WITHIN_DAYS != null && process.env.EXPIRING_WITHIN_DAYS !== '') {
    const n = Number(process.env.EXPIRING_WITHIN_DAYS);
    if (Number.isFinite(n) && n >= 0) next.expiringWithinDays = Math.floor(n);
  }
  if (
    process.env.EXPIRING_WITHIN_DAYS_WEEKLY != null &&
    process.env.EXPIRING_WITHIN_DAYS_WEEKLY !== ''
  ) {
    const n = Number(process.env.EXPIRING_WITHIN_DAYS_WEEKLY);
    if (Number.isFinite(n) && n >= 0) next.expiringWithinDaysWeekly = Math.floor(n);
  }
  return next;
}

/**
 * 相对路径相对仓库根解析，避免 cwd 变化导致库文件漂移。
 * @param {string} p
 */
function resolveDataPath(p) {
  const raw = String(p || '').trim() || DEFAULT_SQLITE;
  return path.isAbsolute(raw) ? raw : path.join(ROOT_DIR, raw);
}

/** 缺 .env 时从模板复制一份，方便本地启动。 */
async function ensureEnvFile() {
  try {
    await access(ENV_PATH);
    return false;
  } catch (e) {
    if (!e || e.code !== 'ENOENT') throw e;
  }
  try {
    await access(ENV_EXAMPLE_PATH);
    await copyFile(ENV_EXAMPLE_PATH, ENV_PATH);
  } catch {
    await writeFile(ENV_PATH, '# cursor-team-usage\n', 'utf8');
  }
  // 单测时静默：Node 18 test runner 曾因中文日志触发 IPC 反序列化失败
  if (process.env.npm_lifecycle_event !== 'test') {
    console.log('已生成 .env（可参考 .env.example）');
  }
  return true;
}

/**
 * 把空的 SESSION_SECRET 写成给定值。已有非空密钥时原样返回，避免覆盖正在用的签名。
 * @param {string} text
 * @param {string} secret
 */
export function withSessionSecret(text, secret) {
  const value = String(secret || '').trim();
  const raw = String(text || '');
  if (!value || parseEnvFile(raw).SESSION_SECRET) return raw;
  const line = `SESSION_SECRET=${value}`;
  if (/^SESSION_SECRET=/m.test(raw)) return raw.replace(/^SESSION_SECRET=.*$/gm, line);
  const prefix = raw && !raw.endsWith('\n') ? `${raw}\n` : raw;
  return `${prefix}${line}\n`;
}

/**
 * 首次无 SESSION_SECRET 时写回 .env，避免每次重启登录态和插件签名失效。
 * @param {string} secret
 */
async function persistSessionSecret(secret) {
  let text = '';
  try {
    text = await readFile(ENV_PATH, 'utf8');
  } catch (e) {
    if (!e || e.code !== 'ENOENT') throw e;
  }
  const next = withSessionSecret(text, secret);
  if (next === text) return;
  await writeFile(ENV_PATH, next, 'utf8');
  if (process.env.npm_lifecycle_event !== 'test') {
    console.log('已写入 SESSION_SECRET 到 .env');
  }
}

/** 单测只读用例显式设置的 process.env，避免本机 .env（含共用 Postgres）污染断言或被改写。 */
function isNodeTestRun() {
  return Boolean(process.env.NODE_TEST_CONTEXT) || process.env.npm_lifecycle_event === 'test';
}

/** 启动时加载 .env 并固化运行时配置。 */
export async function loadAppConfig() {
  if (!isNodeTestRun()) {
    await mkdir(DATA_DIR, { recursive: true });
    await ensureEnvFile();
    try {
      const raw = await readFile(ENV_PATH, 'utf8');
      const vars = parseEnvFile(raw);
      fileEnvKeys = new Set(Object.keys(vars));
      applyParsedEnv(vars);
    } catch (e) {
      if (!e || e.code !== 'ENOENT') throw e;
    }
  }

  runtime = configFromProcessEnv();
  runtime.sqlitePath = resolveDataPath(runtime.sqlitePath);
  await ensureSessionSecret();
  return getAppConfig();
}

/** 读 data 卷里上次留下的会话密钥。 */
async function readPersistedSessionSecret() {
  try {
    return String(await readFile(SESSION_SECRET_FILE, 'utf8')).trim();
  } catch {
    return '';
  }
}

/** 把当前密钥同步到 data 卷，重建容器后还能验旧安装包。 */
async function writePersistedSessionSecret(secret) {
  const value = String(secret || '').trim();
  if (!value) return;
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(SESSION_SECRET_FILE, `${value}\n`, { encoding: 'utf8', mode: 0o600 });
}

/**
 * 优先用环境里的密钥；没有则从 data 卷恢复。都没有才新生成。
 * 生成或读到后都写回 data 卷。
 */
async function ensureSessionSecret(fallback = '') {
  if (!runtime.sessionSecret) {
    const saved =
      (!isNodeTestRun() && (await readPersistedSessionSecret())) || String(fallback || '').trim();
    const secret = saved || randomBytes(24).toString('hex');
    runtime.sessionSecret = secret;
    process.env.SESSION_SECRET = secret;
  }
  if (isNodeTestRun()) return;
  // 容器没挂 .env 时，至少 data 卷还能保住密钥；.env 可写时把空行补上。
  await persistSessionSecret(runtime.sessionSecret);
  await writePersistedSessionSecret(runtime.sessionSecret);
}

/**
 * 在线重载 .env：重新读取文件，回写「首次来自文件」的键后重建运行时配置。
 * 仅覆盖来自文件的键，外部注入（Docker/CI）的环境变量仍优先；SESSION_SECRET 缺省沿用当前值避免登录态失效。
 * 存储驱动 / 监听地址等需重启才生效的项不在本函数内处理（由调用方提示）。
 * @returns {Promise<AppConfig>}
 */
export async function reloadAppConfig() {
  let vars = {};
  try {
    const raw = await readFile(ENV_PATH, 'utf8');
    vars = parseEnvFile(raw);
  } catch (e) {
    if (!e || e.code !== 'ENOENT') throw e;
  }
  // 回写之前来自文件的键（新增或更新），文件里删掉的键从 process.env 摘掉
  for (const key of fileEnvKeys) {
    if (key in vars) process.env[key] = vars[key];
    else delete process.env[key];
  }
  // 文件里新出现的键也写入
  for (const [key, value] of Object.entries(vars)) {
    if (!fileEnvKeys.has(key)) process.env[key] = value;
  }
  fileEnvKeys = new Set(Object.keys(vars));

  const prevSecret = runtime.sessionSecret;
  runtime = configFromProcessEnv();
  runtime.sqlitePath = resolveDataPath(runtime.sqlitePath);
  await ensureSessionSecret(prevSecret);

  return getAppConfig();
}

/** @returns {AppConfig} */
export function getAppConfig() {
  return { ...runtime };
}

export function getListenConfig() {
  return {
    host: process.env.HOST || '127.0.0.1',
    port: Number(process.env.PORT || 3780),
  };
}

/** @returns {'sqlite' | 'postgres' | 'file'} */
export function getStoreDriver() {
  return normalizeStoreDriver(getAppConfig().storeDriver);
}

/** @returns {string} */
export function getSqlitePath() {
  return getAppConfig().sqlitePath || DEFAULT_SQLITE;
}

/** @returns {string | null} */
export function getDatabaseUrl() {
  const url = getAppConfig().databaseUrl.trim();
  return url || null;
}

/** @returns {string | null} */
export function getAccessKey() {
  const key = getAppConfig().accessKey.trim();
  return key || null;
}

export function getServerAutoRefreshSec() {
  const n = getAppConfig().autoRefreshSec;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export function getSessionSecret() {
  return getAppConfig().sessionSecret || 'dev-insecure-session-secret';
}

/** @returns {number} data/log 日志保留天数，0 表示不自动删除 */
export function getLogRetentionDays() {
  const n = getAppConfig().logRetentionDays;
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 30;
}

export function getAccountUserLimits() {
  const config = getAppConfig();
  return {
    pro: { ...config.proMaxUsers },
    proPlus: { ...config.proPlusMaxUsers },
    x: { ...config.xMaxUsers },
    xPlus: { ...(config.xTierMaxUsers.plus || config.xMaxUsers) },
    xPremium: { ...(config.xTierMaxUsers.premium || config.xMaxUsers) },
    xSuper: { ...(config.xTierMaxUsers.super || config.xMaxUsers) },
    xUltra: { ...(config.xTierMaxUsers.ultra || config.xMaxUsers) },
  };
}

/** 是否禁止切换到非临期的超速账号；临期号仍可切，管理员不受限。默认关闭。 */
export function getBlockSpeedingSwitch() {
  return Boolean(getAppConfig().blockSpeedingSwitch);
}

/** 使用他人录入的账号是否要先经录入人审批；默认开启，SWITCH_APPROVAL=false 关闭。 */
export function getSwitchApprovalEnabled() {
  return getAppConfig().switchApproval !== false;
}

/** 同一账号 24 小时内最多允许用过几台不同电脑；0=不限制。Cursor 对第 8 台起会拒绝登录。 */
export function getMaxComputers24h() {
  const n = getAppConfig().maxComputers24h;
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 6;
}

/** 额度重置「临期」阈值（天，含到期日）；月订 / 非周池；看板筛选与企微推送共用。 */
export function getExpiringWithinDays() {
  const n = getAppConfig().expiringWithinDays;
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 7;
}

/** 周额度（The X / xAI）「临期」阈值（天，含到期日）；默认 4，避免整周都算临期。 */
export function getExpiringWithinDaysWeekly() {
  const n = getAppConfig().expiringWithinDaysWeekly;
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 4;
}

/** 快照是否周额度周期。 */
export function isWeeklyUsageSnapshot(snapshot) {
  return (
    String(snapshot?.plan?.includedUsagePeriod || '') === 'INCLUDED_USAGE_PERIOD_WEEKLY' ||
    String(snapshot?.planMeters?.includedUsagePeriod || '') === 'INCLUDED_USAGE_PERIOD_WEEKLY'
  );
}

/** 按快照周期取临期天数：周订用 WEEKLY 阈值，其余用普通阈值。 */
export function getExpiringWithinDaysForSnapshot(snapshot) {
  return isWeeklyUsageSnapshot(snapshot)
    ? getExpiringWithinDaysWeekly()
    : getExpiringWithinDays();
}

/**
 * 通知通道配置。channel+botId 都有才算启用；目前仅 wecom。
 * @returns {{ enabled: boolean, channel: string, botId: string, hour: number, minute: number }}
 */
export function getNotifyConfig() {
  const config = getAppConfig();
  const channel = String(config.notifyChannel || '')
    .trim()
    .toLowerCase();
  const botId = String(config.notifyBotId || '').trim();
  const hour = Number.isFinite(config.notifyHour) ? config.notifyHour : 9;
  const minute = Number.isFinite(config.notifyMinute) ? config.notifyMinute : 30;
  return {
    enabled: Boolean(channel && botId),
    channel,
    botId,
    hour,
    minute,
  };
}

export function getConfigPath() {
  return ENV_PATH;
}
