import * as vscode from 'vscode';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Server } from 'node:http';
import {
  ensureHomeAuthBackup,
  loadHomeAuthBackup,
  summarizeBackup,
  writeHomeAuthBackup,
  type AuthBackupRecord,
} from './authBackup';
import { probeLocalSessionAuth, readLocalAuthSnapshot, resolveLocalCursorSession } from './authReader';
import { scheduleCursorRestart, writeLocalCursorAuth } from './authWriter';
import {
  fetchRemoteBuildMeta,
  autoUpdateAndReload,
  installAndOfferReload,
  installFromBoardWithAccessKey,
  installFromBoardVsixUrl,
  isNewerVersion,
  promptReinstallFromBoard,
  readLocalBuildInfo,
} from './extensionInstall';
import { readLocalBridgePort, startLocalBridge } from './localBridge';
import { registerEmbeddedCursorPlugin } from './cursorPlugin';
import { ctuInfo, ctuWarn, pruneCtuLogsOnActivate } from './ctuLog';
import { maybeVerifyHookDaily } from './hookVerify';
import {
  markPresenceReportOk,
  shouldSkipPresenceReport,
} from './presenceReportThrottle';
import {
  claimSwitchTicket,
  fetchHomeAccountFromBoard,
  OperatorProofError,
  readReporterConfig,
  reportRestoreResult,
  reportLoggedOut,
  reportSession,
  reportSwitchResult,
  sendHeartbeat,
} from './reporter';

/** 与服务端 PLUGIN_ONLINE_MS=5min 对齐：约 2.5 个周期内无 ping 判离线。 */
const HEARTBEAT_MS = 2 * 60_000;
/** IDE 备份定时上报；Hook 每次触发都报。IDE 间隔内若刚成功过则跳过。 */
const AUTO_REPORT_MS = 10 * 60_000;

let statusBar: vscode.StatusBarItem | undefined;
let timer: ReturnType<typeof setInterval> | undefined;
let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
let bridgeServer: Server | undefined;
let lastMessage = '尚未上报';
let operatorWarned = false;
/** 避免同一 URI / 票据被并发处理两次；上报在切换中跳过，避免旧会话盖回席位。 */
let switching = false;
/** 每次进入切换递增；在途上报拿到旧代际后不再发请求。 */
let switchGeneration = 0;
/** 切换成功后必须尽量回报席位；失败则短重试，仍失败也重启（本机已写入）。 */
const SWITCH_RESULT_ATTEMPTS = 3;
const SWITCH_RESULT_GAP_MS = 400;

function storageRoot(context: vscode.ExtensionContext): string {
  return context.globalStorageUri.fsPath;
}

function updateStatus(text: string) {
  lastMessage = text;
  if (statusBar) {
    statusBar.text = `$(cloud-upload) CTU`;
    statusBar.tooltip = text;
  }
}

/** 签名问题每个窗口只弹一次，之后仅在状态栏体现。 */
function warnOperatorProof(reason: string) {
  if (statusBar) statusBar.text = '$(warning) CTU';
  if (operatorWarned) return;
  operatorWarned = true;
  void promptReinstallFromBoard(reason);
}

/**
 * 命令安装会把新包装进另一个版本目录，当前窗口仍读旧目录里的签名。
 * 磁盘上已有另一份签名时，应重载窗口，而不是再装一次。
 */
function reporterInstallAwaitingReload(extensionPath: string): boolean {
  let currentProof = '';
  try {
    const current = JSON.parse(readFileSync(path.join(extensionPath, 'build-info.json'), 'utf8')) as {
      operatorProof?: string;
    };
    currentProof = String(current.operatorProof || '').trim();
  } catch {
    return false;
  }
  const root = path.dirname(extensionPath);
  if (!existsSync(root)) return false;
  for (const name of readdirSync(root)) {
    if (!name.startsWith('poiig.cursor-team-usage-reporter-')) continue;
    const dir = path.join(root, name);
    if (dir === extensionPath) continue;
    try {
      const info = JSON.parse(readFileSync(path.join(dir, 'build-info.json'), 'utf8')) as {
        operatorProof?: string;
      };
      const proof = String(info.operatorProof || '').trim();
      if (proof && proof !== currentProof) return true;
    } catch {
      /* 半截目录忽略 */
    }
  }
  return false;
}

