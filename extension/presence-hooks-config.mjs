/**
 * 生成写进 ~/.cursor/hooks.json 的命令。
 * 用户 hook 不会设置 CURSOR_PLUGIN_ROOT，相对路径在 Agents 窗口里也不稳。
 */
import path from 'node:path';

/**
 * @param {string} hookDir 固定脚本目录
 * @param {string} [platform]
 */
export function presenceUserHookCommand(hookDir, platform = process.platform) {
  const file = platform === 'win32' ? 'run-report.cmd' : 'run-report.sh';
  const script = path.join(hookDir, file);
  const quoted = `"${String(script).replace(/"/g, '\\"')}"`;
  if (platform === 'win32') return `cmd /c ${quoted}`;
  return `bash ${quoted}`;
}
