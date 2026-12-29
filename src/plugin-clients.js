/** 每个看板用户最近一次安装 / 上报 / 心跳的插件状态。落存储驱动。 */

import { isNewerVersion } from './extension-asset.js';
import { cleanHookVerify } from './hook-verify.js';
import {
  deletePluginClient,
  loadPluginClientsMap,
  savePluginClient,
} from './store.js';

/** 插件每 2 分钟心跳；5 分钟无心跳视为离线（约 2.5 个周期，容忍偶发丢包）。 */
export const PLUGIN_ONLINE_MS = 5 * 60 * 1000;

/** @param {unknown} value @param {number} max */
function cleanToken(value, max) {
  const text = String(value || '').trim();
  if (!text || text.length > max) return '';
  return /^[\w.+-]+$/.test(text) ? text : '';
}

/**
 * 插件版本：兼容旧 Hook 上报的 hook-0.2.x，门禁/比较只认 semver 本体。
 * @param {unknown} value
 * @param {number} [max]
 */
export function normalizePluginVersion(value, max = 40) {
  const raw = cleanToken(value, max);
  if (!raw) return '';
  const m = /^hook-(.+)$/i.exec(raw);
  return m ? cleanToken(m[1], max) : raw;
}

/**
 * 清洗主机名，避免日志/库被换行污染。
 * @param {unknown} value
 */
function cleanHostname(value) {
  return String(value || '')
    .replace(/[\r\n]/g, '')
    .trim()
    .slice(0, 80);
}

/**
 * 首次心跳/上报记下主机名后不再改写，避免伪造别人的机器名去领本机账号。
 * shortcut: 换电脑要重新从看板安装插件才会清空主机名，未做自助解锁。
 */
function lockedHostname(prevHostname, incoming) {
  const locked = cleanHostname(prevHostname);
  if (locked) return locked;
  return cleanHostname(incoming) || null;
}

/**
 * 最近心跳（或顺带写心跳的上报）是否仍在在线窗口内。
 * @param {string | null | undefined} heartbeatAt
 * @param {number} [now]
 */
export function isPluginOnline(heartbeatAt, now = Date.now()) {
  const at = Date.parse(String(heartbeatAt || ''));
  return Number.isFinite(at) && now - at <= PLUGIN_ONLINE_MS;
}

/**
 * 展示用：安装时间更新的用安装版本，上报时间更新的用正在跑的版本。
 * @param {any} row
 */
export function pluginClientView(row) {
  if (!row) return null;
  const reportNewer =
    row.reportedAt && (!row.installedAt || String(row.reportedAt) >= String(row.installedAt));
  const version = normalizePluginVersion(
    reportNewer ? row.reportVersion || row.version : row.version || row.reportVersion,
  );
  const build = reportNewer ? row.reportBuild || row.build : row.build || row.reportBuild;
  if (!version) return null;
  const reportedAt = row.reportedAt || null;
  const heartbeatAt = row.heartbeatAt || null;
  return {
    version,
    build: build || null,
    installedAt: row.installedAt || null,
    reportedAt,
    heartbeatAt,
    hostname: row.hostname || null,
    grokVersion: row.grokVersion || null,
    state: reportedAt ? 'reported' : 'installed',
    online: isPluginOnline(heartbeatAt),
    hookVerify: row.hookVerify?.reason ? row.hookVerify : null,
  };
}

/**
 * 个性化安装包被下载时记下版本。版本以服务端实际下发的为准。
 * @param {string} username
 * @param {{ version?: string, build?: string }} info
 */
export async function recordPluginInstall(username, info) {
  const name = String(username || '').trim();
  const version = normalizePluginVersion(info?.version);
  if (!name || !version) return null;
  const rows = await loadPluginClientsMap();
  const prev = rows[name] || {};
  const next = {
    ...prev,
    version,
    build: cleanToken(info?.build, 64) || null,
    installedAt: new Date().toISOString(),
    hostname: null,
  };
  await savePluginClient(name, next);
  return pluginClientView(next);
}