/** 新签名已在磁盘上，重载后当前窗口才会带上它。 */
async function promptReloadForNewSignature(): Promise<void> {
  if (statusBar) statusBar.text = '$(warning) CTU';
  if (operatorWarned) return;
  operatorWarned = true;
  const choice = await vscode.window.showWarningMessage(
    'Grok Build Team Usage：新插件已安装，当前窗口仍在用旧签名。请重载窗口。',
    '重载窗口',
  );
  if (choice === '重载窗口') {
    await vscode.commands.executeCommand('workbench.action.reloadWindow');
  }
}

/**
 * @param silent 定时/启动静默
 * @param force 手动「立即上报」、切换/门禁：绕过 IDE 10 分钟备份节流（Hook 本身不受此限）
 */
async function doReport(
  context: vscode.ExtensionContext,
  silent: boolean,
  force = false,
) {
  if (switching) {
    ctuInfo('extension', '上报跳过：正在切换账号');
    updateStatus('正在切换账号，已跳过上报');
    return;
  }
  // Hook 正常时 IDE 常被 10 分钟节流跳过，仍要做当天第一次检查
  void maybeVerifyHookDaily(context, readReporterConfig());
  if (shouldSkipPresenceReport({ force })) {
    if (!silent) {
      ctuInfo('extension', '上报跳过：IDE 备份节流');
      updateStatus('近期已上报（IDE 备份节流），已跳过');
    }
    return;
  }
  const gen = switchGeneration;
  const clientStartedAt = new Date().toISOString();
  const config = readReporterConfig();
  ctuInfo('extension', `上报开始 force=${force} silent=${silent}`);
  try {
    const snap = await readLocalAuthSnapshot();
    if (!snap?.auth.accessToken) {
      // 库里没有 accessToken 才算退出；解不开或过期仍可能在用原账号，让出会把席位和票据一起收走
      ctuInfo('extension', '上报跳过：本机未登录');
      updateStatus('本机未登录，已跳过上报');
      try {
        await reportLoggedOut(config);
      } catch (e) {
        ctuWarn('extension', `未登录让出席位失败 ${e instanceof Error ? e.message : e}`);
      }
      return;
    }
    const session = await resolveLocalCursorSession();
    if (!session) {
      const why = snap.auth.accessToken.startsWith('cursor-safe-storage:')
        ? 'Token 解不开'
        : typeof snap.exp === 'number' && snap.exp * 1000 < Date.now()
          ? 'Token 已过期'
          : '会话读不全';
      ctuInfo('extension', `上报跳过：${why}，席位保留`);
      updateStatus(`${why}，已跳过上报`);
      return;
    }
    ctuInfo('extension', `上报读到本机会话 ${session.email || session.userId}`);
    const authOk = await probeLocalSessionAuth(session);
    if (authOk === false) {
      ctuWarn('extension', '上报跳过：本机会话已失效');
      updateStatus('本机会话已失效，已跳过上报');
      return;
    }
    // 读完会话后若已开始切换，勿用旧会话上报席位
    if (switching || gen !== switchGeneration) {
      ctuInfo('extension', '上报中止：切换已开始');
      return;
    }
    ctuInfo('extension', '上报请求看板 /api/agent/report');
    const result = await reportSession(config, session, { clientStartedAt });
    // 服务端业务拒收（探活/吊销等）：已送达看板，由服务端落日志，插件不打扰
    if (result.rejected) {
      ctuWarn(
        'extension',
        `上报被服务端拒绝 ${result.rejectCode || ''} ${result.rejectReason || ''}`,
      );
      updateStatus(`已上报（服务端未写入：${result.rejectReason || result.rejectCode || '业务拒绝'}）`);
      return;
    }
    markPresenceReportOk('extension');
    const exp = session.exp
      ? new Date(session.exp * 1000).toLocaleString('zh-CN')
      : '未知';
    const msg = `${result.created ? '已注册' : '已更新'} ${session.email || session.userId} · Token 至 ${exp}`;
    if (result.operatorError) {
      ctuWarn('extension', `上报未关联看板用户 ${result.operatorError}`);
      updateStatus(`${msg}，但未关联到看板用户（${result.operatorError}）`);
      warnOperatorProof(`上报未关联到你的看板用户（${result.operatorError}）`);
      return;
    }
    ctuInfo('extension', `上报完成 ${msg}`);
    updateStatus(`${msg} · ${new Date().toLocaleString('zh-CN')}`);
    if (!silent) {
      void vscode.window.showInformationMessage(`Grok Build Team Usage：${msg}`);
    }
  } catch (e) {
    // 仅「连不上看板 / 通信异常」提示；Token 决策错误不会进到这里
    const msg = e instanceof Error ? e.message : String(e);
    ctuWarn('extension', `上报通信失败 ${msg}`);
    updateStatus(`通信失败：${msg}`);
    if (!silent) {
      void vscode.window.showErrorMessage(`Grok Build Team Usage 无法连接看板：${msg}`);
    }
  }
}

