#!/usr/bin/env node
/**
 * Cursor Hook：读本机登录态 → POST 看板 /api/agent/report。
 * 打开即报（sessionStart / workspaceOpen）；仅短防抖合并同一次打开的双事件。
 * 与扩展共用 ~/.cursor/ctu-presence/report.state.json，供 IDE 备份上报让路。
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  HOOK_PRESENCE_BURST_MS,
  shouldSkipByLastOk,
} from '../../presence-skip.mjs';

const HOOK_DIR = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(os.homedir(), '.cursor', 'ctu-presence');
const LOG = path.join(DATA_DIR, 'report.log');
const STATE = path.join(DATA_DIR, 'report.state.json');
/** 仅防同一次打开双事件；CTU_HOOK_BURST_MS 可覆盖。 */
const BURST_MS = Number(process.env.CTU_HOOK_BURST_MS) || HOOK_PRESENCE_BURST_MS;
const SAFE_PREFIX = 'cursor-safe-storage:v1:';
const MAC_SALT = 'saltysalt';
const MAC_ITERATIONS = 1003;
const MAC_KEY_LEN = 16;
const MAC_IV = Buffer.alloc(16, 0x20);
const MIN_NODE_MAJOR = 16;

function ensureDataDir() {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
  } catch {
    /* ignore */
  }
}

function log(line) {
  ensureDataDir();
  const row = `[${new Date().toISOString()}] ${line}\n`;
  try {
    appendFileSync(LOG, row);
  } catch {
    /* ignore */
  }
  try {
    process.stderr.write(row);
  } catch {
    /* ignore */
  }
}

function nodeMajor() {
  const m = String(process.versions.node || '').split('.')[0];
  return Number(m) || 0;
}

function readStdin() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) {
      resolve(null);
      return;
    }
    const chunks = [];
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve(null);
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve(null);
      }
    };
    process.stdin.on('data', (c) => chunks.push(c));
    process.stdin.on('end', done);
    process.stdin.on('error', () => done());
    setTimeout(done, 2000);
  });
}

function findBuildInfo() {
  const candidates = [];
  const pluginRoot = process.env.CURSOR_PLUGIN_ROOT || '';
  if (pluginRoot) {
    candidates.push(path.join(pluginRoot, '..', 'build-info.json'));
    candidates.push(path.join(pluginRoot, 'build-info.json'));
  }
  // .../extension/cursor-plugin/hooks → 扩展根目录 build-info.json
  candidates.push(path.join(HOOK_DIR, '..', '..', 'build-info.json'));
  candidates.push(path.join(HOOK_DIR, '..', 'build-info.json'));

  for (const p of candidates) {
    if (!existsSync(p)) continue;
    try {
      const j = JSON.parse(readFileSync(p, 'utf8'));
      if (j.apiBaseUrl && j.accessKey && j.operatorUsername && j.operatorProof) {
        return { ...j, path: p };
      }
    } catch {
      /* next */
    }
  }

  const roots = [
    path.join(os.homedir(), '.cursor', 'extensions'),
    path.join(os.homedir(), '.vscode', 'extensions'),
  ];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    const dirs = readdirSync(root)
      .filter((d) => d.startsWith('poiig.cursor-team-usage-reporter-'))
      .sort()
      .reverse();
    for (const d of dirs) {
      const p = path.join(root, d, 'build-info.json');
      if (!existsSync(p)) continue;
      try {
        const j = JSON.parse(readFileSync(p, 'utf8'));
        if (j.apiBaseUrl && j.accessKey && j.operatorUsername && j.operatorProof) {
          return { ...j, path: p };
        }
      } catch {
        /* next */
      }
    }
  }
  return null;
}

