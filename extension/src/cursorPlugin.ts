/**
 * 扩展激活时把 presence hook 合并进 ~/.cursor/hooks.json。
 * 插件 hook 受第三方扩展开关控制，装进用户 hook 后 Agents 窗口也会跑。
 */
import os from 'node:os';
import path from 'node:path';
import * as vscode from 'vscode';
import { syncPresenceUserHooksFromExtension } from '../presence-user-hooks.mjs';
import { ctuInfo, ctuWarn } from './ctuLog';

type CursorPluginsApi = {
  removePlugin?: (config: { path: string }) => Thenable<void> | void;
  unregisterPath?: (pluginPath: string) => void;
};

export type CursorPluginRegisterResult = {
  ok: boolean;
  pluginRoot: string | null;
  reason?: string;
};

/** 旧版用 addPlugin / 本地插件目录登记，升级后卸掉，避免和用户 hook 各报一次。 */
async function dropLegacyPluginHooks(extensionPath: string): Promise<void> {
  const cursor = (vscode as unknown as { cursor?: { plugins?: CursorPluginsApi } }).cursor;
  const api = cursor?.plugins;
  if (!api) return;
  const roots = [
    path.join(os.homedir(), '.cursor', 'plugins', 'local', 'cursor-team-usage-presence'),
    path.join(extensionPath, 'cursor-plugin'),
  ];
  for (const pluginRoot of roots) {
    try {
      if (typeof api.removePlugin === 'function') {
        await Promise.resolve(api.removePlugin({ path: pluginRoot }));
      } else {
        api.unregisterPath?.(pluginRoot);
      }
    } catch {
      /* 没登记过也会走到这里 */
    }
  }
}

/** 安装时注入。失败只记日志，不挡 IDE 上报。 */
export async function registerEmbeddedCursorPlugin(
  context: { extensionPath: string },
): Promise<CursorPluginRegisterResult> {
  await dropLegacyPluginHooks(context.extensionPath);
  try {
    const dest = syncPresenceUserHooksFromExtension(context.extensionPath);
    ctuInfo('extension', `presence hook 已写入用户 hooks: ${dest}`);
    return { ok: true, pluginRoot: dest };
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    ctuWarn('extension', '写入用户 hook 失败:', reason);
    return { ok: false, pluginRoot: null, reason };
  }
}
