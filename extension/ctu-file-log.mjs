/**
 * 本机插件 / Hook 统一排查日志：~/.cursor/ctu-presence/logs/YYYY-MM-DD.log
 * 按本地日历日切分，默认保留 30 天。
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CTU_DATA_DIR = path.join(os.homedir(), '.cursor', 'ctu-presence');
export const CTU_LOG_DIR = path.join(CTU_DATA_DIR, 'logs');
export const CTU_LOG_RETENTION_DAYS = 30;
const LEGACY_REPORT_LOG = path.join(CTU_DATA_DIR, 'report.log');

/** @type {boolean} */
let legacyNoteWritten = false;

/**
 * 本地日历日期键 YYYY-MM-DD。
 * @param {Date} [d]
 */
export function ctuLogDateKey(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * @param {Date} [d]
 */
export function ctuLogFilePathForDate(d = new Date()) {
  return path.join(CTU_LOG_DIR, `${ctuLogDateKey(d)}.log`);
}

/**
 * @param {Date} [d]
 */
function formatTimestamp(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}:${ss}`;
}

function ensureLogDir() {
  if (!existsSync(CTU_LOG_DIR)) mkdirSync(CTU_LOG_DIR, { recursive: true });
}

/** 旧 report.log 只提示一次迁址，不再继续写入。 */
function noteLegacyReportLogOnce() {
  if (legacyNoteWritten || !existsSync(LEGACY_REPORT_LOG)) return;
  legacyNoteWritten = true;
  try {
    appendFileSync(
      LEGACY_REPORT_LOG,
      `[${formatTimestamp()}] 此后日志见 ${CTU_LOG_DIR}/YYYY-MM-DD.log\n`,
    );
  } catch {
    /* ignore */
  }
}

/**
 * 追加一行排查日志。
 * @param {'info' | 'warn' | 'error'} level
 * @param {string} source hook | extension | bridge | restart | …
 * @param {string} message
 */
export function ctuLog(level, source, message) {
  try {
    ensureLogDir();
    noteLegacyReportLogOnce();
    const line = `[${formatTimestamp()}] [${level}] [${source}] ${String(message || '')}\n`;
    appendFileSync(ctuLogFilePathForDate(), line);
  } catch {
    /* 落盘失败不影响主流程 */
  }
}

/**
 * 删除超过保留天数的按日日志（不含当天）。
 * @param {number} [retentionDays]
 * @param {Date} [now]
 * @param {string} [logDir] 单测可注入临时目录
 */
export function pruneCtuLogs(
  retentionDays = CTU_LOG_RETENTION_DAYS,
  now = new Date(),
  logDir = CTU_LOG_DIR,
) {
  if (!Number.isFinite(retentionDays) || retentionDays <= 0) return 0;
  let removed = 0;
  const cutoff = new Date(now);
  cutoff.setHours(0, 0, 0, 0);
  cutoff.setDate(cutoff.getDate() - Math.floor(retentionDays));

  let names = [];
  try {
    names = readdirSync(logDir);
  } catch (e) {
    if (e && /** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return 0;
    return 0;
  }

  for (const name of names) {
    if (!/^\d{4}-\d{2}-\d{2}\.log$/.test(name)) continue;
    const key = name.slice(0, 10);
    const fileDate = new Date(`${key}T12:00:00`);
    if (Number.isNaN(fileDate.getTime())) continue;
    if (fileDate >= cutoff) continue;
    try {
      unlinkSync(path.join(logDir, name));
      removed += 1;
    } catch {
      /* 单文件失败忽略 */
    }
  }
  return removed;
}

/**
 * 单测用：向指定目录写一行（不碰用户目录）。
 * @param {string} logDir
 * @param {string} dateKey YYYY-MM-DD
 * @param {string} line
 */
export function writeCtuLogLineForTest(logDir, dateKey, line) {
  if (!existsSync(logDir)) mkdirSync(logDir, { recursive: true });
  writeFileSync(path.join(logDir, `${dateKey}.log`), `${line}\n`, { flag: 'a' });
}

/** Hook 把 skip/fail 记成 info，上报时仍要当错误日志带走。 */
const ERROR_LOG_LINE =
  /\[(warn|error)\]|上报跳过|\[hook\] skip:|\[hook\] fail|\[hook\] leave: HTTP|\[hook\] leave: (?!已通知)/;

/**
 * 取今天和昨天的错误/跳过日志，供上报附带排查。
 * @param {Date} [now]
 * @param {string} [logDir]
 * @param {number} [maxLines]
 * @param {number} [maxChars]
 */
export function recentCtuErrorLogs(
  now = new Date(),
  logDir = CTU_LOG_DIR,
  maxLines = 40,
  maxChars = 8000,
) {
  const days = [new Date(now.getTime() - 24 * 60 * 60 * 1000), now];
  /** @type {string[]} */
  const lines = [];
  for (const day of days) {
    const file = path.join(logDir, `${ctuLogDateKey(day)}.log`);
    if (!existsSync(file)) continue;
    try {
      for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
        if (line && ERROR_LOG_LINE.test(line)) lines.push(line);
      }
    } catch {
      /* 读失败不影响上报 */
    }
  }
  let text = lines.slice(-maxLines).join('\n');
  if (text.length > maxChars) text = text.slice(text.length - maxChars);
  return text;
}
