/**
 * 扩展与 Hook 共用席位上报节流，避免 Agents + IDE 双通道短时间重复 POST。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = path.join(os.homedir(), '.cursor', 'ctu-presence');
const STATE_PATH = path.join(DATA_DIR, 'report.state.json');

/** 与 hook 脚本默认一致：10 分钟。 */
export const PRESENCE_REPORT_MIN_INTERVAL_MS = 10 * 60 * 1000;

type PresenceReportState = {
  lastOkAt?: string;
  lastSource?: string;
};

function readState(): PresenceReportState {
  try {
    return JSON.parse(readFileSync(STATE_PATH, 'utf8')) as PresenceReportState;
  } catch {
    return {};
  }
}

function ensureDir() {
  if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
}

/**
 * 距上次成功上报不足间隔则跳过（切换账号强制上报时传 force）。
 */
export function shouldSkipPresenceReport(opts?: { force?: boolean; nowMs?: number }): boolean {
  if (opts?.force) return false;
  const lastAt = Date.parse(String(readState().lastOkAt || ''));
  if (!Number.isFinite(lastAt)) return false;
  const now = opts?.nowMs ?? Date.now();
  return now - lastAt < PRESENCE_REPORT_MIN_INTERVAL_MS;
}

/** 扩展侧上报成功后写入，供 Hook 读取。 */
export function markPresenceReportOk(source: 'extension' | 'hook' = 'extension'): void {
  try {
    ensureDir();
    const prev = readState();
    writeFileSync(
      STATE_PATH,
      JSON.stringify({
        ...prev,
        lastOkAt: new Date().toISOString(),
        lastSource: source,
      }) + '\n',
    );
  } catch {
    /* 节流失败不影响主流程 */
  }
}
