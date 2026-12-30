/**
 * 把 presence hook 落到 ~/.cursor/ctu-presence，并合并进用户 hooks.json。
 * 插件 hook 在第三方扩展开关关闭时不会执行；用户 hook 会。
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { presenceUserHookCommand } from './presence-hooks-config.mjs';
import { isNewerVersion } from './presence-skip.mjs';

const HOOK_FILES = ['ctu-hook-report.mjs', 'run-report.sh', 'run-report.cmd'];

/** 脚本在 hooks/ 下，依赖在上一级；扩展包里依赖在 cursor-plugin 的上一级。 */
const HELPER_FILES = [
  'presence-skip.mjs',
  'ctu-file-log.mjs',
  'presence-hooks-config.mjs',
  'presence-user-hooks.mjs',
];

const REPORTER_DIR_PREFIX = 'poiig.cursor-team-usage-reporter-';
const USER_HOOK_STEPS = [
  'sessionStart',
  'workspaceOpen',
  'stop',
  'sessionEnd',
  'subagentStop',
  'postToolUseFailure',
];

/**
 * 固定目录。命令写绝对路径后，扩展升级不用改 hooks.json 里的路径。
 * @param {string} [home]
 */
export function presenceHookDir(home = os.homedir()) {
  return path.join(home, '.cursor', 'ctu-presence', 'hooks');
}

/**
 * @param {string} [home]
 */
export function userHooksFile(home = os.homedir()) {
  return path.join(home, '.cursor', 'hooks.json');
}

/**
 * @param {string} buildInfoPath
 */
function readBuildVersion(buildInfoPath) {
  try {
    const parsed = JSON.parse(readFileSync(buildInfoPath, 'utf8'));
    return String(parsed.version || '');
  } catch {
    return '';
  }
}

/**
 * 认我们自己的条目，避免改到别人写进同一文件的 hook。
 * @param {unknown} command
 */
function isOurHookCommand(command) {
  if (typeof command !== 'string') return false;
  if (/[/\\]ctu-presence[/\\]hooks[/\\]run-report\.(sh|cmd)/.test(command)) return true;
  // 旧版 local 插件和 addPlugin 登记过的命令，升级时从用户 hooks 里摘掉
  return /cursor-team-usage-presence/.test(command) && /run-report\.(sh|cmd)/.test(command);
}

/**
 * @param {string} file
 * @param {unknown} data
 */
function writeJsonAtomic(file, data) {
  const body = `${JSON.stringify(data, null, 2)}\n`;
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, body, 'utf8');
  try {
    renameSync(tmp, file);
  } catch {
    // Windows 不能用 rename 覆盖已有文件
    writeFileSync(file, body, 'utf8');
    try {
      unlinkSync(tmp);
    } catch {
      /* ignore */
    }
  }
}

/**
 * 条目已在且命令没变时不重写，免得每次激活都改用户的 hooks.json。
 * @param {any} doc
 * @param {string} command
 */
function userHooksAlreadyInstalled(doc, command) {
  const hooks = doc?.hooks;
  if (!hooks || typeof hooks !== 'object') return false;
  return USER_HOOK_STEPS.every((step) => {
    const list = hooks[step];
    if (!Array.isArray(list)) return false;
    const ours = list.filter((item) => isOurHookCommand(item?.command));
    return ours.length === 1 && ours[0].command === command && ours[0].timeout === 35;
  });
}

/**
 * @param {any} doc
 * @param {string} command
 */
function mergeUserHooks(doc, command) {
  const hooks = doc?.hooks;
  if (hooks != null && (typeof hooks !== 'object' || Array.isArray(hooks))) {
    throw new Error('用户 hooks.json 的 hooks 不是对象，未改写');
  }
  const nextHooks = { ...(hooks || {}) };
  const entry = { command, timeout: 35 };
  for (const step of USER_HOOK_STEPS) {
    const cur = nextHooks[step];
    if (cur != null && !Array.isArray(cur)) {
      throw new Error(`用户 hooks.json 的 ${step} 不是数组，未改写`);
    }
    const kept = (cur || []).filter((item) => !isOurHookCommand(item?.command));
    kept.push(entry);
    nextHooks[step] = kept;
  }
  return { ...doc, version: doc?.version ?? 1, hooks: nextHooks };
}

/**
 * 解析失败就停。这个文件里还有别人的 hook，不能覆盖成我们的。
 * @param {string} file
 */
function readUserHooks(file) {
  if (!existsSync(file)) return { version: 1, hooks: {} };
  let doc;
  try {
    doc = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    throw new Error(`用户 hooks.json 无法解析，未改写: ${e instanceof Error ? e.message : e}`);
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error('用户 hooks.json 不是对象，未改写');
  }
  return doc;
}

/**
 * @param {string} home
 * @param {string} platform
 * @returns {boolean} 是否改了文件
 */
function ensureUserHooks(home, platform) {
  // shortcut: 和其他工具同时写这个文件会互相覆盖，下次扩展激活再补回自己的条目
  const file = userHooksFile(home);
  const command = presenceUserHookCommand(presenceHookDir(home), platform);
  const doc = readUserHooks(file);
  if (userHooksAlreadyInstalled(doc, command)) return false;
  mkdirSync(path.dirname(file), { recursive: true });
  writeJsonAtomic(file, mergeUserHooks(doc, command));
  return true;
}

/**
 * 旧版落在本地插件目录。第三方开关一旦打开，会和用户 hook 各报一次。
 * @param {string} home
 */
function removeLegacyLocalPlugin(home) {
  try {
    rmSync(path.join(home, '.cursor', 'plugins', 'local', 'cursor-team-usage-presence'), {
      recursive: true,
      force: true,
    });
  } catch {
    // Windows 上旧 hook 还在跑时目录可能删不掉，下次激活再删
  }
}