/**
 * 切换成败必须落到看板席位；短重试，避免短暂超时吞掉成功回报。
 */
async function reportSwitchResultBestEffort(
  config: ReturnType<typeof readReporterConfig>,
  input: { logId: string; ok: boolean; error?: string },
): Promise<boolean> {
  for (let i = 0; i < SWITCH_RESULT_ATTEMPTS; i++) {
    try {
      await reportSwitchResult(config, input);
      return true;
    } catch (e) {
      ctuWarn('extension', 'switch/result', i + 1, e);
      if (i < SWITCH_RESULT_ATTEMPTS - 1) {
        await new Promise((r) => setTimeout(r, SWITCH_RESULT_GAP_MS));
      }
    }
  }
  return false;
}

/**
 * 处理看板一键切换：备份当前 → 领票据 → 写本机 auth → 回报 → 重启 Cursor。
 */
async function handleAccountSwitch(context: vscode.ExtensionContext, ticketId: string) {
  if (switching) {
    void vscode.window.showWarningMessage('Grok Build Team Usage：已有切换正在进行');
    return;
  }
  switching = true;
  switchGeneration += 1;
  const config = readReporterConfig();
  let logId: string | undefined;
  ctuInfo('extension', `切换开始 ticket=${ticketId}`);
  try {
    updateStatus('正在切换账号…');
    ctuInfo('extension', '切换：领取票据');
    const claimed = await claimSwitchTicket(config, ticketId);
    logId = claimed.logId;
    const label = claimed.displayName || claimed.auth.cachedEmail || claimed.memberId;
    ctuInfo('extension', `切换：已领取 ${label} logId=${logId}`);
    updateStatus(`正在切换到 ${label}…`);

    // 无本地备份时先按 hostname 查号池原注册账号，再退回抓当前登录态
    ctuInfo('extension', '切换：备份本机账号');
    const home = await resolveOrCaptureHomeAccount(
      context,
      `本机账号（首次切换 → ${label}）`,
    );
    if (home) {
      ctuInfo('extension', `切换：本机账号 ${home.email || home.userId || '已备份'}`);
      updateStatus(`本机账号 ${home.email || home.userId || '已备份'}，正在写入…`);
    }

    ctuInfo('extension', '切换：写入本机登录态');
    await writeLocalCursorAuth(claimed.auth);
    // 本机已写入即算成功；席位回报尽量完成后再重启，失败也不挡重启
    ctuInfo('extension', '切换：回报看板结果');
    const reported = await reportSwitchResultBestEffort(config, { logId, ok: true });
    if (!reported) {
      ctuWarn('extension', 'switch/result 未送达，重启后首次上报会纠正席位');
    }
    ctuInfo('extension', `切换：准备重启 → ${label}`);
    updateStatus(`已写入 ${label}，正在重启 Grok Build…`);
    void vscode.window.showInformationMessage(
      `Grok Build Team Usage：已切换到 ${label}${home ? '（本机账号已保留）' : ''}，即将重启 Grok Build`,
    );
    await scheduleCursorRestart();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    ctuWarn('extension', `切换失败 ${msg}`);
    if (logId) {
      await reportSwitchResultBestEffort(config, { logId, ok: false, error: msg });
    }
    updateStatus(`切换失败：${msg}`);
    void vscode.window.showErrorMessage(`Grok Build Team Usage 切换失败：${msg}`);
  } finally {
    switching = false;
  }
}

