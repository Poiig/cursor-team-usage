/**
 * Hook / IDE 完整上报节流与版本比较：纯函数，便于单测。
 * Hook 每次触发都报（内网，不节流）；IDE 定时/启动作备份（10 分钟）。
 */

import path from 'node:path';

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

const WIN_CLI_EXT = /\.(cmd|exe|bat)$/i;

/** 与 VS Code 扩展目录命名一致：publisher.name-version。 */
export function reporterInstallFolderName(version) {
  return `poiig.cursor-team-usage-reporter-${String(version || '').trim()}`;
}

/**
 * Windows 上并发装扩展、或杀毒扫目录时，宿主把临时目录 rename 到正式名会 EPERM/EEXIST。
 * @param {unknown} error
 */
export function isExtensionInstallBusyError(error) {
  const msg = String(
    error && typeof error === 'object' && 'message' in error
      ? /** @type {{ message?: unknown }} */ (error).message
      : error || '',
  );
  return /\b(EPERM|EBUSY|EEXIST|ENOTEMPTY)\b/i.test(msg);
}

/**
 * Windows 上 Node 只能拉起 .cmd/.exe/.bat。`where cursor` 常先给出无后缀 Unix 脚本，
 * 该文件 exists 但 spawn 会 ENOENT，须改用同目录的 cursor.cmd。
 * @param {string} hit
 * @param {(p: string) => boolean} exists
 * @returns {string}
 */
export function resolveWindowsCursorCli(hit, exists) {
  const raw = String(hit || '').trim();
  if (!raw) return '';
  if (WIN_CLI_EXT.test(raw) && exists(raw)) return raw;
  const base = raw.replace(WIN_CLI_EXT, '');
  for (const ext of ['.cmd', '.exe', '.bat']) {
    const cand = base + ext;
    if (exists(cand)) return cand;
  }
  return '';
}

/**
 * 从 where/which 输出里挑出可 spawn 的 cursor CLI。Windows 会扫完全部命中，避免第一条是 Unix 脚本。
 * @param {unknown} lookupStdout
 * @param {string} [platform]
 * @param {(p: string) => boolean} exists
 * @returns {string}
 */
