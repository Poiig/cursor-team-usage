/** Reporter 自动上报审计日志，落存储驱动。 */

import { randomUUID } from 'node:crypto';
import { insertReportEvent, listStoredReportEvents, pruneReportEvents } from './store.js';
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

/** @param {number} [limit] */
export async function listReportEvents(limit = 200) {
  const n = Math.max(1, Math.min(1000, Number(limit) || 200));
  return listStoredReportEvents(n);
}

/** 报表统计要扫保留期内全部上报，不受日志页 1000 条上限限制。 */
export async function listReportEventsForStats() {
  return listStoredReportEvents(REPORT_EVENTS_MAX);
}