/**
 * 本地无 home 时向看板按 hostname 找回号池原账号并落盘。
 */
async function resolveOrCaptureHomeAccount(
  context: vscode.ExtensionContext,
  note?: string | null,
): Promise<AuthBackupRecord | null> {
  const existing = await loadHomeAuthBackup(storageRoot(context));
  if (existing) return existing;
  let boardHome: AuthBackupRecord | null = null;
  try {
    boardHome = await fetchHomeAccountFromBoard(readReporterConfig());
  } catch (e) {
    ctuWarn('extension', 'home-account from board:', e);
  }
  return ensureHomeAuthBackup(storageRoot(context), note, boardHome);
}

/**
 * 恢复成败尽量报到看板切换日志；失败不挡本地写回/重启。
 */
async function reportRestoreResultBestEffort(
  config: ReturnType<typeof readReporterConfig>,
  input: {
    ok: boolean;
    error?: string;
    email?: string | null;
    userId?: string | null;
  },
): Promise<boolean> {
  for (let i = 0; i < SWITCH_RESULT_ATTEMPTS; i++) {
    try {
      await reportRestoreResult(config, input);
      return true;
    } catch (e) {
      ctuWarn('extension', 'switch/restore', i + 1, e);
      if (i < SWITCH_RESULT_ATTEMPTS - 1) {
        await new Promise((r) => setTimeout(r, SWITCH_RESULT_GAP_MS));
      }
    }
  }
  return false;
}

/**
 * 写回本机账号；无本地备份时先按号池 hostname 找回。
 */
async function handleRestoreHomeAccount(context: vscode.ExtensionContext) {
  if (switching) {
    void vscode.window.showWarningMessage('Grok Build Team Usage：已有切换正在进行');
    return;
  }
  const config = readReporterConfig();
  let home = await loadHomeAuthBackup(storageRoot(context));
  if (!home) {
    try {
      const fromBoard = await fetchHomeAccountFromBoard(config);
      if (fromBoard) home = await writeHomeAuthBackup(storageRoot(context), fromBoard);
    } catch (e) {
      ctuWarn('extension', 'home-account from board:', e);
    }
  }
  if (!home) {
    void vscode.window.showWarningMessage(
      'Grok Build Team Usage：找不到本机账号。请确认号池里有本机首次上报的账号，或先在原账号下切换一次以生成备份。',
    );
    return;
  }

  switching = true;
  switchGeneration += 1;
  try {
    const label = home.email || home.userId || '本机账号';
    ctuInfo('extension', `恢复本机账号开始 ${label}`);
    updateStatus(`正在恢复本机账号 ${label}…`);
    ctuInfo('extension', '恢复：写入本机登录态');
    await writeLocalCursorAuth(home.auth);
    ctuInfo('extension', '恢复：回报看板结果');
    const reported = await reportRestoreResultBestEffort(config, {
      ok: true,
      email: home.email,
      userId: home.userId,
    });
    if (!reported) {
      ctuWarn('extension', 'switch/restore 未送达，重启后首次上报会纠正席位');
    }
    ctuInfo('extension', `恢复：准备重启 ${label}`);
    updateStatus(`已恢复本机账号 ${label}，正在重启 Grok Build…`);
    void vscode.window.showInformationMessage(
      `Grok Build Team Usage：已恢复本机账号 ${label}，即将重启 Grok Build`,
    );
    await scheduleCursorRestart();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    ctuWarn('extension', `恢复失败 ${msg}`);
    await reportRestoreResultBestEffort(config, {
      ok: false,
      error: msg,
      email: home.email,
      userId: home.userId,
    });
    updateStatus(`恢复失败：${msg}`);
    void vscode.window.showErrorMessage(`Grok Build Team Usage 恢复失败：${msg}`);
  } finally {
    switching = false;
  }
}

