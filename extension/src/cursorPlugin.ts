/**
 * 把扩展内嵌的 Cursor Plugin（含 presence hook）按本机平台写好入口并注册进宿主。
 * 优先就地改 hooks.json；扩展目录只读时落到 globalStorage，并带上 build-info 供 Hook 读签名。
 */
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import * as vscode from 'vscode';
import { buildPresenceHooksJson } from '../presence-hooks-config.mjs';
import { ctuInfo, ctuWarn } from './ctuLog';

type PluginConfig = { path: string };

type CursorPluginsApi = {
  addPlugin?: (config: PluginConfig) => Thenable<void> | void;
  removePlugin?: (config: PluginConfig) => Thenable<void> | void;
  registerPath?: (pluginPath: string) => void;
  unregisterPath?: (pluginPath: string) => void;
};

export type CursorPluginRegisterResult = {
  ok: boolean;
  pluginRoot: string | null;
  reason?: string;
};

function pluginsApi(): CursorPluginsApi | undefined {
  const cursor = (vscode as unknown as { cursor?: { plugins?: CursorPluginsApi } }).cursor;
  return cursor?.plugins;
}

/** 把本机平台对应的 hooks.json 写到插件 hooks 目录。 */
function writePlatformHooksJson(pluginRoot: string): void {
  const hooksPath = path.join(pluginRoot, 'hooks', 'hooks.json');
  const json = buildPresenceHooksJson(process.platform);
  writeFileSync(hooksPath, `${JSON.stringify(json, null, 2)}\n`, 'utf8');
}

/**
 * 扩展目录可写则就地改 hooks；否则整包拷到 globalStorage，并附带 build-info。
 */
function resolveInstalledPluginRoot(
  context: vscode.ExtensionContext,
): { pluginRoot: string; from: 'extension' | 'storage' } {
  const bundled = path.join(context.extensionPath, 'cursor-plugin');
  if (!existsSync(path.join(bundled, 'hooks', 'hooks.json'))) {
    throw new Error('内嵌 cursor-plugin/hooks 缺失');
  }

  try {
    writePlatformHooksJson(bundled);
    return { pluginRoot: bundled, from: 'extension' };
  } catch (e) {
    ctuWarn(
      'extension',
      '扩展目录 hooks.json 不可写，改用 globalStorage:',
      e instanceof Error ? e.message : e,
    );
  }

  const storageRoot = context.globalStorageUri.fsPath;
  const dest = path.join(storageRoot, 'cursor-plugin');
  mkdirSync(storageRoot, { recursive: true });
  cpSync(bundled, dest, { recursive: true });
  writePlatformHooksJson(dest);

  // hooks 里 import ../../presence-skip.mjs / ctu-file-log.mjs；找 build-info 也看上一级
  for (const name of ['presence-skip.mjs', 'ctu-file-log.mjs']) {
    const src = path.join(context.extensionPath, name);
    if (existsSync(src)) copyFileSync(src, path.join(storageRoot, name));
  }
  const buildInfo = path.join(context.extensionPath, 'build-info.json');
  if (existsSync(buildInfo)) {
    copyFileSync(buildInfo, path.join(storageRoot, 'build-info.json'));
    copyFileSync(buildInfo, path.join(dest, 'build-info.json'));
  }
  return { pluginRoot: dest, from: 'storage' };
}

function disposePlugin(api: CursorPluginsApi, pluginRoot: string): void {
  try {
    if (typeof api.removePlugin === 'function') {
      void Promise.resolve(api.removePlugin({ path: pluginRoot })).catch(() => {});
      return;
    }
    api.unregisterPath?.(pluginRoot);
  } catch {
    /* ignore */
  }
}

/**
 * 注册内嵌 presence Hook；按平台自动选 cmd/bash 入口。
 * 宿主不支持或失败时返回 ok:false，不抛错（IDE 扩展上报仍可用）。
 */
export async function registerEmbeddedCursorPlugin(
  context: vscode.ExtensionContext,
): Promise<CursorPluginRegisterResult> {
  let pluginRoot: string | null = null;
  try {
    const installed = resolveInstalledPluginRoot(context);
    pluginRoot = installed.pluginRoot;
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    ctuWarn('extension', '准备 cursor-plugin 失败:', reason);
    return { ok: false, pluginRoot: null, reason };
  }

  const api = pluginsApi();
  if (!api) {
    const reason = '当前宿主无 vscode.cursor.plugins';
    ctuWarn('extension', `${reason}，跳过 hook 注册`);
    return { ok: false, pluginRoot, reason };
  }

  try {
    if (typeof api.addPlugin === 'function') {
      await Promise.resolve(api.addPlugin({ path: pluginRoot }));
      context.subscriptions.push({
        dispose: () => disposePlugin(api, pluginRoot!),
      });
      ctuInfo('extension', `presence hook 已注册: ${pluginRoot}`);
      return { ok: true, pluginRoot };
    }
    if (typeof api.registerPath === 'function') {
      api.registerPath(pluginRoot);
      context.subscriptions.push({
        dispose: () => disposePlugin(api, pluginRoot!),
      });
      ctuInfo('extension', `presence hook 已 registerPath: ${pluginRoot}`);
      return { ok: true, pluginRoot };
    }
    const reason = '宿主 plugins API 无 addPlugin/registerPath';
    ctuWarn('extension', reason);
    return { ok: false, pluginRoot, reason };
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    ctuWarn('extension', '注册 cursor-plugin 失败:', reason);
    return { ok: false, pluginRoot, reason };
  }
}

/** 供单测：确认已写入的 hooks 是否为本机平台入口。 */
export function readInstalledHooksCommand(pluginRoot: string): string | null {
  try {
    const raw = readFileSync(path.join(pluginRoot, 'hooks', 'hooks.json'), 'utf8');
    const j = JSON.parse(raw) as {
      hooks?: { sessionStart?: Array<{ command?: string }> };
    };
    return j.hooks?.sessionStart?.[0]?.command || null;
  } catch {
    return null;
  }
}
