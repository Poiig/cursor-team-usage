/**
 * 扩展侧薄封装：排查日志落盘到 ~/.cursor/ctu-presence/logs/
 */
import {
  ctuLog as writeCtuLog,
  pruneCtuLogs,
  CTU_LOG_RETENTION_DAYS,
} from '../ctu-file-log.mjs';

export { pruneCtuLogs, CTU_LOG_RETENTION_DAYS };

/**
 * @param {'info' | 'warn' | 'error'} level
 * @param {string} source
 * @param {unknown} parts
 */
function formatParts(parts: unknown[]): string {
  return parts
    .map((p) => {
      if (p instanceof Error) return p.message || String(p);
      if (typeof p === 'string') return p;
      try {
        return JSON.stringify(p);
      } catch {
        return String(p);
      }
    })
    .join(' ');
}

/** @param {...unknown} parts */
export function ctuInfo(source: string, ...parts: unknown[]) {
  writeCtuLog('info', source, formatParts(parts));
}

/** @param {...unknown} parts */
export function ctuWarn(source: string, ...parts: unknown[]) {
  writeCtuLog('warn', source, formatParts(parts));
}

/** @param {...unknown} parts */
export function ctuError(source: string, ...parts: unknown[]) {
  writeCtuLog('error', source, formatParts(parts));
}

/** 扩展启动时清理过期按日日志。 */
export function pruneCtuLogsOnActivate() {
  try {
    const n = pruneCtuLogs(CTU_LOG_RETENTION_DAYS);
    if (n > 0) ctuInfo('extension', `已清理过期日志 ${n} 个（保留 ${CTU_LOG_RETENTION_DAYS} 天）`);
  } catch {
    /* ignore */
  }
}