function setupAutoReport(context: vscode.ExtensionContext) {
  timer = setInterval(() => {
    void doReport(context, true);
  }, AUTO_REPORT_MS);
}

/**
 * IDE 打开即周期心跳，看板用此判在线；失败静默，避免打扰。
 */
function setupHeartbeat(context: vscode.ExtensionContext) {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = undefined;
  }
  const tick = () => {
    void sendHeartbeat(readReporterConfig())
      .then((info) => {
        // 看板明确说有新版本才装；旧服务端没有该字段时不打扰
        if (info.update) void autoUpdateAndReload(context.extensionPath);
      })
      .catch((e) => {
        const msg = e instanceof Error ? e.message : String(e);
        ctuWarn('extension', `心跳失败 ${msg}`);
        // 网络抖动静默；签名无效会导致看板一直离线，必须让用户知道
        if (e instanceof OperatorProofError) {
          updateStatus(`心跳被拒：${e.message}`);
          if (reporterInstallAwaitingReload(context.extensionPath)) {
            void promptReloadForNewSignature();
          } else {
            warnOperatorProof(e.message);
          }
        }
      });
  };
  tick();
  heartbeatTimer = setInterval(tick, HEARTBEAT_MS);
}

/** 探测 127.0.0.1:port 是否已是本扩展桥（多窗口时只有一个能 listen）。 */
async function isOwnBridgeListening(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(800),
    });
    if (!res.ok) return false;
    const data = (await res.json().catch(() => ({}))) as { service?: string };
    return data.service === 'cursor-team-usage-reporter';
  } catch {
    return false;
  }
}

async function closeBridgeServer(): Promise<void> {
  const server = bridgeServer;
  if (!server) return;
  bridgeServer = undefined;
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    // close 偶发不回调时不堵死重绑
    setTimeout(resolve, 500);
  });
}

/**
 * 看板登录门禁经 cursor:// 拉起：需要时先更新，再强制上报。
 * 更新后会重载窗口，启动时还会再报一次。
 */
async function handleEnsureUpdateAndReport(context: vscode.ExtensionContext) {
  try {
    const config = readReporterConfig();
    const local = await readLocalBuildInfo(context.extensionPath);
    const remote = await fetchRemoteBuildMeta(config.apiBaseUrl);
    ctuInfo('extension', `门禁检查版本 本地=${local.version} 远端=${remote.version || '?'}`);
    if (
      remote.version &&
      remote.available !== false &&
      isNewerVersion(remote.version, local.version)
    ) {
      ctuInfo('extension', `门禁开始更新到 ${remote.version}`);
      updateStatus(`正在更新到 ${remote.version}…`);
      await installFromBoardWithAccessKey({
        source: 'gate',
        fromVersion: local.version,
      });
      setTimeout(() => {
        void vscode.commands.executeCommand('workbench.action.reloadWindow');
      }, 800);
      return;
    }
    ctuInfo('extension', '门禁无需更新，强制上报');
    await doReport(context, true, true);
    void vscode.window.showInformationMessage('Grok Build Team Usage：已强制上报本机账号');
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    ctuWarn('extension', `门禁更新/上报失败 ${msg}`);
    updateStatus(`门禁更新/上报失败：${msg}`);
    if (e instanceof OperatorProofError) {
      await promptReinstallFromBoard(msg);
      return;
    }
    void vscode.window.showErrorMessage(`Grok Build Team Usage 更新或上报失败：${msg}`);
  }
}