function vscdbPath() {
  if (process.platform === 'darwin') {
    return path.join(
      os.homedir(),
      'Library',
      'Application Support',
      'Cursor',
      'User',
      'globalStorage',
      'state.vscdb',
    );
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'Cursor', 'User', 'globalStorage', 'state.vscdb');
  }
  return path.join(os.homedir(), '.config', 'Cursor', 'User', 'globalStorage', 'state.vscdb');
}

function resolveSqlite3() {
  const candidates = ['/usr/bin/sqlite3', '/opt/homebrew/bin/sqlite3', 'sqlite3'];
  for (const bin of candidates) {
    if (bin !== 'sqlite3' && !existsSync(bin)) continue;
    const r = spawnSync(bin, ['-version'], { encoding: 'utf8', timeout: 5000 });
    if (r.status === 0) return bin;
  }
  return null;
}

function readAuthValue(dbPath, key) {
  const bin = resolveSqlite3();
  if (!bin) throw new Error('未找到 sqlite3 命令');
  const esc = String(key).replace(/'/g, "''");
  const sql = `SELECT value FROM ItemTable WHERE key = '${esc}'`;
  let r = spawnSync(bin, [dbPath, '-readonly', '-batch', sql], {
    encoding: 'utf8',
    timeout: 10000,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (r.status !== 0) {
    r = spawnSync(bin, [dbPath, '-batch', sql], {
      encoding: 'utf8',
      timeout: 10000,
      maxBuffer: 4 * 1024 * 1024,
    });
  }
  if (r.status !== 0) {
    throw new Error(`sqlite3 失败：${r.stderr || r.stdout || 'unknown'}`);
  }
  const line = String(r.stdout || '').replace(/\r?\n$/, '');
  return line || null;
}

function unwrapMacToken(raw) {
  if (!raw) return null;
  if (!raw.startsWith(SAFE_PREFIX)) return raw;
  if (process.platform !== 'darwin') {
    // shortcut: Windows/Linux 密文解密未进 hook，靠 IDE 扩展上报
    throw new Error('当前 hook 仅实现 macOS Keychain 解密');
  }
  const r = spawnSync(
    'security',
    ['find-generic-password', '-w', '-s', 'Cursor Safe Storage', '-a', 'Cursor Key'],
    { encoding: 'utf8', timeout: 10000 },
  );
  if (r.status !== 0) throw new Error(`Keychain：${r.stderr || r.stdout || '失败'}`);
  const password = String(r.stdout || '').replace(/\r?\n$/, '');
  const payload = Buffer.from(raw.slice(SAFE_PREFIX.length), 'base64');
  if (payload.slice(0, 3).toString('latin1') !== 'v10') {
    throw new Error('非 v10 密文');
  }
  const key = crypto.pbkdf2Sync(password, MAC_SALT, MAC_ITERATIONS, MAC_KEY_LEN, 'sha1');
  const decipher = crypto.createDecipheriv('aes-128-cbc', key, MAC_IV);
  const body = payload.slice(3);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
}

function decodeJwt(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

function userIdFromSub(sub) {
  const i = String(sub).indexOf('|');
  return i >= 0 ? String(sub).slice(i + 1) : String(sub);
}

function readState() {
  try {
    return JSON.parse(readFileSync(STATE, 'utf8'));
  } catch {
    return {};
  }
}

function writeState(patch) {
  ensureDataDir();
  const next = { ...readState(), ...patch };
  writeFileSync(STATE, JSON.stringify(next) + '\n');
}

/** 打开必报；仅 15s 内重复触发（sessionStart+workspaceOpen）才跳过。 */
function shouldSkipBurst() {
  if (process.env.CTU_HOOK_FORCE === '1' || process.stdin.isTTY) return false;
  const lastOkAt = readState().lastOkAt;
  if (!shouldSkipByLastOk(lastOkAt, BURST_MS)) return false;
  const lastAt = Date.parse(String(lastOkAt || ''));
  const left = lastAt + BURST_MS - Date.now();
  log(`skip: 打开防抖 ${Math.ceil(left / 1000)}s（合并同一次打开双事件）`);
  return true;
}

function postJson(url, headers, body, timeoutMs) {
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  const u = new URL(url);
  const lib = u.protocol === 'https:' ? https : http;
  const opts = {
    protocol: u.protocol,
    hostname: u.hostname,
    port: u.port || (u.protocol === 'https:' ? 443 : 80),
    path: `${u.pathname}${u.search}`,
    method: 'POST',
    headers: {
      ...headers,
      'Content-Length': String(payload.length),
    },
    timeout: timeoutMs,
  };
  return new Promise((resolve, reject) => {
    const req = lib.request(opts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let data = {};
        try {
          data = raw ? JSON.parse(raw) : {};
        } catch {
          data = { error: raw.slice(0, 200) };
        }
        const status = res.statusCode || 0;
        resolve({ ok: status >= 200 && status < 300, status, data });
      });
    });
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`请求超时 ${timeoutMs}ms`));
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

async function main() {
  if (nodeMajor() < MIN_NODE_MAJOR) {
    log(`skip: Node ${process.versions.node} < ${MIN_NODE_MAJOR}（${process.execPath}）`);
    return;
  }

  const hook = await readStdin();
  const event = hook?.hook_event_name || process.env.CTU_HOOK_EVENT || 'manual';
  log(`start event=${event} email=${hook?.user_email || ''} node=${process.versions.node}`);
  if (shouldSkipBurst()) return;

  const build = findBuildInfo();
  if (!build) {
    log('skip: 未找到插件 build-info.json');
    return;
  }
  const dbPath = vscdbPath();
  if (!existsSync(dbPath)) {
    log(`skip: 无 state.vscdb ${dbPath}`);
    return;
  }

  const rawToken = readAuthValue(dbPath, 'cursorAuth/accessToken');
  const email = readAuthValue(dbPath, 'cursorAuth/cachedEmail') || hook?.user_email || '';
  const membershipId = readAuthValue(dbPath, 'cursorAuth/stripeMembershipAuthId') || '';
  const token = unwrapMacToken(rawToken);
  if (!token || token.startsWith(SAFE_PREFIX)) {
    log('skip: Token 解不开');
    return;
  }
  const payload = decodeJwt(token);
  const sub = payload?.sub ? String(payload.sub) : membershipId;
  if (!sub) {
    log('skip: 无 userId');
    return;
  }
  if (typeof payload?.exp === 'number' && payload.exp * 1000 < Date.now()) {
    log('skip: Token 已过期');
    return;
  }
  const userId = userIdFromSub(sub);
  const sessionToken = `${userId}%3A%3A${token}`;
  const apiBaseUrl = String(build.apiBaseUrl).replace(/\/+$/, '');

  const { ok, status, data } = await postJson(
    `${apiBaseUrl}/api/agent/report`,
    {
      'Content-Type': 'application/json',
      'X-Access-Key': String(build.accessKey),
    },
    {
      sessionToken,
      displayName: os.hostname(),
      email: email || undefined,
      hostname: os.hostname(),
      operatorUsername: build.operatorUsername,
      operatorProof: build.operatorProof,
      pluginVersion: `hook-${build.version || '0'}`,
      pluginBuild: 'cursor-hook',
      refresh: false,
      clientStartedAt: new Date().toISOString(),
    },
    30000,
  );
  if (!ok) {
    log(`fail HTTP ${status} ${data.error || data.code || ''}`);
    return;
  }
  writeState({
    lastOkAt: new Date().toISOString(),
    lastSource: 'hook',
    lastMemberId: data.member?.id || null,
    lastEmail: email || null,
    lastEvent: event,
  });
  log(
    `ok created=${Boolean(data.created)} member=${data.member?.id || ''} email=${email} via=${apiBaseUrl}`,
  );
}

main()
  .catch((e) => log(`error ${e?.message || e}`))
  .finally(() => {
    process.exit(0);
  });
