/** Reporter 自动上报审计日志，落存储驱动。 */

import { randomUUID } from 'node:crypto';
import { countStoredReportEvents, insertReportEvent, listStoredReportEvents, pruneReportEvents } from './store.js';
import { REPORT_EVENTS_MAX } from './store-side-data.js';

/** 客户端附带的本机错误日志，截断后才能进上报记录。 */
export function cleanClientErrorLogs(value) {
  const text = Array.isArray(value)
    ? value.map((row) => String(row || '')).join('\n')
    : String(value || '');
  const cleaned = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
  return cleaned ? cleaned.slice(-8000) : null;
}

/** @param {Record<string, unknown>} input */
export async function recordReportEvent(input) {
  const errorLogs = cleanClientErrorLogs(input?.errorLogs);
  await insertReportEvent({
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    ...input,
    errorLogs: errorLogs || undefined,
  });
  await pruneReportEvents(REPORT_EVENTS_MAX);
}

export const HOOK_FIRE_EVENTS = new Set([
  'sessionStart',
  'workspaceOpen',
  'stop',
  'sessionEnd',
  'subagentStop',
  'postToolUseFailure',
  'manual',
]);

/** 单轮 token 超过这个量级只可能是脏数据。 */
const HOOK_FIRE_TOKENS_MAX = 1e10;

/**
 * Hook 触发上报里只收这几项，非法事件直接丢掉。没有 token 按 0 记。
 * @param {any} body
 */
export function normalizeHookFire(body) {
  const event = String(body?.event || '').trim();
  if (!HOOK_FIRE_EVENTS.has(event)) return null;
  const text = (v, max) =>
    String(v ?? '')
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .trim()
      .slice(0, max) || null;
  const raw = Number(body?.tokenTotal ?? body?.tokens);
  const tokenTotal =
    Number.isFinite(raw) && raw > 0 ? Math.min(Math.round(raw), HOOK_FIRE_TOKENS_MAX) : 0;
  return {
    event,
    hostname: text(body?.hostname, 120),
    pluginVersion: text(body?.pluginVersion, 40),
    grokVersion: text(body?.grokVersion, 40),
    email: text(body?.email, 200),
    tokenTotal,
  };
}

/** @param {number} [limit] @param {number} [offset] @param {object} [search] */
export async function listReportEvents(limit = 200, offset = 0, search = null) {
  const n = Math.max(1, Math.min(1000, Number(limit) || 200));
  return listStoredReportEvents(n, Math.max(0, Number(offset) || 0), search);
}

/** 日志页分页要上报记录总数。 @param {object} [search] */
export async function countReportEvents(search = null) {
  return countStoredReportEvents(search);
}

/** 报表统计要扫保留期内全部上报，不受日志页 1000 条上限限制。 */
export async function listReportEventsForStats() {
  return listStoredReportEvents(REPORT_EVENTS_MAX);
}