async function setupLocalBridge(context: vscode.ExtensionContext) {
  await closeBridgeServer();
  const port = readLocalBridgePort();
  if (port <= 0) {
    updateStatus(lastMessage.includes('桥') ? lastMessage : `${lastMessage} · 本地桥已关闭`);
    return;
  }

  const bind = async () => {
    const boardOrigin = new URL(readReporterConfig().apiBaseUrl).origin;
    return startLocalBridge(
      port,
      boardOrigin,
      (ticketId) => handleAccountSwitch(context, ticketId),
      () => handleRestoreHomeAccount(context),
      async () => {
        const home = await loadHomeAuthBackup(storageRoot(context));
        return summarizeBackup(home);
      },
      async (vsixUrl) => {
        // 有安装令牌时按看板新签发的包覆盖本地；旧签名失效时不能再走插件自己的下载。
        if (vsixUrl) {
          await installFromBoardVsixUrl(vsixUrl);
        } else {
          const local = await readLocalBuildInfo(context.extensionPath);
          await installFromBoardWithAccessKey({
            source: 'manual',
            fromVersion: local.version,
          });
        }
        // 让 HTTP 响应先返回给页面，再自动重载；否则运行中的旧扩展仍会报告旧版本。
        setTimeout(() => {
          void vscode.commands.executeCommand('workbench.action.reloadWindow');
        }, 800);
        return { ok: true, message: 'installed', reloadScheduled: true };
      },
      async () => {
        const session = await resolveLocalCursorSession();
        if (!session) return { available: false };
        return {
          available: true,
          userId: session.userId,
          email: session.email || null,
          expiresAt: session.exp ? new Date(session.exp * 1000).toISOString() : null,
        };
      },
      async () => {
        const build = await readLocalBuildInfo(context.extensionPath);
        const config = readReporterConfig();
        return {
          version: build.version,
          build: build.build,
          operatorUsername: config.operatorUsername,
        };
      },
      async () => {
        await doReport(context, true, true);
        return { ok: true, message: 'reported' };
      },
    );
  };

  try {
    let started: Awaited<ReturnType<typeof startLocalBridge>>;
    try {
      started = await bind();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!/EADDRINUSE/i.test(msg)) throw e;
      // 重载时旧监听可能尚未释放：稍等再试一次
      await new Promise((r) => setTimeout(r, 400));
      try {
        started = await bind();
      } catch (e2) {
        const msg2 = e2 instanceof Error ? e2.message : String(e2);
        if (/EADDRINUSE/i.test(msg2) && (await isOwnBridgeListening(port))) {
          // 另一 Cursor 窗口已在听：请求会打到那个窗口，本窗口不必再告警
          updateStatus(`就绪 · 本地桥 :${port}（其他窗口已监听）`);
          return;
        }
        throw e2;
      }
    }
    const { server, port: bound } = started;
    bridgeServer = server;
    context.subscriptions.push({
      dispose: () => {
        server.close();
        if (bridgeServer === server) bridgeServer = undefined;
      },
    });
    ctuInfo('extension', `本地桥已监听 :${bound}`);
    updateStatus(`就绪 · 本地桥 :${bound}（Agent 模式可用）`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    ctuWarn('extension', `本地桥启动失败 ${msg}`);
    updateStatus(`本地桥启动失败：${msg}`);
    void vscode.window.showWarningMessage(
      `Grok Build Team Usage：本机切换桥 :${port} 启动失败（${msg}）。Agent 模式下可能无法自动切换，可改 localBridgePort 或用命令「粘贴切换票据」。`,
    );
  }
}

