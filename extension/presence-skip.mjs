/**
 * Hook / IDE 完整上报节流：纯函数，便于单测。
 * Hook 打开必报（仅短防抖）；IDE 定时/启动作备份（10 分钟）。
 */

/** IDE 启动与定时上报：距上次成功不足此时长则跳过。 */
export const IDE_PRESENCE_REPORT_MIN_INTERVAL_MS = 10 * 60 * 1000;

/** Hook：合并同一次打开的 sessionStart + workspaceOpen，不挡再次打开。 */
export const HOOK_PRESENCE_BURST_MS = 15 * 1000;

/**
 * @param {unknown} lastOkAt ISO 时间或空
 * @param {number} intervalMs
 * @param {{ force?: boolean, nowMs?: number }} [opts]
 */
export function shouldSkipByLastOk(lastOkAt, intervalMs, opts = {}) {
  if (opts.force) return false;
  const lastAt = Date.parse(String(lastOkAt || ''));
  if (!Number.isFinite(lastAt)) return false;
  const now = opts.nowMs ?? Date.now();
  return now - lastAt < intervalMs;
}
