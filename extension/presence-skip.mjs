/**
 * Hook / IDE 完整上报节流与版本比较：纯函数，便于单测。
 * Hook 每次触发都报（内网，不节流）；IDE 定时/启动作备份（10 分钟）。
 */

/** IDE 启动与定时上报：距上次成功不足此时长则跳过。 */
export const IDE_PRESENCE_REPORT_MIN_INTERVAL_MS = 10 * 60 * 1000;

/** Hook 上报间隔：0 = 不节流，每次 sessionStart/workspaceOpen 都打。 */
export const HOOK_PRESENCE_BURST_MS = 0;

/** Hook 检查插件更新的最短间隔；发版后尽快跟上，仍避免每次打开都打 meta。 */
export const HOOK_UPDATE_CHECK_MIN_INTERVAL_MS = 5 * 60 * 1000;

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

/**
 * Windows 上 Node 不能直接 spawn .cmd/.bat，须经 cmd.exe。路径含空格时由 spawn 自行加引号。
 * @param {string} cli
 * @param {string[]} args
 * @param {string} [platform]
 * @param {string} [comspec]
 * @returns {{ command: string, args: string[] }}
 */
export function cursorCliSpawnSpec(cli, args, platform = process.platform, comspec) {
  const winCmd = platform === 'win32' && /\.(cmd|bat)$/i.test(String(cli || ''));
  if (!winCmd) return { command: cli, args };
  return {
    command: String(comspec || 'cmd.exe'),
    args: ['/d', '/c', cli, ...args],
  };
}

/**
 * 远程版本是否比本机新。只比数字段（与服务端 / IDE 一致）。
 * @param {unknown} remote
 * @param {unknown} local
 */
export function isNewerVersion(remote, local) {
  const parse = (v) =>
    String(v || '')
      .split('.')
      .map((n) => {
        const x = parseInt(n, 10);
        return Number.isFinite(x) ? x : 0;
      });
  const a = parse(remote);
  const b = parse(local);
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = (a[i] || 0) - (b[i] || 0);
    if (d !== 0) return d > 0;
  }
  return false;
}
