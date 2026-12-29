/**
 * 插件自动/手动升级审计：落应用日志，成功时同步 plugin_clients 安装版本。
 */

import { writeAppLog } from './app-log.js';
import { normalizePluginVersion, recordPluginInstall } from './plugin-clients.js';

/**
 * 规范化升级日志字段，供落库与单测。
 * @param {{
 *   operatorUsername?: string,
 *   source?: string,
 *   ok?: boolean,
 *   fromVersion?: string,
 *   toVersion?: string,
 *   hostname?: string,
 *   error?: string,
 *   build?: string,
 *   grokVersion?: string,
 * }} input
 */
export function pluginUpgradeLogFields(input) {
  const ok = input.ok !== false;
  const source = String(input.source || '').trim() || 'unknown';
  return {
    操作者: String(input.operatorUsername || '').trim() || undefined,
    来源: source,
    结果: ok ? '成功' : '失败',
    旧版本: normalizePluginVersion(input.fromVersion) || undefined,
    新版本: normalizePluginVersion(input.toVersion) || undefined,
    Grok版本: String(input.grokVersion || '').trim().slice(0, 40) || undefined,
    主机名: input.hostname ? String(input.hostname).trim().slice(0, 80) : undefined,
    错误: ok ? undefined : String(input.error || '升级失败').slice(0, 300),
  };
}

/**
 * @param {{
 *   operatorUsername: string,
 *   source: 'hook' | 'ide' | 'manual' | 'gate',
 *   ok?: boolean,
 *   fromVersion?: string,
 *   toVersion?: string,
 *   hostname?: string,
 *   error?: string,
 *   build?: string,
 *   grokVersion?: string,
 * }} input
 */
export async function recordPluginUpgrade(input) {
  const name = String(input.operatorUsername || '').trim();
  if (!name) {
    const err = new Error('缺少操作者');
    err.status = 400;
    throw err;
  }
  const fields = pluginUpgradeLogFields({ ...input, operatorUsername: name });
  await writeAppLog('插件升级', { 步骤: '完成', ...fields });
  if (input.ok !== false) {
    const toVersion = normalizePluginVersion(input.toVersion);
    if (toVersion) {
      await recordPluginInstall(name, {
        version: toVersion,
        build: input.build,
      });
    }
  }
  return fields;
}
