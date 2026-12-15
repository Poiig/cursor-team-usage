/**
 * Hook 与 IDE 共用 ~/.cursor/ctu-presence/update.lock，避免两边同时下包安装。
 */
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CTU_DATA_DIR } from '../ctu-file-log.mjs';

const UPDATE_LOCK = path.join(CTU_DATA_DIR, 'update.lock');
const STALE_MS = 10 * 60 * 1000;

/** @returns 是否拿到锁 */
export function tryAcquireUpdateLock(source: string): boolean {
  try {
    mkdirSync(CTU_DATA_DIR, { recursive: true });
    if (existsSync(UPDATE_LOCK)) {
      const raw = JSON.parse(readFileSync(UPDATE_LOCK, 'utf8')) as { at?: string };
      const at = Date.parse(String(raw?.at || ''));
      if (Number.isFinite(at) && Date.now() - at < STALE_MS) return false;
    }
    writeFileSync(
      UPDATE_LOCK,
      JSON.stringify({ at: new Date().toISOString(), pid: process.pid, source }) + '\n',
    );
    return true;
  } catch {
    return false;
  }
}

export function releaseUpdateLock(): void {
  try {
    unlinkSync(UPDATE_LOCK);
  } catch {
    /* ignore */
  }
}
