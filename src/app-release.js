/**
 * 看板运行版本：对应 GitHub Actions 构建所用的 git commit；时间是容器构建时间。
 * 镜像构建时写入 GIT_SHA / RELEASED_AT。本机 npm start 没有构建时间时用进程启动时刻。
 */

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
/** 本机没有镜像构建时间，固定为这次进程启动时刻，避免每次请求都变。 */
const STARTED_AT = new Date().toISOString();

/** 只接受 git 对象名，避免把分支名或脏字符串当成版本。 */
function asSha(value) {
  const text = String(value || '')
    .trim()
    .toLowerCase();
  return /^[0-9a-f]{7,40}$/.test(text) ? text : '';
}

/** 构建时间认可解析的 ISO 时间，页面再用 formatDateTime 展示到秒。 */
function asReleaseAt(value) {
  const text = String(value || '').trim();
  if (!text || Number.isNaN(new Date(text).getTime())) return '';
  return text;
}

/**
 * @param {string[]} args
 * @returns {string}
 */
function git(args) {
  try {
    return execFileSync('git', args, {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

/**
 * 当前进程对应的看板版本。读不到时返回空串，页面不展示假版本。
 * @returns {{ version: string, releasedAt: string }}
 */
export function getAppRelease() {
  const bakedSha = asSha(process.env.GIT_SHA);
  const bakedAt = asReleaseAt(process.env.RELEASED_AT);
  if (bakedSha) {
    return { version: bakedSha, releasedAt: bakedAt };
  }
  return {
    version: asSha(git(['rev-parse', 'HEAD'])),
    releasedAt: STARTED_AT,
  };
}
