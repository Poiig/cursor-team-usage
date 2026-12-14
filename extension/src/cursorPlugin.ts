/**
 * 把扩展内嵌的 Cursor Plugin（含 presence hook）注册进宿主。
 * 文档仍写 registerPath；运行时多为 addPlugin（论坛确认），两者都试。
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import * as vscode from 'vscode';

type PluginConfig = { path: string };

type CursorPluginsApi = {
  addPlugin?: (config: PluginConfig) => Thenable<void> | void;
  removePlugin?: (config: PluginConfig) => Thenable<void> | void;
  registerPath?: (pluginPath: string) => void;
  unregisterPath?: (pluginPath: string) => void;
};

function pluginsApi(): CursorPluginsApi | undefined {
  const cursor = (vscode as unknown as { cursor?: { plugins?: CursorPluginsApi } }).cursor;
  return cursor?.plugins;
}

/**
 * 注册扩展包内 cursor-plugin；宿主不支持或失败时静默跳过。
 */
export function registerEmbeddedCursorPlugin(context: vscode.ExtensionContext): void {
  const pluginRoot = path.join(context.extensionPath, 'cursor-plugin');
  if (!existsSync(path.join(pluginRoot, 'hooks', 'hooks.json'))) {
    console.warn('[ctu] 内嵌 cursor-plugin/hooks 缺失，跳过注册');
    return;
  }
  const api = pluginsApi();
  if (!api) {
    console.warn('[ctu] 当前宿主无 vscode.cursor.plugins，跳过 hook 注册');
    return;
  }

  try {
    if (typeof api.addPlugin === 'function') {
      void Promise.resolve(api.addPlugin({ path: pluginRoot })).catch((e: unknown) => {
        console.warn('[ctu] addPlugin 失败:', e instanceof Error ? e.message : e);
      });
      context.subscriptions.push({
        dispose: () => {
          try {
            void Promise.resolve(api.removePlugin?.({ path: pluginRoot })).catch(() => {});
          } catch {
            /* ignore */
          }
        },
      });
      return;
    }
    if (typeof api.registerPath === 'function') {
      api.registerPath(pluginRoot);
      context.subscriptions.push({
        dispose: () => {
          try {
            api.unregisterPath?.(pluginRoot);
          } catch {
            /* ignore */
          }
        },
      });
    }
  } catch (e) {
    console.warn('[ctu] 注册 cursor-plugin 失败:', e instanceof Error ? e.message : e);
  }
}
