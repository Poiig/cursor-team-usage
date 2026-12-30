/**
 * 每天第一次 IDE 上报后，检查本机 Hook 是否还挂着、脚本能不能跑。
 * 先看现状再跑脚本，不在检查前重装，免得把「被摘掉」盖成正常。
 * 校验模式不写席位上报。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as vscode from 'vscode';
import { inspectPresenceUserHooks, presenceHookDir } from '../presence-user-hooks.mjs';
import { ctuInfo, ctuWarn } from './ctuLog';
import { grokBuildVersion, type ReporterConfig } from './reporter';

const DATA_DIR = path.join(os.homedir(), '.cursor', 'ctu-presence');
const STATE_PATH = path.join(DATA_DIR, 'report.state.json');
const RESULT_PATH = path.join(DATA_DIR, 'hook-verify.json');
const RUN_TIMEOUT_MS = 35_000;

type VerifyResult = {
  ok: boolean;
  reason: string;
  detail?: string;
};

let verifying = false;

/** 本地日历日，用来判断是不是今天已经查过。 */
function localDayKey(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function readLastVerifyDay(): string {
  try {
    const state = JSON.parse(readFileSync(STATE_PATH, 'utf8')) as { lastHookVerifyDay?: string };
    return String(state.lastHookVerifyDay || '');
  } catch {
    return '';
  }
}

/** 记在同一份 state 里；上报成功刷新 lastOkAt 时要保留这个字段。 */
function markHookVerifyDay(): void {
  try {
    const prev = existsSync(STATE_PATH)
      ? (JSON.parse(readFileSync(STATE_PATH, 'utf8')) as Record<string, unknown>)
      : {};
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(
      STATE_PATH,
      JSON.stringify({ ...prev, lastHookVerifyDay: localDayKey() }) + '\n',
    );
  } catch {
    /* 没记下的话当天后续上报还会再查一次 */
  }
}

function readScriptResult(startedAt: number): VerifyResult | null {
  try {
    const row = JSON.parse(readFileSync(RESULT_PATH, 'utf8')) as {
      at?: string;
      ok?: boolean;
      reason?: string;
      detail?: string;
    };
    const at = Date.parse(String(row.at || ''));
    if (!Number.isFinite(at) || at < startedAt - 1000) return null;
    const reason = String(row.reason || '').trim();
    if (!reason) return null;
    return { ok: row.ok === true, reason, detail: row.detail };
  } catch {
    return null;
  }
}

/**
 * 用与 hooks.json 相同的 bash/cmd 入口启动，才能暴露 PATH、Node、sqlite 这些问题。
 */
function runHookWrapper(): Promise<{ stderr: string; timedOut: boolean }> {
  const dir = presenceHookDir();
  const win = process.platform === 'win32';
  const script = path.join(dir, win ? 'run-report.cmd' : 'run-report.sh');
  const command = win ? process.env.ComSpec || 'cmd.exe' : 'bash';
  const args = win ? ['/d', '/c', script] : [script];
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      env: { ...process.env, CTU_HOOK_VERIFY: '1', CTU_HOOK_EVENT: 'ide-verify' },
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });
    let stderr = '';
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk);
      if (stderr.length > 2000) stderr = stderr.slice(-2000);
    });
    const timer = setTimeout(() => {
      child.kill();
      resolve({ stderr, timedOut: true });
    }, RUN_TIMEOUT_MS);
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ stderr: err.message, timedOut: false });
    });
    child.on('close', () => {
      clearTimeout(timer);
      resolve({ stderr, timedOut: false });
    });
  });
}

async function postVerify(config: ReporterConfig, result: VerifyResult): Promise<void> {
  const own = vscode.extensions.getExtension('poiig.cursor-team-usage-reporter');
  const res = await fetch(`${config.apiBaseUrl}/api/agent/hook-verify`, {
    signal: AbortSignal.timeout(15_000),
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Access-Key': config.accessKey,
    },
    body: JSON.stringify({
      operatorUsername: config.operatorUsername,
      operatorProof: config.operatorProof,
      hostname: os.hostname(),
      pluginVersion: String(own?.packageJSON?.version || ''),
      grokVersion: grokBuildVersion() || undefined,
      ok: result.ok,
      reason: result.reason,
      detail: result.detail,
      source: 'ide',
    }),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || `Hook 校验上报失败 HTTP ${res.status}`);
  }
}

/** 文件还在时再跑脚本，用来区分「只是没挂上」和「脚本本身坏了」。 */
async function runScriptCheck(startedAt: number): Promise<VerifyResult> {
  const run = await runHookWrapper();
  const script = readScriptResult(startedAt);
  if (script) return script;
  const detail = run.timedOut
    ? '脚本超时未给出结论'
    : run.stderr.replace(/\s+/g, ' ').trim().slice(0, 240) || '脚本没有写出校验结果';
  return { ok: false, reason: run.timedOut ? 'timeout' : 'no_result', detail };
}

/**
 * 每天第一次 IDE 上报（含节流跳过）查一次。失败只记日志，不影响上报。
 */
export async function maybeVerifyHookDaily(
  _context: vscode.ExtensionContext,
  config: ReporterConfig,
): Promise<void> {
  if (verifying || readLastVerifyDay() === localDayKey()) return;
  if (!config.accessKey || !config.operatorUsername || !config.operatorProof) return;
  verifying = true;
  const startedAt = Date.now();
  try {
    const inspect = inspectPresenceUserHooks();
    let result: VerifyResult;
    if (inspect.hooksError) {
      result = { ok: false, reason: 'hooks_json', detail: inspect.hooksError };
    } else if (inspect.missingFiles.length) {
      result = {
        ok: false,
        reason: 'files_missing',
        detail: inspect.missingFiles.join(','),
      };
    } else if (!inspect.registered) {
      const script = await runScriptCheck(startedAt);
      result = {
        ok: false,
        reason: 'hooks_unregistered',
        detail: script.ok
          ? 'hooks.json 未挂全 sessionStart/workspaceOpen/stop/sessionEnd/subagentStop/postToolUseFailure，脚本本身能跑'
          : `hooks.json 未挂上；脚本：${script.detail || script.reason}`,
      };
    } else {
      ctuInfo('extension', '每日 Hook 自检：hooks.json 已挂上，开始跑脚本');
      result = await runScriptCheck(startedAt);
    }
    await postVerify(config, result);
    markHookVerifyDay();
    ctuInfo('extension', `Hook 自检 ${result.ok ? '通过' : '失败'} ${result.reason}`);
  } catch (e) {
    ctuWarn('extension', 'Hook 自检失败', e instanceof Error ? e.message : e);
  } finally {
    verifying = false;
  }
}
