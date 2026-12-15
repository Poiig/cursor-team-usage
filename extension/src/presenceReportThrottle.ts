/**
 * IDE 完整上报节流（备份通道）。
 * Hook 每次触发都报，不走本文件的 10 分钟间隔；成功后写入同一 state，供 IDE 让路。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  IDE_PRESENCE_REPORT_MIN_INTERVAL_MS,
  shouldSkipByLastOk,
} from '../presence-skip.mjs';

const DATA_DIR = path.join(os.homedir(), '.cursor', 'ctu-presence');
const STATE_PATH = path.join(DATA_DIR, 'report.state.json');

/** 与 presence-skip.mjs 一致，供扩展侧引用。 */
export const PRESENCE_REPORT_MIN_INTERVAL_MS = IDE_PRESENCE_REPORT_MIN_INTERVAL_MS;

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
 * IDE 定时/启动静默上报：距上次成功（含 Hook）不足 10 分钟则跳过。
 * 切换账号、门禁 ensure、命令「立即上报」传 force 绕过。
 */
export function shouldSkipPresenceReport(opts?: { force?: boolean; nowMs?: number }): boolean {
  return shouldSkipByLastOk(readState().lastOkAt, PRESENCE_REPORT_MIN_INTERVAL_MS, opts);
}

/** 扩展侧上报成功后写入，供后续 IDE 备份读取（Hook 本身不节流）。 */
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