export function pickCursorCliFromLookup(lookupStdout, platform, exists) {
  const hits = String(lookupStdout || '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (platform === 'win32') {
    for (const hit of hits) {
      const resolved = resolveWindowsCursorCli(hit, exists);
      if (resolved) return resolved;
    }
    return '';
  }
  return hits.find((p) => exists(p)) || '';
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
 * Hook 若跑在 Cursor 自带 node 上，CLI 就在同一套 app/bin 里，不依赖 PATH/Homebrew。
 * @param {string} execPath
 * @param {string} [platform]
 * @returns {string}
 */
export function cursorCliFromNodeExecPath(execPath, platform = process.platform) {
  const p = String(execPath || '');
  if (!p) return '';
  const pth = platform === 'win32' ? path.win32 : path.posix;
  const base = pth.basename(p).toLowerCase();
  if (platform === 'win32') {
    if (base !== 'node.exe') return '';
  } else if (base !== 'node') {
    return '';
  }
  const helpers = pth.dirname(p);
  if (pth.basename(helpers).toLowerCase() !== 'helpers') return '';
  const resources = pth.dirname(helpers);
  if (pth.basename(resources).toLowerCase() !== 'resources') return '';
  const app = pth.dirname(resources);
  if (pth.basename(app).toLowerCase() !== 'app') return '';
  return pth.join(app, 'bin', platform === 'win32' ? 'cursor.cmd' : 'cursor');
}

/**
 * CLI 在 resources/app/bin 下，helper Node 在同级 resources/helpers。自定义安装目录也能反推。
 * @param {string} cliPath
 * @param {string} [platform]
 * @returns {string}
 */
export function cursorHelperNodeFromCliPath(cliPath, platform = process.platform) {
  const raw = String(cliPath || '').trim();
  if (!raw) return '';
  const pth = platform === 'win32' ? path.win32 : path.posix;
  const bin = pth.dirname(raw);
  if (pth.basename(bin).toLowerCase() !== 'bin') return '';
  const app = pth.dirname(bin);
  if (pth.basename(app).toLowerCase() !== 'app') return '';
  return pth.join(app, 'resources', 'helpers', platform === 'win32' ? 'node.exe' : 'node');
}

/**
 * 从正在跑的 Cursor 可执行文件反推 helper Node。Windows 自定义目录如 D:\cursor 靠这个。
 * @param {string} exePath
 * @param {string} [platform]
 * @returns {string}
 */
export function cursorHelperNodeFromCursorExe(exePath, platform = process.platform) {
  const raw = String(exePath || '').trim();
  if (!raw) return '';
  const pth = platform === 'win32' ? path.win32 : path.posix;
  const base = pth.basename(raw).toLowerCase();
  if (platform === 'darwin') {
    if (base !== 'cursor') return '';
    const macos = pth.dirname(raw);
    if (pth.basename(macos) !== 'MacOS') return '';
    return pth.join(pth.dirname(macos), 'Resources', 'app', 'resources', 'helpers', 'node');
  }
  if (platform === 'win32') {
    if (base !== 'cursor.exe') return '';
    return pth.join(pth.dirname(raw), 'resources', 'app', 'resources', 'helpers', 'node.exe');
  }
  if (base !== 'cursor') return '';
  return pth.join(pth.dirname(raw), 'resources', 'app', 'resources', 'helpers', 'node');
}

/**
 * 常见安装位置上的 helper Node。读 state.vscdb 要靠它自带的 node:sqlite。
 * @param {string} platform
 * @param {string} home
 * @param {Record<string, string | undefined>} [env]
 * @returns {string[]}
 */
export function cursorHelperNodeWellKnownPaths(platform, home, env = {}) {
  const seen = new Set();
  const out = [];
  for (const cli of cursorCliWellKnownPaths(platform, home, env)) {
    const nodePath = cursorHelperNodeFromCliPath(cli, platform);
    if (!nodePath || seen.has(nodePath)) continue;
    seen.add(nodePath);
    out.push(nodePath);
  }
  return out;
}

/**
 * 官网安装与包管理器的常见 CLI 位置。Hook 的 PATH 经常没有 brew，所以不能只靠 which。
 * @param {string} platform
 * @param {string} home
 * @param {Record<string, string | undefined>} [env]
 * @returns {string[]}
 */
export function cursorCliWellKnownPaths(platform, home, env = {}) {
  if (platform === 'darwin') {
    return [
      '/Applications/Cursor.app/Contents/Resources/app/bin/cursor',
      path.posix.join(home, 'Applications', 'Cursor.app', 'Contents', 'Resources', 'app', 'bin', 'cursor'),
      '/opt/homebrew/bin/cursor',
      '/usr/local/bin/cursor',
    ];
  }
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local');
    const pf = env.ProgramW6432 || env.ProgramFiles || 'C:\\Program Files';
    const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    return [
      path.win32.join(local, 'Programs', 'cursor', 'resources', 'app', 'bin', 'cursor.cmd'),
      path.win32.join(local, 'Programs', 'Cursor', 'resources', 'app', 'bin', 'cursor.cmd'),
      path.win32.join(local, 'Programs', 'cursor', 'resources', 'app', 'bin', 'cursor.exe'),
      path.win32.join(local, 'Programs', 'Cursor', 'resources', 'app', 'bin', 'cursor.exe'),
      path.win32.join(pf, 'Cursor', 'resources', 'app', 'bin', 'cursor.cmd'),
      path.win32.join(pf, 'cursor', 'resources', 'app', 'bin', 'cursor.cmd'),
      path.win32.join(pf86, 'Cursor', 'resources', 'app', 'bin', 'cursor.cmd'),
      path.win32.join(pf, 'Cursor', 'resources', 'app', 'bin', 'cursor.exe'),
      path.win32.join(pf, 'cursor', 'resources', 'app', 'bin', 'cursor.exe'),
    ];
  }
  return [
    path.posix.join(home, '.cursor-bin', 'cursor'),
    '/usr/share/cursor/resources/app/bin/cursor',
    '/usr/share/cursor/bin/cursor',
    '/opt/Cursor/resources/app/bin/cursor',
    '/usr/local/bin/cursor',
    '/usr/bin/cursor',
  ];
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
