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
      unlinkSync(UPDATE_LOCK);
    }
    // wx：避免 Hook 与 IDE 同时看到无锁后一起写入
    writeFileSync(
      UPDATE_LOCK,
      JSON.stringify({ at: new Date().toISOString(), pid: process.pid, source }) + '\n',
      { flag: 'wx' },
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * 门禁/手动更新不能像心跳那样直接跳过，否则会跟自动升级抢 rename。
 * @returns 超时仍未拿到锁则为 false
 */
export async function waitAcquireUpdateLock(
  source: string,
  timeoutMs = 180_000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (tryAcquireUpdateLock(source)) return true;
    await new Promise((r) => setTimeout(r, 400));
  }
  return tryAcquireUpdateLock(source);
}

export function releaseUpdateLock(): void {
  try {
    unlinkSync(UPDATE_LOCK);
  } catch {
    /* ignore */
  }
}