/**
 * 覆盖写入，不先删目录：Windows 上正在执行的脚本删不掉。
 * @param {string} extensionRoot
 * @param {{ platform?: string, home?: string }} opts
 */
function copyHookScripts(extensionRoot, opts) {
  const home = opts.home || os.homedir();
  const root = path.resolve(extensionRoot);
  const bundledHooks = path.join(root, 'cursor-plugin', 'hooks');
  if (!existsSync(path.join(bundledHooks, 'ctu-hook-report.mjs'))) {
    throw new Error('内嵌 cursor-plugin/hooks 缺失');
  }
  const dest = presenceHookDir(home);
  const parent = path.dirname(dest);
  mkdirSync(dest, { recursive: true });
  for (const name of HOOK_FILES) {
    const src = path.join(bundledHooks, name);
    if (existsSync(src)) copyFileSync(src, path.join(dest, name));
  }
  for (const name of HELPER_FILES) {
    const src = path.join(root, name);
    if (existsSync(src)) copyFileSync(src, path.join(parent, name));
  }
  const buildInfo = path.join(root, 'build-info.json');
  if (existsSync(buildInfo)) copyFileSync(buildInfo, path.join(parent, 'build-info.json'));
  return dest;
}

/**
 * @param {string} extensionRoot
 * @param {{ platform?: string, home?: string }} [opts]
 * @returns {string}
 */
/**
 * 看本机 hook 文件和 hooks.json 是否还挂着我们的命令。校验时不改文件。
 * @param {{ platform?: string, home?: string }} [opts]
 */
export function inspectPresenceUserHooks(opts = {}) {
  const home = opts.home || os.homedir();
  const platform = opts.platform || process.platform;
  const dir = presenceHookDir(home);
  const command = presenceUserHookCommand(dir, platform);
  /** @type {string[]} */
  const missingFiles = [];
  for (const name of HOOK_FILES) {
    if (!existsSync(path.join(dir, name))) missingFiles.push(name);
  }
  for (const name of HELPER_FILES) {
    if (!existsSync(path.join(path.dirname(dir), name))) missingFiles.push(name);
  }
  let registered = false;
  let hooksError = null;
  try {
    registered = userHooksAlreadyInstalled(readUserHooks(userHooksFile(home)), command);
  } catch (e) {
    hooksError = e instanceof Error ? e.message : String(e);
  }
  return { registered, command, missingFiles, hooksError, hookDir: dir };
}

export function syncPresenceUserHooks(extensionRoot, opts = {}) {
  const home = opts.home || os.homedir();
  const platform = opts.platform || process.platform;
  removeLegacyLocalPlugin(home);
  const dest = copyHookScripts(extensionRoot, { ...opts, home });
  ensureUserHooks(home, platform);
  return dest;
}

/**
 * 扩展激活时写入。目录里的脚本已经更新则不回退，避免旧窗口盖掉刚装上的 hook。
 * @param {string} extensionRoot
 * @param {{ platform?: string, home?: string }} [opts]
 * @returns {string}
 */
export function syncPresenceUserHooksFromExtension(extensionRoot, opts = {}) {
  const home = opts.home || os.homedir();
  const extVer = readBuildVersion(path.join(extensionRoot, 'build-info.json'));
  const localVer = readBuildVersion(path.join(path.dirname(presenceHookDir(home)), 'build-info.json'));
  removeLegacyLocalPlugin(home);
  if (extVer && localVer && isNewerVersion(localVer, extVer)) {
    ensureUserHooks(home, opts.platform || process.platform);
    return presenceHookDir(home);
  }
  return syncPresenceUserHooks(extensionRoot, opts);
}

/**
 * 已安装扩展里版本最高的那份。目录名按字符串排会把 0.2.9 排到 0.2.45 前面。
 * @param {string} [home]
 * @returns {string | null}
 */
export function findNewestReporterExtensionRoot(home = os.homedir()) {
  const root = path.join(home, '.cursor', 'extensions');
  if (!existsSync(root)) return null;
  let bestDir = null;
  let bestVer = '';
  for (const name of readdirSync(root)) {
    if (!name.startsWith(REPORTER_DIR_PREFIX)) continue;
    const dir = path.join(root, name);
    if (!existsSync(path.join(dir, 'cursor-plugin', 'hooks', 'ctu-hook-report.mjs'))) continue;
    const ver =
      readBuildVersion(path.join(dir, 'build-info.json')) ||
      name.slice(REPORTER_DIR_PREFIX.length);
    if (!bestDir || isNewerVersion(ver, bestVer)) {
      bestDir = dir;
      bestVer = ver;
    }
  }
  return bestDir;
}

/**
 * 扩展已经装到磁盘、hook 脚本还是旧的时，在上报前先换脚本。
 * 没有可拷的扩展时返回 null，不凭空改 hooks.json。
 * @param {{ platform?: string, home?: string }} [opts]
 * @returns {string | null}
 */
export function syncPresenceUserHooksIfNewer(opts = {}) {
  const home = opts.home || os.homedir();
  removeLegacyLocalPlugin(home);
  const extensionRoot = findNewestReporterExtensionRoot(home);
  if (!extensionRoot) return null;
  const extVer = readBuildVersion(path.join(extensionRoot, 'build-info.json'));
  const localVer = readBuildVersion(path.join(path.dirname(presenceHookDir(home)), 'build-info.json'));
  if (!extVer || (localVer && !isNewerVersion(extVer, localVer))) {
    ensureUserHooks(home, opts.platform || process.platform);
    return null;
  }
  return syncPresenceUserHooks(extensionRoot, opts);
}