/**
 * 签名通过的上报（含首次注册账号）更新正在使用的版本，并顺带刷新心跳。
 * @param {string} username
 * @param {{ version?: string, build?: string, hostname?: string, grokVersion?: string }} info
 */
export async function recordPluginReport(username, info) {
  const name = String(username || '').trim();
  if (!name) return null;
  const rows = await loadPluginClientsMap();
  const prev = rows[name] || {};
  const version =
    normalizePluginVersion(info?.version) || prev.reportVersion || prev.version || '';
  if (!version) return null;
  const now = new Date().toISOString();
  const next = {
    ...prev,
    reportVersion: version,
    reportBuild: cleanToken(info?.build, 64) || prev.reportBuild || null,
    grokVersion: cleanToken(info?.grokVersion, 40) || prev.grokVersion || null,
    reportedAt: now,
    heartbeatAt: now,
    hostname: lockedHostname(prev.hostname, info?.hostname),
  };
  await savePluginClient(name, next);
  return pluginClientView(next);
}

/**
 * IDE 开着时的轻量心跳：不读会话、不入上报日志，只刷新在线时间。
 * @param {string} username
 * @param {{ version?: string, build?: string, hostname?: string, grokVersion?: string }} info
 */
export async function recordPluginHeartbeat(username, info) {
  const name = String(username || '').trim();
  if (!name) return null;
  const rows = await loadPluginClientsMap();
  const prev = rows[name] || {};
  const version =
    normalizePluginVersion(info?.version) || prev.reportVersion || prev.version || '';
  if (!version) return null;
  const next = {
    ...prev,
    version: prev.version || version,
    grokVersion: cleanToken(info?.grokVersion, 40) || prev.grokVersion || null,
    heartbeatAt: new Date().toISOString(),
    hostname: lockedHostname(prev.hostname, info?.hostname),
  };
  await savePluginClient(name, next);
  return pluginClientView(next);
}

export async function listPluginClientViews() {
  const rows = await loadPluginClientsMap();
  /** @type {Record<string, ReturnType<typeof pluginClientView>>} */
  const out = {};
  for (const [name, row] of Object.entries(rows)) {
    const view = pluginClientView(row);
    if (view) out[name] = view;
  }
  return out;
}

/**
 * 单用户插件视图；登录门禁只查自己，不必拉全表。
 * @param {string} username
 */
export async function getPluginClientView(username) {
  const name = String(username || '').trim();
  if (!name) return null;
  const rows = await loadPluginClientsMap();
  return pluginClientView(rows[name] || null);
}

/**
 * 记下最近一次 Hook 自检或执行失败，供上报报表看是没挂上还是脚本坏了。
 * @param {string} username
 * @param {{ ok?: unknown, reason?: unknown, detail?: unknown, source?: unknown }} info
 */
export async function recordPluginHookVerify(username, info) {
  const name = String(username || '').trim();
  const hookVerify = cleanHookVerify(info);
  if (!name || !hookVerify) return null;
  const rows = await loadPluginClientsMap();
  const prev = rows[name];
  if (!prev) return null;
  const next = { ...prev, hookVerify };
  await savePluginClient(name, next);
  return pluginClientView(next);
}

/**
 * 普通用户登录门禁：须装最新版且心跳仍在线。
 * @param {ReturnType<typeof pluginClientView> | null | undefined} plugin
 * @param {string | null | undefined} latestVersion
 */
export function buildPluginGate(plugin, latestVersion) {
  const latest = String(latestVersion || '').trim() || null;
  /** @type {Array<'missing' | 'outdated' | 'stale'>} */
  const reasons = [];
  if (!plugin?.version) {
    reasons.push('missing');
  } else {
    if (latest && isNewerVersion(latest, plugin.version)) reasons.push('outdated');
    if (plugin.online !== true) reasons.push('stale');
  }
  return {
    blocked: reasons.length > 0,
    reasons,
    latestVersion: latest,
  };
}

/** @param {string} username */
export async function forgetPluginClient(username) {
  const name = String(username || '').trim();
  if (!name) return;
  await deletePluginClient(name);
}