export function activate(context: vscode.ExtensionContext) {
  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 80);
  statusBar.command = 'cursorTeamUsage.showStatus';
  statusBar.show();
  updateStatus('就绪 · 点击查看状态');

  // 确保 globalStorage 目录存在，备份可写入
  void vscode.workspace.fs.createDirectory(context.globalStorageUri);

  context.subscriptions.push(
    statusBar,
    vscode.commands.registerCommand('cursorTeamUsage.reportNow', () =>
      doReport(context, false, true),
    ),
    vscode.commands.registerCommand('cursorTeamUsage.showStatus', () => {
      void vscode.window.showInformationMessage(`Grok Build Team Usage：${lastMessage}`);
    }),
    vscode.commands.registerCommand('cursorTeamUsage.claimSwitchTicket', async () => {
      const ticketId = await vscode.window.showInputBox({
        title: '粘贴看板切换票据',
        prompt: '看板点「切换」后若未自动唤起，把提示里的 ticket 粘贴到这里',
        placeHolder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
        ignoreFocusOut: true,
      });
      if (!ticketId?.trim()) return;
      await handleAccountSwitch(context, ticketId.trim());
    }),
    vscode.commands.registerCommand('cursorTeamUsage.restoreLastAccount', () =>
      handleRestoreHomeAccount(context),
    ),
    vscode.commands.registerCommand('cursorTeamUsage.checkUpdate', async () => {
      try {
        const config = readReporterConfig();
        const local = await readLocalBuildInfo(context.extensionPath);
        const remote = await fetchRemoteBuildMeta(config.apiBaseUrl);
        if (!remote.version || remote.available === false) {
          void vscode.window.showWarningMessage('看板未附带可安装的插件资产');
          return;
        }
        const same = remote.version === local.version;
        const choice = await vscode.window.showInformationMessage(
          same
            ? `已是最新版本 ${local.version}。仍要重装以刷新密钥/地址？`
            : `发现新版本 ${remote.version}，当前 ${local.version}`,
          same ? '重装' : '立即更新',
          '取消',
        );
        if (choice !== '重装' && choice !== '立即更新') return;
        await installAndOfferReload(context.extensionPath);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        void vscode.window.showErrorMessage(`Grok Build Team Usage 检查更新失败：${msg}`);
      }
    }),
    vscode.window.registerUriHandler({
      handleUri(uri: vscode.Uri) {
        // 浏览器用 cursor:// 拉起 IDE。恢复认 path=/restore 或 ?action=restore（与切换同形，避免无 query 被协议层丢掉）。
        const route = uri.path.replace(/^\/+|\/+$/g, '');
        const params = new URLSearchParams(uri.query);
        if (route === 'restore' || params.get('action') === 'restore') {
          void handleRestoreHomeAccount(context);
          return;
        }
        if (route === 'ensure' || params.get('action') === 'ensure') {
          void handleEnsureUpdateAndReport(context);
          return;
        }
        const ticket = params.get('ticket') || '';
        if (!ticket) {
          void vscode.window.showErrorMessage('Grok Build Team Usage：切换链接缺少 ticket');
          return;
        }
        void handleAccountSwitch(context, ticket);
      },
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('cursorTeamUsage.localBridgePort')) {
        void setupLocalBridge(context);
      }
    }),
  );

  pruneCtuLogsOnActivate();
  ctuInfo('extension', '插件启动');
  setupAutoReport(context);
  setupHeartbeat(context);
  void setupLocalBridge(context);
  void registerEmbeddedCursorPlugin(context).then((r) => {
    if (r.ok) {
      ctuInfo('extension', 'presence hook 安装成功');
      return;
    }
    ctuWarn('extension', 'presence hook 未就绪:', r.reason || 'unknown');
  });
  // 启动后稍后备份上报一次；若 Hook 刚报过则 10 分钟节流会跳过。
  setTimeout(() => void doReport(context, true), 8000);
  setTimeout(() => void autoUpdateAndReload(context.extensionPath), 12_000);
}

export function deactivate() {
  if (timer) clearInterval(timer);
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  if (bridgeServer) {
    bridgeServer.close();
    bridgeServer = undefined;
  }
}
