/**
 * 按宿主平台生成 presence Hook 的 hooks.json。
 * Windows 只挂 cmd；macOS/Linux 只挂 bash，避免双端互相踩。
 */

/** @param {string} [platform] */
export function presenceHookCommand(platform = process.platform) {
  if (platform === 'win32') {
    return 'cmd /c "${CURSOR_PLUGIN_ROOT}/hooks/run-report.cmd"';
  }
  return 'bash "${CURSOR_PLUGIN_ROOT}/hooks/run-report.sh"';
}

/**
 * @param {string} [platform]
 * @returns {{ version: number, hooks: Record<string, Array<{ command: string, timeout: number }>> }}
 */
export function buildPresenceHooksJson(platform = process.platform) {
  const command = presenceHookCommand(platform);
  const entry = [{ command, timeout: 35 }];
  return {
    version: 1,
    hooks: {
      sessionStart: entry,
      workspaceOpen: entry,
    },
  };
}
