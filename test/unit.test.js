/**
 * 无依赖自检：Token 规范化与额度解析，避免核心逻辑回归时静默坏掉。
 * 运行：node --test test/unit.test.js
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCookieValue,
  normalizeManualToken,
  sessionFromCookie,
  maskToken,
  sessionDisplayKey,
  tokenExpiresAtIso,
} from '../src/auth.js';
import {
  getStoreDriver,
  loadAppConfig,
  getAccessKey,
  getExpiringWithinDays,
  getExpiringWithinDaysWeekly,
  getExpiringWithinDaysForSnapshot,
  isWeeklyUsageSnapshot,
} from '../src/config.js';
import {
  parseQuotaResponse,
  computeResetIso,
  subscriptionCycleStartIso,
  summarizeEvents,
  parseUsageSummary,
  mergePlanMeters,
  buildOpenUsagePanelLines,
  aggregateSpendPeriods,
  topModelsByTokens,
  usageKindLabel,
  usageCostLabel,
  eventTotalTokens,
  fetchMe,
  fetchUserRules,
  isTransientCursorError,
  isWeeklyIncludedUsage,
  parsePeriodUsage,
  billingItemToEvent,
  mergeUsageEventsById,
  topModelsForLocalDay,
  topModelsFromDailyUsageInRange,
  currentCycleSpendLabel,
  resolveOnDemandFromSpendLimit,
  preferOnDemand,
  combineCredits,
  stripePrepaidCents,
  complatCreditsFromBalance,
  parseAdditionalUsage,
  resolvePlanDisplayName,
  shouldUseRequestBasedFallback,
  isUsageBasedCharge,
  eventBilledCents,
  spendCellFromEvents,
  fetchV2BillingItems,
  fetchMemberSnapshot,
  fetchUsageEventsMerged,
  isCursorRateLimited,
  mergeCursorClientHeaders,
  settleInBatches,
  USAGE_EVENTS_PAGE_GAP_MS,
  SNAPSHOT_API_BATCH_GAP_MS,
} from '../src/cursor-api.js';
import {
  formatPlanLabel,
  paidSubscriptionCycle,
  planBadgeClass,
  resolveSpendRow,
  formatSpendPart,
  formatSeatTicketCatalog,
  formatMemberSeatAdvice,
  todayUsagePercent as todayUsagePercentClient,
  deltaVsYesterday as deltaVsYesterdayClient,
  yesterdayDayKey as yesterdayDayKeyClient,
} from '../public/shared.js';
import {
  archiveYesterdayPercents,
  dailyPercentDeltas,
  deltaVsYesterday,
  recordSyncPercents,
  todayUsagePercent,
  yesterdayDayKey,
  fieldForProgressLabel,
} from '../src/usage-percent-history.js';
import {
  USAGE_EVENTS_CATCHUP_DAYS,
  USAGE_EVENTS_CATCHUP_MS,
  USAGE_EVENTS_MIN_SYNC_MS,
  USAGE_EVENTS_OVERLAP_MS,
  USAGE_EVENTS_RETENTION_DAYS,
  USAGE_EVENTS_STALE_MS,
  computeUsageEventsSyncWindow,
  normalizeUsageEventForStore,
  dedupeNormalizedUsageEvents,
  usageEventsNeedCatchup,
  usageEventsNeedSync,
  usageEventsRecentlySynced,
  spendPeriodsFromDayRows,
  todayUsageReportFromRows,
  usage24hHourWindow,
  usage24hReportFromRows,
  usageEventFromStoreRow,
} from '../src/usage-events.js';
import { fillSnapshotSpendFromLocalEvents } from '../src/usage-events-sync.js';
import { getAppRelease } from '../src/app-release.js';

test('用量事件去重保留同指纹的不同真实 UUID，仅删除对应伪 ID', () => {
  const base = { timestamp: 1762400000000, model: 'gpt-5', totalTokens: 100 };
  const rows = dedupeNormalizedUsageEvents([
    { ...base, id: 'real-a' },
    { ...base, id: 'real-b' },
    { ...base, id: '1762400000000-gpt-5' },
  ]);
  assert.deepEqual(rows.map((r) => r.eventId).sort(), ['real-a', 'real-b']);
});
import {
  consumeInstallToken,
  getInstallToken,
  issueInstallToken,
  renderInstallSh,
} from '../src/extension-asset.js';

test('normalizeManualToken 接受 cookie / name=value / 裸 JWT', () => {
  const jwt =
    'eyJhbGciOiJub25lIn0.' +
    Buffer.from(JSON.stringify({ sub: 'auth0|user_abc' })).toString('base64url') +
    '.x';

  assert.equal(
    normalizeManualToken('user_abc%3A%3Atoken'),
    'user_abc%3A%3Atoken',
  );
  assert.equal(
    normalizeManualToken('WorkosCursorSessionToken=user_abc::token'),
    'user_abc%3A%3Atoken',
  );
  assert.equal(normalizeManualToken(jwt), buildCookieValue('user_abc', jwt));
  assert.equal(normalizeManualToken(''), null);
});

test('tokenExpiresAtIso 从 JWT exp 解析', () => {
  const exp = Math.floor(Date.UTC(2026, 8, 16, 3, 0, 0) / 1000); // 2026-09-16 11:00 CST = 03:00 UTC
  const jwt =
    'eyJhbGciOiJub25lIn0.' +
    Buffer.from(JSON.stringify({ sub: 'auth0|user_abc', exp })).toString('base64url') +
    '.x';
  const cookie = buildCookieValue('user_abc', jwt);
  assert.equal(tokenExpiresAtIso(cookie), new Date(exp * 1000).toISOString());
});

test('安装令牌仅允许下载 VSIX 一次', () => {
  const token = issueInstallToken('https://usage.example.com', 'alice');
  assert.equal(getInstallToken(token)?.operatorUsername, 'alice');
  assert.equal(consumeInstallToken(token)?.apiBaseUrl, 'https://usage.example.com');
  assert.equal(consumeInstallToken(token), null);
});

test('patch_vsix 参数用 --k=v，proof 以 - 开头也能被 argparse 接受', async () => {
  const { buildPythonPatchArgs } = await import('../src/extension-asset.js');
  const { spawnSync } = await import('node:child_process');
  const proof = '-startsWithDash_base64url';
  const args = buildPythonPatchArgs({
    src: 'in.vsix',
    dst: 'out.vsix',
    accessKey: 'k',
    apiBaseUrl: 'http://example.com',
    operatorUsername: 'shiwei',
    operatorProof: proof,
    version: '0.2.52',
    build: '0.2.52',
  });
  assert.ok(args.some((a) => a === `--operator-proof=${proof}`));
  // 旧写法「--operator-proof」「-xxx」会被 argparse 拒；= 形式必须能 parse
  const py = `
import argparse, sys
ap = argparse.ArgumentParser()
ap.add_argument('src')
ap.add_argument('dst')
ap.add_argument('--access-key', required=True)
ap.add_argument('--api-base-url', required=True)
ap.add_argument('--operator-username', default='')
ap.add_argument('--operator-proof', default='')
ap.add_argument('--version', default='0')
ap.add_argument('--build', default='local')
ns = ap.parse_args(sys.argv[1:])
assert ns.operator_proof == ${JSON.stringify(proof)}, ns.operator_proof
`;
  const r = spawnSync('python3', ['-c', py, ...args.slice(1)], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr || r.stdout);
});

test('macOS 安装命令下载 VSIX 后自动寻找 Cursor CLI 并启动', () => {
  const command = renderInstallSh({
    downloadUrl: 'https://usage.example.com/api/extension/reporter.vsix?token=abc',
  });
  assert.match(command, /curl -fL 'https:\/\/usage\.example\.com\/api\/extension\/reporter\.vsix\?token=abc'/);
  assert.match(command, /command -v cursor/);
  assert.match(command, /\/Applications\/Cursor\.app\/Contents\/Resources\/app\/bin\/cursor/);
  assert.match(command, /"\$cli" --uninstall-extension poiig\.cursor-team-usage-reporter/);
  assert.match(command, /"\$cli" --install-extension "\$vsix" --force/);
  assert.match(command, /open -a Cursor/);
  assert.match(command, /Reload the Grok Build window/);
});

test('Windows 安装脚本先卸载本地插件再强制安装', async () => {
  const { renderInstallPs1 } = await import('../src/extension-asset.js');
  const script = renderInstallPs1({
    downloadUrl: 'https://usage.example.com/api/extension/reporter.vsix?token=abc',
    version: '0.2.51',
    build: '0.2.51',
  });
  assert.match(script, /--uninstall-extension poiig\.cursor-team-usage-reporter/);
  assert.match(script, /--install-extension \$vsix --force/);
});

test('未配置数据库时默认 sqlite 存储', async () => {
  const saved = {
    STORE_DRIVER: process.env.STORE_DRIVER,
    DATABASE_URL: process.env.DATABASE_URL,
    PGHOST: process.env.PGHOST,
  };
  delete process.env.STORE_DRIVER;
  delete process.env.DATABASE_URL;
  delete process.env.PGHOST;
  try {
    await loadAppConfig();
    assert.equal(getStoreDriver(), 'sqlite');
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('withSessionSecret 只补空密钥，不改已有值', async () => {
  const { withSessionSecret, parseEnvFile } = await import('../src/config.js');
  const filled = withSessionSecret('SESSION_SECRET=\nPUBLIC_BASE_URL=http://example\n', 'abc123');
  assert.equal(parseEnvFile(filled).SESSION_SECRET, 'abc123');
  assert.match(filled, /^SESSION_SECRET=abc123$/m);
  const kept = withSessionSecret('SESSION_SECRET=keep-me\n', 'abc123');
  assert.equal(kept, 'SESSION_SECRET=keep-me\n');
  const appended = withSessionSecret('PUBLIC_BASE_URL=http://example\n', 'abc123');
  assert.equal(parseEnvFile(appended).SESSION_SECRET, 'abc123');
});

test('parseEnvFile 支持 # 注释与引号值', async () => {
  const { parseEnvFile } = await import('../src/config.js');
  const parsed = parseEnvFile(`
# comment
STORE_DRIVER=sqlite
DATABASE_URL="postgresql://u:p@h/db"
ACCESS_KEY='a//b'
`);
  assert.equal(parsed.STORE_DRIVER, 'sqlite');
  assert.equal(parsed.DATABASE_URL, 'postgresql://u:p@h/db');
  assert.equal(parsed.ACCESS_KEY, 'a//b');
});

test('getAccessKey 读取配置/环境变量', async () => {
  const prev = process.env.ACCESS_KEY;
  process.env.ACCESS_KEY = 'test-key-123';
  try {
    await loadAppConfig();
    assert.equal(getAccessKey(), 'test-key-123');
  } finally {
    if (prev === undefined) delete process.env.ACCESS_KEY;
    else process.env.ACCESS_KEY = prev;
    await loadAppConfig();
  }
});

test('sessionFromCookie 抽出 userId', () => {
  const s = sessionFromCookie('user_xyz%3A%3Aabc');
  assert.equal(s?.userId, 'user_xyz');
  assert.ok(maskToken(s.cookieValue).includes('••••'));
  const key = sessionDisplayKey('user_xyz%3A%3Aabc.def.ghi');
  assert.match(key, /^sk_[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}$/);
  assert.equal(key, sessionDisplayKey('user_xyz%3A%3Aabc.def.ghi'));
  assert.notEqual(key, sessionDisplayKey('user_xyz%3A%3Aabc.def.other'));
});

test('parseSeatLimit 解析两档与单值', async () => {
  const { parseSeatLimit } = await import('../src/config.js');
  assert.deepEqual(parseSeatLimit('3', 3), { normal: 3, expiring: 3 });
  assert.deepEqual(parseSeatLimit('2,3', 3), { normal: 2, expiring: 3 });
  assert.deepEqual(parseSeatLimit(' 2 , 4 ', 3), { normal: 2, expiring: 4 });
  assert.deepEqual(parseSeatLimit('', 5), { normal: 5, expiring: 5 });
  assert.deepEqual(parseSeatLimit('0,3', 3), { normal: 3, expiring: 3 });
  assert.deepEqual(parseSeatLimit('2,', 3), { normal: 2, expiring: 2 });
});

test('parseBoolFlag 解析布尔开关', async () => {
  const { parseBoolFlag } = await import('../src/config.js');
  assert.equal(parseBoolFlag('true'), true);
  assert.equal(parseBoolFlag('TRUE'), true);
  assert.equal(parseBoolFlag('1'), true);
  assert.equal(parseBoolFlag('on'), true);
  assert.equal(parseBoolFlag('yes'), true);
  assert.equal(parseBoolFlag('false'), false);
  assert.equal(parseBoolFlag('0'), false);
  assert.equal(parseBoolFlag(''), false);
});

test('getBlockSpeedingSwitch 读取 BLOCK_SPEEDING_SWITCH', async () => {
  const { getBlockSpeedingSwitch } = await import('../src/config.js');
  const prev = process.env.BLOCK_SPEEDING_SWITCH;
  process.env.BLOCK_SPEEDING_SWITCH = 'true';
  try {
    await loadAppConfig();
    assert.equal(getBlockSpeedingSwitch(), true);
  } finally {
    if (prev === undefined) delete process.env.BLOCK_SPEEDING_SWITCH;
    else process.env.BLOCK_SPEEDING_SWITCH = prev;
    await loadAppConfig();
  }
});

test('switchBlockReason：超速拦切，临期超速仍可切换', async () => {
  const { isExpiringMember, switchBlockReason } = await import('../src/account-switch.js');
  const prevBlock = process.env.BLOCK_SPEEDING_SWITCH;
  process.env.BLOCK_SPEEDING_SWITCH = 'true';
  try {
    await loadAppConfig();
    // 周五中午：便于工作日节奏算超速
    const nowMs = Date.parse('2026-11-20T12:00:00+08:00');
    const speedingFar = {
      id: 'speeding-far',
      lastSnapshot: {
        meters: { totalPercentUsed: 50 },
        window: {
          startIso: '2026-11-19T00:00:00+08:00',
          resetIso: '2026-12-10T00:00:00+08:00',
        },
      },
    };
    const speedingExpiring = {
      id: 'speeding-expiring',
      lastSnapshot: {
        meters: { totalPercentUsed: 70 },
        window: {
          startIso: '2026-11-18T00:00:00+08:00',
          resetIso: '2026-11-23T00:00:00+08:00',
        },
      },
    };
    assert.equal(isExpiringMember(speedingFar, nowMs), false);
    assert.equal(isExpiringMember(speedingExpiring, nowMs), true);
    assert.match(switchBlockReason(speedingFar, { nowMs }), /超速/);
    assert.equal(switchBlockReason(speedingExpiring, { nowMs }), null);
    assert.equal(switchBlockReason(speedingFar, { isAdmin: true, nowMs }), null);
    // 管理员不受白名单 / 额满 / 席位 / Free / 同步异常限制
    const admin = { isAdmin: true, nowMs };
    assert.equal(switchBlockReason({ ...speedingFar, skipExpiring: true }, admin), null);
    assert.equal(switchBlockReason({ lastSnapshot: { meters: { totalPercentUsed: 100 } } }, admin), null);
    assert.equal(
      switchBlockReason({ ...speedingFar, maxUsers: 3, activeUserCount: 3 }, admin),
      null,
    );
    assert.equal(switchBlockReason({ planName: 'Free', lastError: 'x' }, admin), null);
    assert.match(switchBlockReason({ ...speedingFar, archived: true }, admin), /已归档/);
    assert.match(switchBlockReason({ ...speedingFar, maxUsers: 3, activeUserCount: 3 }, { nowMs }), /人数已满/);
    assert.equal(switchBlockReason(null, admin), '成员不存在');
  } finally {
    if (prevBlock === undefined) delete process.env.BLOCK_SPEEDING_SWITCH;
    else process.env.BLOCK_SPEEDING_SWITCH = prevBlock;
    await loadAppConfig();
  }
});

test('skipExpiring：白名单不判临期、不用席位第二档、不进推送、禁止切换', async () => {
  const { isExpiringMember, switchBlockReason } = await import('../src/account-switch.js');
  const { maxUsersForMember } = await import('../src/account-presence.js');
  const { isExpiringSwitchableMember } = await import('../src/notify.js');
  const prevBlock = process.env.BLOCK_SPEEDING_SWITCH;
  const prevPro = process.env.PRO_MAX_USERS;
  process.env.BLOCK_SPEEDING_SWITCH = 'true';
  process.env.PRO_MAX_USERS = '2,4';
  try {
    await loadAppConfig();
    const nowMs = Date.parse('2026-11-20T12:00:00+08:00');
    const resetIso = '2026-11-23T00:00:00+08:00';
    const base = {
      id: 'whitelist',
      planName: 'Pro',
      lastSnapshot: {
        meters: { totalPercentUsed: 40 },
        window: {
          startIso: '2026-11-01T00:00:00+08:00',
          resetIso,
        },
      },
    };
    assert.equal(isExpiringMember(base, nowMs), true);
    assert.equal(isExpiringSwitchableMember(base, nowMs), true);
    assert.equal(maxUsersForMember(base), 4);
    assert.equal(switchBlockReason(base, { nowMs }), null);

    const skipped = { ...base, skipExpiring: true };
    assert.equal(isExpiringMember(skipped, nowMs), false);
    assert.equal(isExpiringSwitchableMember(skipped, nowMs), false);
    assert.equal(isExpiringMember({ ...base, archived: true }, nowMs), false);
    assert.equal(isExpiringSwitchableMember({ ...base, archived: true }, nowMs), false);
    assert.equal(maxUsersForMember(skipped), 2);
    assert.match(switchBlockReason(skipped, { nowMs }), /白名单.*禁止切换/);

    // 超速拦切用长周期窗口（与 switchBlockReason 用例同口径，避免短窗在 UTC CI 上不算超速）
    const speedingFar = {
      id: 'speeding-far-skipped',
      lastSnapshot: {
        meters: { totalPercentUsed: 50 },
        window: {
          startIso: '2026-11-19T00:00:00+08:00',
          resetIso: '2026-12-10T00:00:00+08:00',
        },
      },
    };
    assert.match(switchBlockReason(speedingFar, { nowMs }), /超速/);
    // 白名单优先于超速：一律禁止切换
    assert.match(
      switchBlockReason({ ...speedingFar, skipExpiring: true }, { nowMs }),
      /白名单.*禁止切换/,
    );
    // 临期窗 + 白名单：不再临期且不可切；去掉白名单则临期优先，超速也可切
    const nearSpeeding = {
      id: 'near-speeding',
      lastSnapshot: {
        meters: { totalPercentUsed: 50 },
        window: {
          startIso: '2026-11-19T00:00:00+08:00',
          resetIso,
        },
      },
    };
    assert.equal(isExpiringMember({ ...nearSpeeding, skipExpiring: true }, nowMs), false);
    assert.match(
      switchBlockReason({ ...nearSpeeding, skipExpiring: true }, { nowMs }),
      /白名单.*禁止切换/,
    );
    assert.equal(isExpiringMember(nearSpeeding, nowMs), true);
    assert.equal(switchBlockReason(nearSpeeding, { nowMs }), null);
  } finally {
    if (prevBlock === undefined) delete process.env.BLOCK_SPEEDING_SWITCH;
    else process.env.BLOCK_SPEEDING_SWITCH = prevBlock;
    if (prevPro === undefined) delete process.env.PRO_MAX_USERS;
    else process.env.PRO_MAX_USERS = prevPro;
    await loadAppConfig();
  }
});

test('maxUsersForMember 临期账号用第二档席位', async () => {
  const { maxUsersForMember } = await import('../src/account-presence.js');
  const prev = process.env.PRO_MAX_USERS;
  process.env.PRO_MAX_USERS = '2,4';
  try {
    await loadAppConfig();
    // 无 resetIso → 非临期 → 正常档 2
    assert.equal(maxUsersForMember({ planName: 'Pro' }), 2);
    // 重置日距今 3 天 → 临期 → 第二档 4
    const resetIso = new Date(Date.now() + 3 * 86400000).toISOString();
    assert.equal(
      maxUsersForMember({ planName: 'Pro', lastSnapshot: { window: { resetIso } } }),
      4,
    );
  } finally {
    if (prev === undefined) delete process.env.PRO_MAX_USERS;
    else process.env.PRO_MAX_USERS = prev;
    await loadAppConfig();
  }
});

test('周订临期阈值独立于月订（默认 4 天）', async () => {
  const { maxUsersForMember } = await import('../src/account-presence.js');
  const { isExpiringSwitchableMember } = await import('../src/notify.js');
  const prevMonthly = process.env.EXPIRING_WITHIN_DAYS;
  const prevWeekly = process.env.EXPIRING_WITHIN_DAYS_WEEKLY;
  const prevX = process.env.X_MAX_USERS;
  const prevPremium = process.env.X_PREMIUM_MAX_USERS;
  process.env.EXPIRING_WITHIN_DAYS = '7';
  process.env.EXPIRING_WITHIN_DAYS_WEEKLY = '4';
  process.env.X_MAX_USERS = '2,5';
  // 夹具套餐名是 Premium，本机 .env 的分档席位不能盖掉这条周订断言
  process.env.X_PREMIUM_MAX_USERS = '2,5';
  try {
    await loadAppConfig();
    assert.equal(getExpiringWithinDays(), 7);
    assert.equal(getExpiringWithinDaysWeekly(), 4);

    const weeklySnap = {
      plan: { includedUsagePeriod: 'INCLUDED_USAGE_PERIOD_WEEKLY' },
      planMeters: { includedUsagePeriod: 'INCLUDED_USAGE_PERIOD_WEEKLY' },
    };
    assert.equal(isWeeklyUsageSnapshot(weeklySnap), true);
    assert.equal(getExpiringWithinDaysForSnapshot(weeklySnap), 4);
    assert.equal(getExpiringWithinDaysForSnapshot({}), 7);

    const now = Date.parse('2026-11-09T08:00:00+08:00');
    const resetIn5d = new Date(now + 5 * 86400000).toISOString();
    const resetIn3d = new Date(now + 3 * 86400000).toISOString();

    // 剩 5 天：月订临期，周订未临期
    const monthlyFar = {
      id: 'm5',
      planName: 'Pro',
      totalPercentUsed: 20,
      lastSnapshot: {
        window: { resetIso: resetIn5d },
        meters: { totalPercentUsed: 20 },
      },
    };
    const weeklyFar = {
      id: 'w5',
      planName: 'Premium',
      totalPercentUsed: 20,
      lastSnapshot: {
        ...weeklySnap,
        window: { resetIso: resetIn5d },
        meters: { totalPercentUsed: 20 },
      },
    };
    assert.equal(isExpiringSwitchableMember(monthlyFar, now), true);
    assert.equal(isExpiringSwitchableMember(weeklyFar, now), false);
    // maxUsersForMember 按真实 Date.now() 算临期，不能用上面写死的 now
    assert.equal(
      maxUsersForMember({
        ...weeklyFar,
        lastSnapshot: {
          ...weeklySnap,
          window: { resetIso: new Date(Date.now() + 5 * 86400000).toISOString() },
          meters: { totalPercentUsed: 20 },
        },
      }),
      2,
    );

    // 剩 3 天：周订也临期 → 席位第二档
    const weeklyNear = {
      ...weeklyFar,
      id: 'w3',
      lastSnapshot: {
        ...weeklySnap,
        window: { resetIso: resetIn3d },
        meters: { totalPercentUsed: 20 },
      },
    };
    assert.equal(isExpiringSwitchableMember(weeklyNear, now), true);
    assert.equal(
      maxUsersForMember({
        ...weeklyNear,
        lastSnapshot: {
          ...weeklySnap,
          window: { resetIso: new Date(Date.now() + 3 * 86400000).toISOString() },
          meters: { totalPercentUsed: 20 },
        },
      }),
      5,
    );
  } finally {
    if (prevMonthly === undefined) delete process.env.EXPIRING_WITHIN_DAYS;
    else process.env.EXPIRING_WITHIN_DAYS = prevMonthly;
    if (prevWeekly === undefined) delete process.env.EXPIRING_WITHIN_DAYS_WEEKLY;
    else process.env.EXPIRING_WITHIN_DAYS_WEEKLY = prevWeekly;
    if (prevX === undefined) delete process.env.X_MAX_USERS;
    else process.env.X_MAX_USERS = prevX;
    if (prevPremium === undefined) delete process.env.X_PREMIUM_MAX_USERS;
    else process.env.X_PREMIUM_MAX_USERS = prevPremium;
    await loadAppConfig();
  }
});

test('parseQuotaResponse 优先 gpt-4 桶', () => {
  const q = parseQuotaResponse({
    startOfMonth: '2026-09-01T00:00:00.000Z',
    'gpt-3.5': { numRequests: 10, maxRequestUsage: 500 },
    'gpt-4': { numRequests: 110, maxRequestUsage: 500 },
  });
  assert.equal(q?.used, 110);
  assert.equal(q?.limit, 500);
  assert.ok(q?.resetIso);
  assert.equal(computeResetIso('2026-01-31T00:00:00.000Z')?.startsWith('2026-02-28'), true);
});

test('付费账期起点：官方只给结束日，按 UTC 整月倒推', () => {
  assert.equal(
    subscriptionCycleStartIso('2027-01-17T11:13:21.741Z'),
    '2026-12-17T11:13:21.741Z',
  );
  assert.equal(
    subscriptionCycleStartIso('2026-03-31T05:21:15.801Z'),
    '2026-02-28T05:21:15.801Z',
  );
  assert.equal(subscriptionCycleStartIso(''), null);
  assert.equal(subscriptionCycleStartIso('not-a-date'), null);
});

test('账期：周订用付费起止，月订回退额度窗', () => {
  const weekly = {
    lastSnapshot: {
      plan: {
        includedUsagePeriod: 'INCLUDED_USAGE_PERIOD_WEEKLY',
        subscriptionCycleStart: '2026-12-17T11:13:21.741Z',
        subscriptionCycleEnd: '2027-01-17T11:13:21.741Z',
      },
      window: {
        startIso: '2026-12-22T11:19:35.095Z',
        endIso: '2026-12-29T11:19:35.095Z',
        resetIso: '2026-12-29T11:19:35.095Z',
      },
    },
  };
  assert.deepEqual(paidSubscriptionCycle(weekly), {
    startIso: '2026-12-17T11:13:21.741Z',
    endIso: '2027-01-17T11:13:21.741Z',
  });
  assert.equal(
    paidSubscriptionCycle({
      lastSnapshot: {
        plan: { includedUsagePeriod: 'INCLUDED_USAGE_PERIOD_WEEKLY' },
        window: {
          startIso: '2026-12-14T01:48:43.223Z',
          endIso: '2026-12-21T01:48:43.223Z',
        },
      },
    }),
    null,
  );
  assert.deepEqual(
    paidSubscriptionCycle({
      lastSnapshot: {
        plan: { includedUsagePeriod: 'INCLUDED_USAGE_PERIOD_MONTHLY' },
        window: {
          startIso: '2026-12-11T03:32:58.000Z',
          endIso: '2027-01-11T03:32:58.000Z',
          resetIso: '2027-01-11T03:32:58.000Z',
          source: 'billing',
        },
      },
    }),
    {
      startIso: '2026-12-11T03:32:58.000Z',
      endIso: '2027-01-11T03:32:58.000Z',
    },
  );
});

test('summarizeEvents 汇总花费、token 与模型', () => {
  const s = summarizeEvents([
    {
      chargedCents: 250,
      tokenCents: 300,
      model: 'gpt-5',
      isTokenBasedCall: true,
      inputTokens: 1000,
      outputTokens: 200,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    },
    {
      chargedCents: 50,
      tokenCents: 50,
      model: 'gpt-5',
      isTokenBasedCall: true,
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 50,
      cacheWriteTokens: 0,
    },
    {
      chargedCents: null,
      tokenCents: 10,
      model: 'composer',
      isTokenBasedCall: true,
      inputTokens: 10,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    },
  ]);
  assert.equal(s.requestCount, 3);
  assert.equal(s.billedDollars, 3);
  assert.equal(s.totalTokens, 1380);
  assert.equal(s.topModels[0].model, 'gpt-5');
  assert.equal(s.topModels[0].tokens, 1370);
  assert.equal(s.topModels[1].model, 'composer');
  assert.equal(s.topModels[1].tokens, 10);
});

test('summarizeEvents 保留全部模型不截成 Top8', () => {
  const events = Array.from({ length: 12 }, (_, i) => ({
    chargedCents: null,
    tokenCents: null,
    model: `m${i}`,
    isTokenBasedCall: true,
    inputTokens: 12 - i,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  }));
  const s = summarizeEvents(events);
  assert.equal(s.topModels.length, 12);
  assert.equal(s.topModels[0].model, 'm0');
  assert.equal(s.topModels[11].model, 'm11');
});

test('parseUsageSummary 读取 totalPercentUsed', () => {
  const s = parseUsageSummary({
    membershipType: 'pro_plus',
    billingCycleStart: '2026-09-10T00:00:00.000Z',
    billingCycleEnd: '2026-10-10T00:00:00.000Z',
    individualUsage: {
      plan: {
        used: 7000,
        limit: 7000,
        totalPercentUsed: 8.09,
        autoPercentUsed: 8.83,
        apiPercentUsed: 0,
      },
      onDemand: { enabled: false, used: 0 },
    },
  });
  assert.equal(s?.totalPercentUsed, 8.09);
  const m = mergePlanMeters(s, null);
  assert.equal(m.totalPercentUsed, 8.1);
  assert.equal(m.planLimitDollars, 70);
});

test('usage-summary 个人 onDemand 空壳时回退 team；spendLimit 同预算', () => {
  const summary = parseUsageSummary({
    membershipType: 'enterprise',
    individualUsage: {
      plan: { totalPercentUsed: 12 },
      onDemand: { enabled: false, used: 0 },
    },
    teamUsage: {
      onDemand: { enabled: true, used: 1500, limit: 50000, remaining: 48500 },
    },
  });
  assert.equal(summary?.onDemand?.source, 'team');
  assert.equal(summary?.onDemand?.usedCents, 1500);
  assert.equal(summary?.onDemand?.limitCents, 50000);

  const individualBudget = resolveOnDemandFromSpendLimit({
    limitType: 'user',
    individualLimit: 10000,
    individualUsed: 0,
    individualRemaining: 10000,
    pooledLimit: 500000,
    pooledUsed: 12000,
    totalSpend: 99999,
  });
  // 有 team 池 spend 时，individual 上限不得混用 pooledUsed / totalSpend
  assert.equal(individualBudget?.source, 'individual');
  assert.equal(individualBudget?.limitCents, 10000);
  assert.equal(individualBudget?.usedCents, 0);

  const teamBudget = resolveOnDemandFromSpendLimit({
    limitType: 'team',
    pooledLimit: 500000,
    pooledUsed: 12000,
    pooledRemaining: 488000,
  });
  assert.equal(teamBudget?.source, 'team');
  assert.equal(teamBudget?.usedCents, 12000);
  assert.equal(teamBudget?.limitCents, 500000);

  const period = parsePeriodUsage({
    planUsage: { totalPercentUsed: 12 },
    spendLimitUsage: {
      limitType: 'team',
      pooledLimit: 500000,
      pooledUsed: 12000,
      pooledRemaining: 488000,
    },
  });
  const merged = mergePlanMeters(summary, period);
  assert.equal(merged.onDemand?.source, 'team');
  assert.equal(merged.onDemand?.usedCents, 12000);
  assert.equal(preferOnDemand(null, summary.onDemand)?.source, 'team');
});

test('Credits：赠额 + Stripe 预付；负 customerBalance 才算余额', () => {
  assert.equal(stripePrepaidCents({ customerBalance: -2500 }), 2500);
  assert.equal(stripePrepaidCents({ customerBalance: 100 }), 0);
  assert.equal(stripePrepaidCents({}), 0);

  const combined = combineCredits(
    { hasCreditGrants: true, totalCents: 1000, usedCents: 200 },
    2500,
  );
  assert.equal(combined?.remainingDollars, 33);
  assert.equal(combineCredits(null, 0), null);
  assert.equal(combineCredits({ hasCreditGrants: false }, 500)?.remainingDollars, 5);

  const lines = buildOpenUsagePanelLines({
    planMeters: {
      totalPercentUsed: 10,
      autoPercentUsed: 10,
      apiPercentUsed: 0,
      onDemand: {
        enabled: true,
        usedCents: 1200,
        limitCents: 50000,
        source: 'team',
      },
    },
    meters: {},
    credits: { remainingDollars: 12.5 },
    spend: null,
    window: { resetIso: '2026-12-01T00:00:00.000Z' },
  });
  assert.equal(lines.some((l) => l.label === 'Team Spend'), true);
  assert.equal(lines.some((l) => l.label === 'On-demand'), false);
  const credits = lines.find((l) => l.label === 'Credits');
  assert.equal(credits?.type, 'values');
  assert.equal(credits?.text, '$12.50 left');
});

test('统一账号：Complat Credits + Additional usage；套餐名与请求兜底', () => {
  assert.equal(complatCreditsFromBalance({ usdRemainingCents: 581149 })?.remainingDollars, 5811.49);
  assert.equal(complatCreditsFromBalance({}), null);

  const uncapped = parseAdditionalUsage({
    availability: 'available',
    monthlyUsage: {
      additionalUsageOff: false,
      limitCents: null,
      usedCents: 0,
      periodStart: '2026-11-01T00:00:00.000Z',
      resetsAt: '2026-12-01T00:00:00.000Z',
    },
  });
  assert.equal(uncapped?.source, 'additional');
  assert.equal(uncapped?.limitCents, null);
  assert.equal(uncapped?.usedCents, 0);

  assert.equal(
    parseAdditionalUsage({
      monthlyUsage: { additionalUsageOff: true, limitCents: 1000, usedCents: 10 },
    }),
    null,
  );
  assert.equal(
    parseAdditionalUsage({
      monthlyUsage: { additionalUsageOff: false, limitCents: 0, usedCents: 10 },
    }),
    null,
  );

  const capped = parseAdditionalUsage({
    availability: 'available',
    monthlyUsage: { additionalUsageOff: false, limitCents: 20000, usedCents: 1500 },
  });
  assert.equal(capped?.limitCents, 20000);
  assert.equal(capped?.usedCents, 1500);

  assert.equal(resolvePlanDisplayName('Pro', 'team'), 'team');
  assert.equal(resolvePlanDisplayName('Ultra', 'unified_ultra'), 'Ultra');
  assert.equal(resolvePlanDisplayName(null, 'enterprise'), 'enterprise');

  assert.equal(
    shouldUseRequestBasedFallback(
      { totalPercentUsed: null, autoPercentUsed: null, apiPercentUsed: null, planLimitDollars: null },
      'enterprise',
    ),
    true,
  );
  assert.equal(
    shouldUseRequestBasedFallback({ totalPercentUsed: 12, planLimitDollars: null }, 'team'),
    false,
  );

  const mergedLines = buildOpenUsagePanelLines({
    planMeters: {
      totalPercentUsed: 3.3,
      includedUsagePeriod: 'INCLUDED_USAGE_PERIOD_WEEKLY',
      onDemand: {
        enabled: true,
        usedCents: 0,
        limitCents: null,
        source: 'additional',
      },
    },
    meters: {},
    isMerged: true,
    credits: { remainingDollars: 58.11 },
    grokBot: { usagePercent: 3.3, isUnified: true },
    spend: null,
    window: { resetIso: '2026-11-22T00:00:00.000Z' },
  });
  assert.equal(mergedLines.some((l) => l.label === 'Total usage'), true);
  assert.equal(mergedLines.some((l) => l.label === 'Weekly usage'), false);
  assert.equal(mergedLines.some((l) => l.label === 'Grok Build Models'), false);
  assert.equal(mergedLines.some((l) => l.label === 'Grok Bot usage'), false);
  assert.equal(mergedLines.find((l) => l.label === 'On-demand')?.type, 'values');
  assert.equal(mergedLines.find((l) => l.label === 'Credits')?.text, '$58.11 left');

  const requestLines = buildOpenUsagePanelLines({
    planMeters: {},
    meters: {},
    requestBasedFallback: true,
    quota: { used: 110, limit: 500 },
    spend: null,
    window: {},
  });
  assert.equal(requestLines.filter((l) => l.label === 'Total usage' || l.label === 'Requests').length, 2);
});

test('Spend $ 只计 USAGE_BASED；Included 的 chargedCents 不计美元', () => {
  assert.equal(isUsageBasedCharge({ kind: 'USAGE_EVENT_KIND_USAGE_BASED', chargedCents: 150 }), true);
  assert.equal(isUsageBasedCharge({ kind: 'USAGE_EVENT_KIND_INCLUDED', chargedCents: 200 }), false);
  assert.equal(eventBilledCents({ kind: 'USAGE_EVENT_KIND_INCLUDED', chargedCents: 200 }), 0);
  assert.equal(eventBilledCents({ kind: 'USAGE_EVENT_KIND_USAGE_BASED', chargedCents: 150 }), 150);
  // 无 kind：兼容缺字段
  assert.equal(eventBilledCents({ chargedCents: 50 }), 50);

  const now = Date.parse('2026-09-15T12:00:00+08:00');
  const spend = aggregateSpendPeriods(
    [
      {
        timestamp: now,
        kind: 'USAGE_EVENT_KIND_USAGE_BASED',
        chargedCents: 150,
        inputTokens: 100,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
      {
        timestamp: now,
        kind: 'USAGE_EVENT_KIND_INCLUDED',
        chargedCents: 999,
        tokenCents: 999,
        inputTokens: 500,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
    ],
    now,
  );
  assert.equal(spend.today?.dollars, 1.5);
  assert.equal(spend.today?.tokens, 600);

  const summarized = summarizeEvents([
    { kind: 'USAGE_EVENT_KIND_INCLUDED', chargedCents: 200, model: 'a', inputTokens: 10, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, isTokenBasedCall: true },
    { kind: 'USAGE_EVENT_KIND_USAGE_BASED', chargedCents: 50, model: 'b', inputTokens: 5, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, isTokenBasedCall: true },
  ]);
  assert.equal(summarized.billedDollars, 0.5);
  assert.equal(summarized.totalTokens, 15);
});

test('The X Subscription 周额度：优先 period，不看 summary 的月窗 0%', () => {
  assert.equal(isWeeklyIncludedUsage('INCLUDED_USAGE_PERIOD_WEEKLY'), true);
  assert.equal(isWeeklyIncludedUsage('INCLUDED_USAGE_PERIOD_MONTHLY'), false);

  // 张朝刚形：usage-summary 月窗 0%，GetCurrentPeriodUsage 周窗 ~3.27%
  const summary = parseUsageSummary({
    membershipType: 'premium',
    billingCycleStart: '2026-11-01T00:00:00.000Z',
    billingCycleEnd: '2026-12-01T00:00:00.000Z',
    individualUsage: {
      plan: {
        used: 0,
        limit: 4615,
        totalPercentUsed: 0,
        autoPercentUsed: 0,
        apiPercentUsed: 0,
      },
      onDemand: { enabled: false, used: 0 },
    },
  });
  const period = parsePeriodUsage({
    billingCycleStart: '1793596236797',
    billingCycleEnd: '1794201036797',
    planUsage: {
      autoPercentUsed: 3.2719393282773566,
      apiPercentUsed: 0,
      totalPercentUsed: 3.2719393282773566,
    },
    displayMessage: "You've used 3% of your included usage",
  });
  const legacy = mergePlanMeters(summary, period);
  assert.equal(legacy.totalPercentUsed, 0);
  assert.equal(legacy.billingCycleStart, '2026-11-01T00:00:00.000Z');

  const weekly = mergePlanMeters(summary, period, { weekly: true });
  assert.equal(weekly.totalPercentUsed, 3.3);
  assert.equal(weekly.autoPercentUsed, 3.3);
  assert.equal(weekly.apiPercentUsed, 0);
  assert.equal(weekly.billingCycleStart, '2026-11-02T05:10:36.797Z');
  assert.equal(weekly.billingCycleEnd, '2026-11-09T05:10:36.797Z');
  assert.equal(weekly.includedUsagePeriod, 'INCLUDED_USAGE_PERIOD_WEEKLY');
  assert.equal(weekly.membershipType, 'premium');
});

test('周订阅只画 Weekly usage；legacy 仍含 Grok Bot', () => {
  const linesWeekly = buildOpenUsagePanelLines({
    planMeters: {
      totalPercentUsed: 3.3,
      autoPercentUsed: 3.3,
      apiPercentUsed: 0,
      billingCycleEnd: '2026-11-09T05:10:36.797Z',
      onDemand: { enabled: false },
      includedUsagePeriod: 'INCLUDED_USAGE_PERIOD_WEEKLY',
    },
    meters: {},
    grokBot: {
      usagePercent: 3.3,
      resetsAt: '2026-11-09T05:10:36.797Z',
      isUnified: true,
    },
    spend: {
      today: null,
      yesterday: null,
      last30: null,
      cycle: { dollars: 0.4, tokens: 120000, requests: 3 },
      cycleLabel: '本周',
    },
    window: { resetIso: '2026-11-09T05:10:36.797Z' },
  });
  const progress = linesWeekly.filter((l) => l.type === 'progress');
  assert.equal(progress.length, 1);
  assert.equal(progress[0].label, 'Weekly usage');
  assert.equal(progress[0].used, 3.3);
  assert.equal(
    linesWeekly.some((l) => l.label === 'Other Models' || l.label === 'Grok Bot usage'),
    false,
  );
  const spendWeekly = linesWeekly.find((l) => l.type === 'spend-row');
  assert.equal(spendWeekly?.last30Label, 'Last 30 Days');
  assert.equal(spendWeekly?.cycleLabel, '本周');
  assert.equal(spendWeekly?.cycle?.tokens, 120000);

  const linesWeekFallback = buildOpenUsagePanelLines({
    planMeters: {
      totalPercentUsed: 5.1,
      includedUsagePeriod: 'INCLUDED_USAGE_PERIOD_WEEKLY',
      onDemand: { enabled: false },
    },
    meters: {},
    spend: {
      today: null,
      yesterday: null,
      last30: { text: '$1.05 · 109万', dollars: 1.05, tokens: 1091628, requests: 2 },
      last30Label: 'Last 30 Days',
    },
    window: { resetIso: '2026-11-09T05:10:36.797Z' },
  });
  const spendFb = linesWeekFallback.find((l) => l.type === 'spend-row');
  assert.equal(spendFb?.last30Label, 'Last 30 Days');
  assert.equal(spendFb?.cycleLabel, '本周');
  assert.match(String(spendFb?.last30?.text || ''), /1\.05/);

  const linesLegacy = buildOpenUsagePanelLines({
    planMeters: {
      totalPercentUsed: 8.1,
      autoPercentUsed: 8.9,
      apiPercentUsed: 0,
      onDemand: { enabled: false },
    },
    meters: {},
    grokBot: { usagePercent: 1.2, resetsAt: '2026-09-22T00:00:00.000Z', isUnified: false },
    spend: null,
    window: { resetIso: '2026-10-10T00:00:00.000Z' },
  });
  assert.equal(linesLegacy.some((l) => l.label === 'Grok Bot usage'), true);
  assert.equal(linesLegacy.some((l) => l.label === 'Other Models'), true);
});

test('CUSTOM_SUBSCRIPTION 记为 Included', () => {
  assert.equal(usageKindLabel('USAGE_EVENT_KIND_CUSTOM_SUBSCRIPTION'), 'Included');
  assert.equal(
    usageCostLabel({ kind: 'USAGE_EVENT_KIND_CUSTOM_SUBSCRIPTION', chargedCents: 60 }),
    'Included',
  );
});

test('mergeUsageEventsById 合并多源并按指纹去掉伪 id 重复', () => {
  const merged = mergeUsageEventsById(
    [{ id: 'a', timestamp: 100, model: 'auto', inputTokens: 0, outputTokens: 0, totalTokens: 0 }],
    [
      {
        id: 'a',
        timestamp: 100,
        model: 'auto',
        inputTokens: 10,
        outputTokens: 2,
        cacheReadTokens: 5,
        totalTokens: 17,
      },
      { id: 'b', timestamp: 200, model: 'composer', inputTokens: 1, totalTokens: 1 },
      {
        id: '1793606077291-default',
        timestamp: 1793606077291,
        model: 'default',
        inputTokens: 100,
        totalTokens: 100,
      },
      {
        id: '22f73252-801e-4b51-a098-97bab5dfa563',
        timestamp: 1793606077291,
        model: 'default',
        inputTokens: 100,
        totalTokens: 100,
      },
    ],
  );
  assert.equal(merged.length, 3);
  assert.equal(merged.find((e) => e.model === 'default')?.id, '22f73252-801e-4b51-a098-97bab5dfa563');
  assert.equal(merged.find((e) => e.id === 'a')?.inputTokens, 10);
});

test('currentCycleSpendLabel / topModelsFromDailyUsageInRange 只认有效窗', () => {
  assert.equal(currentCycleSpendLabel(true), '本周');
  assert.equal(currentCycleSpendLabel(false), '当前周期');
  const dailyUsage = {
    modelsByDay: {
      '2026-11-01': [{ model: 'old', tokens: 9000 }],
      '2026-11-05': [
        { model: 'a', tokens: 100 },
        { model: 'b', tokens: 50 },
      ],
      '2026-11-06': [{ model: 'a', tokens: 20 }],
      '2026-11-10': [{ model: 'future', tokens: 8000 }],
    },
  };
  const start = Date.parse('2026-11-05T00:00:00+08:00');
  const end = Date.parse('2026-11-06T23:59:59+08:00');
  const { topModels, totalTokens } = topModelsFromDailyUsageInRange(dailyUsage, start, end, 8);
  assert.equal(totalTokens, 170);
  assert.equal(topModels[0].model, 'a');
  assert.equal(topModels[0].tokens, 120);
  assert.equal(topModels[1].model, 'b');
  assert.equal(topModels[1].tokens, 50);
  assert.equal(
    topModelsFromDailyUsageInRange(dailyUsage, start, end, 8).topModels.some((m) => m.model === 'old'),
    false,
  );
  const all = topModelsFromDailyUsageInRange(
    {
      modelsByDay: {
        '2026-11-05': Array.from({ length: 10 }, (_, i) => ({ model: `x${i}`, tokens: 10 - i })),
      },
    },
    start,
    end,
    0,
  );
  assert.equal(all.topModels.length, 10);
});

test('resolveSpendRow 带出当前周期格', () => {
  const row = resolveSpendRow(
    {
      spend: {
        today: { dollars: 1, tokens: 10 },
        yesterday: null,
        last30: { dollars: 9, tokens: 100 },
        last30Label: 'Last 30 Days',
        cycle: { dollars: 2, tokens: 30 },
        cycleLabel: '本周',
      },
    },
    null,
  );
  assert.equal(row?.cycleLabel, '本周');
  assert.equal(row?.cycle?.tokens, 30);
  assert.equal(formatSpendPart({ tokens: 15000 }), '1.5万');
});

test('topModelsForLocalDay 只取指定日', () => {
  const rows = topModelsForLocalDay(
    {
      modelsByDay: {
        '2026-11-02': [
          { model: 'auto', tokens: 100 },
          { model: 'composer', tokens: 20 },
        ],
        '2026-11-01': [{ model: 'old', tokens: 999 }],
      },
    },
    '2026-11-02',
    8,
  );
  assert.deepEqual(
    rows.map((r) => r.model),
    ['auto', 'composer'],
  );
  assert.equal(topModelsForLocalDay(null, '2026-11-02').length, 0);
});

test('billingItemToEvent 解析 grok.com Usage 同源明细', () => {
  const row = billingItemToEvent({
    billingItemId: '0805e8ce-ccae-574b-b0b8-450ea2e2fed3',
    eventTime: '2026-11-02T08:46:21.100Z',
    product: 'cursor',
    usageType: 'included',
    usage: {
      'cache-write-text-tokens': '0',
      'cached-prompt-text-tokens': '214784',
      'completion-text-tokens': '814',
      'prompt-text-tokens': '2106',
    },
    pricing: { currency: 'USD', contracted: '0.0000000000' },
    displayExtras: { model: 'auto', userEmail: 'c66803567@gmail.com' },
    hasTokenMeters: true,
    totalTokens: '217704',
  });
  assert.equal(row?.id, '0805e8ce-ccae-574b-b0b8-450ea2e2fed3');
  assert.equal(row?.model, 'auto');
  assert.equal(row?.kindLabel, 'Included');
  assert.equal(row?.inputTokens, 2106);
  assert.equal(row?.outputTokens, 814);
  assert.equal(row?.cacheReadTokens, 214784);
  assert.equal(row?.totalTokens, 217704);
  assert.equal(row?.timestamp, Date.parse('2026-11-02T08:46:21.100Z'));
});

test('X 订阅套餐文案与 badge', () => {
  assert.equal(formatPlanLabel('premium'), 'Premium');
  assert.equal(formatPlanLabel('super'), 'Super');
  assert.equal(formatPlanLabel('plus'), 'Plus');
  assert.equal(planBadgeClass('premium'), 'plan-pro-plus');
  assert.equal(planBadgeClass('Premium'), 'plan-pro-plus');
  assert.equal(planBadgeClass('super'), 'plan-ultra');
  assert.equal(planBadgeClass('plus'), 'plan-pro');
});

test('buildOpenUsagePanelLines 含百分比与花费块', () => {
  const now = Date.parse('2026-09-15T12:00:00+08:00');
  const spend = aggregateSpendPeriods(
    [
      {
        timestamp: now,
        chargedCents: 150,
        tokenCents: 150,
        inputTokens: 1000,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
      {
        timestamp: now - 86400000,
        chargedCents: 200,
        tokenCents: 200,
        inputTokens: 2000,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
    ],
    now,
  );
  assert.equal(spend.today?.dollars, 1.5);
  assert.equal(spend.daily?.length, 30);
  assert.ok(Array.isArray(spend.todayModels));

  const todayKey = '2026-09-15';
  const byTokens = topModelsByTokens(
    [
      {
        timestamp: now,
        model: 'grok-bot-default',
        inputTokens: 5000,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
      {
        timestamp: now,
        model: 'default',
        inputTokens: 1000,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
      {
        timestamp: now,
        model: 'grok-bot-default',
        inputTokens: 2000,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
      {
        timestamp: now - 86400000,
        model: 'ignored-yesterday',
        inputTokens: 99999,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
    ],
    todayKey,
  );
  assert.equal(byTokens[0].model, 'grok-bot-default');
  assert.equal(byTokens[0].tokens, 7000);
  assert.equal(byTokens[1].model, 'default');
  assert.equal(byTokens[1].tokens, 1000);

  const lines = buildOpenUsagePanelLines({
    planMeters: {
      totalPercentUsed: 8.1,
      autoPercentUsed: 8.9,
      apiPercentUsed: 0,
      billingCycleEnd: '2026-10-10T00:00:00.000Z',
      onDemand: { enabled: false },
    },
    meters: {},
    grokBot: { usagePercent: 0, resetsAt: '2026-09-22T00:00:00.000Z' },
    spend,
    window: { resetIso: '2026-10-10T00:00:00.000Z' },
  });
  const labels = lines.map((l) => l.label);
  assert.deepEqual(
    labels.slice(0, 4),
    ['Total usage', 'Grok Build Models', 'Other Models', 'Grok Bot usage'],
  );
  assert.equal(lines.some((l) => l.type === 'spend-row'), true);
});

test('usageKindLabel / usageCostLabel 对齐官方 Type·Cost 文案', () => {
  assert.equal(usageKindLabel('USAGE_EVENT_KIND_INCLUDED_IN_PRO_PLUS'), 'Included');
  assert.equal(usageKindLabel('USAGE_EVENT_KIND_FREE'), 'Free');
  assert.equal(usageKindLabel('USAGE_EVENT_KIND_USAGE_BASED'), 'On-Demand');
  assert.equal(
    usageCostLabel({ kind: 'USAGE_EVENT_KIND_INCLUDED_IN_PRO_PLUS', chargedCents: 22 }),
    'Included',
  );
  assert.equal(
    usageCostLabel({ kind: 'USAGE_EVENT_KIND_USAGE_BASED', chargedCents: 150 }),
    '$1.50',
  );
  assert.equal(
    eventTotalTokens({ inputTokens: 100, outputTokens: 20, cacheReadTokens: 880 }),
    1000,
  );
});

test('请求失败时错误信息带上接口地址与真实原因', async () => {
  const realFetch = globalThis.fetch;
  const session = { cookieValue: 'x' };
  const url = 'https://cursor.com/api/auth/me';
  try {
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ error: 'not_authenticated' }), { status: 401 });
    await assert.rejects(fetchMe(session), {
      message: `not_authenticated (HTTP 401): ${url}`,
      status: 401,
    });

    let rateLimitedCalls = 0;
    globalThis.fetch = async () => {
      rateLimitedCalls += 1;
      return new Response(JSON.stringify({ error: { code: 'rate_limited' } }), { status: 429 });
    };
    await assert.rejects(fetchMe(session), {
      message: `{"code":"rate_limited"} (HTTP 429): ${url}`,
    });
    // 429 不在单次请求里连打，避免把限流打得更死
    assert.equal(rateLimitedCalls, 1);
    assert.equal(isCursorRateLimited({ status: 429 }), true);

    globalThis.fetch = async () => new Response('<html>Bad Gateway</html>', { status: 502 });
    await assert.rejects(fetchMe(session), { message: `HTTP 502: ${url}` });

    globalThis.fetch = async () => {
      const cause = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
      throw new TypeError('fetch failed', { cause });
    };
    await assert.rejects(fetchMe(session), { message: `fetch failed (ECONNRESET): ${url}` });
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('isTransientCursorError 识别连接超时，排除会话失效', () => {
  assert.equal(
    isTransientCursorError({
      message: 'fetch failed (UND_ERR_CONNECT_TIMEOUT): https://cursor.com/api/auth/me',
    }),
    true,
  );
  assert.equal(isTransientCursorError({ message: '请求超时: https://cursor.com/api/auth/me', retryable: true }), true);
  assert.equal(isTransientCursorError({ status: 503 }), true);
  assert.equal(
    isTransientCursorError({ message: 'not_authenticated (HTTP 401): https://cursor.com/api/auth/me', status: 401 }),
    false,
  );
});

test('插件上报只认 userId，设备绑定票据看板不续期', async () => {
  const { reportedUserId } = await import('../src/auth.js');
  const { isDeviceBoundRefreshToken, renewCookieIfNeeded } = await import('../src/cursor-api.js');
  assert.equal(reportedUserId({ userId: ' user_a ' }), 'user_a');
  // 旧插件仍带 sessionToken：只取 userId 认人
  assert.equal(reportedUserId({ sessionToken: buildCookieValue('user_old', 'h.p.s') }), 'user_old');
  assert.equal(reportedUserId({}), '');

  assert.equal(isDeviceBoundRefreshToken('session_rt_abc'), true);
  assert.equal(isDeviceBoundRefreshToken('h.p.s'), false);
  assert.equal(isDeviceBoundRefreshToken(null), false);

  const exp = Math.floor(Date.now() / 1000) + 3600;
  const jwt =
    'h.' + Buffer.from(JSON.stringify({ sub: 'auth0|user_rt', exp })).toString('base64url') + '.s';
  const cookie = buildCookieValue('user_rt', jwt);
  const realFetch = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = async () => {
    fetched += 1;
    throw new Error('不应请求 Cursor');
  };
  try {
    const soft = await renewCookieIfNeeded(cookie, { refreshToken: 'session_rt_x' });
    assert.match(soft.error.message, /设备绑定/);
    // 冷却中不再重试
    assert.equal(await renewCookieIfNeeded(cookie, { refreshToken: 'session_rt_x' }), null);
    await assert.rejects(
      renewCookieIfNeeded(cookie, { refreshToken: 'session_rt_x', force: true }),
      /设备绑定/,
    );
    assert.equal(fetched, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('caughtHttpStatus 不把 Cursor 401 当成看板未登录', async () => {
  const { caughtHttpStatus } = await import('../src/cursor-api.js');
  const { isNewerVersion } = await import('../src/extension-asset.js');
  assert.equal(
    caughtHttpStatus({
      status: 401,
      message: 'not_authenticated (HTTP 401): https://cursor.com/api/dashboard/get-filtered-usage-events',
    }),
    400,
  );
  assert.equal(caughtHttpStatus({ status: 401, code: 'UNAUTHORIZED', message: '未登录' }), 401);
  assert.equal(caughtHttpStatus({ status: 401, message: '用户名或密码错误' }), 401);
  assert.equal(caughtHttpStatus({ message: '成员不存在' }), 404);
  assert.equal(isNewerVersion('0.2.24', '0.2.22'), true);
  assert.equal(isNewerVersion('0.2.22', '0.2.24'), false);
  assert.equal(isNewerVersion('0.2.24', '0.2.24'), false);
});

test('isCursorAuthFailure 区分吊销与网络抖动', async () => {
  const { isCursorAuthFailure } = await import('../src/cursor-api.js');
  assert.equal(isCursorAuthFailure({ status: 401, message: 'x' }), true);
  assert.equal(isCursorAuthFailure({ message: '会话鉴权失效：用量摘要返回未认证' }), true);
  assert.equal(isCursorAuthFailure({ message: '会话已失效，需重新登录' }), true);
  assert.equal(isCursorAuthFailure({ status: 500, message: 'boom' }), false);
});

test('短暂同步失败有旧快照时不写 lastError，会话错误仍落红条', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-sync-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 't.sqlite');
  try {
    await loadAppConfig();
    const store = await import('../src/store-sqlite.js');
    await store.close().catch(() => {});
    await store.init();
    const jwt =
      'eyJhbGciOiJub25lIn0.' +
      Buffer.from(JSON.stringify({ sub: 'auth0|user_sync' })).toString('base64url') +
      '.x';
    const added = await store.addMember({
      displayName: '补偿测',
      sessionToken: buildCookieValue('user_sync', jwt),
    });
    const syncedAt = '2026-10-16T00:00:00.000Z';
    await store.saveSyncResult(added.id, {
      snapshot: { email: 'a@x.com', syncedAt, meters: { totalPercentUsed: 10 } },
    });
    const kept = await store.saveSyncResult(added.id, {
      error: 'fetch failed (UND_ERR_CONNECT_TIMEOUT): https://cursor.com/api/auth/me',
      transient: true,
    });
    assert.equal(kept.lastError, null);
    const inner = await store.getMemberInternal(added.id);
    assert.equal(inner.lastSyncedAt, syncedAt);
    assert.equal(inner.lastSnapshot.email, 'a@x.com');

    const hard = await store.saveSyncResult(added.id, {
      error: 'not_authenticated (HTTP 401): https://cursor.com/api/auth/me',
    });
    assert.match(hard.lastError, /401/);
    const renamed = await store.updateMember(added.id, { displayName: '补偿测改名' });
    assert.match(renamed.lastError, /401/);
    const nextJwt =
      'eyJhbGciOiJub25lIn0.' +
      Buffer.from(JSON.stringify({ sub: 'auth0|user_sync', exp: Math.floor(Date.now() / 1000) + 86400 })).toString('base64url') +
      '.y';
    const renewed = await store.updateMember(added.id, {
      sessionToken: buildCookieValue('user_sync', nextJwt),
    });
    assert.equal(renewed.lastError, null);
    await store.close();
  } finally {
    const store = await import('../src/store-sqlite.js');
    await store.close().catch(() => {});
    if (prevDriver === undefined) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await rm(dir, { recursive: true, force: true });
  }
});

test('Cursor API 瞬时网络错误会重试并恢复', async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = async () => {
      calls++;
      if (calls < 2) {
        const cause = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
        throw new TypeError('fetch failed', { cause });
      }
      return new Response(JSON.stringify({ email: 'ok@example.com', name: 'OK' }));
    };
    const me = await fetchMe({ cookieValue: 'x' });
    assert.equal(me.email, 'ok@example.com');
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('fetchUserRules 用 Bearer JWT 调 KnowledgeBaseList 并映射字段', async () => {
  const realFetch = globalThis.fetch;
  const jwt = 'h.eyJzdWIiOiJhdXRoMHx1c2VyXzEyMyJ9.s';
  let seen;
  try {
    globalThis.fetch = async (url, init) => {
      seen = { url, auth: init.headers.Authorization };
      return new Response(
        JSON.stringify({
          success: true,
          allResults: [
            { id: '1', knowledge: '永远用中文', title: '中文', createdAt: '2026-10-15T05:43:51.014Z' },
            { id: 2, knowledge: '无标题' },
          ],
        }),
      );
    };
    const rules = await fetchUserRules(buildCookieValue('user_123', jwt));
    assert.equal(seen.url, 'https://api2.cursor.sh/aiserver.v1.AiService/KnowledgeBaseList');
    assert.equal(seen.auth, `Bearer ${jwt}`);
    assert.deepEqual(rules, [
      { id: '1', title: '中文', content: '永远用中文', createdAt: '2026-10-15T05:43:51.014Z' },
      { id: '2', title: '', content: '无标题', createdAt: null },
    ]);

    globalThis.fetch = async () => new Response(JSON.stringify({ success: true }));
    assert.deepEqual(await fetchUserRules(buildCookieValue('user_123', jwt)), []);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('切换日志：领取后久无回报、未领取票据丢失时判定为卡住', async () => {
  const { staleSwitchReason, CLAIMED_STALE_MS, PENDING_STALE_MS } = await import(
    '../src/account-switch.js'
  );
  const now = Date.parse('2026-10-15T06:30:00Z');
  const ago = (ms) => new Date(now - ms).toISOString();

  assert.match(
    staleSwitchReason({ status: 'claimed', claimedAt: ago(CLAIMED_STALE_MS + 1000) }, now),
    /未回报/,
  );
  assert.equal(staleSwitchReason({ status: 'claimed', claimedAt: ago(60_000) }, now), null);
  assert.match(
    staleSwitchReason({ status: 'pending', createdAt: ago(PENDING_STALE_MS + 1000) }, now),
    /失效/,
  );
  assert.equal(staleSwitchReason({ status: 'pending', createdAt: ago(60_000) }, now), null);
  assert.equal(
    staleSwitchReason({ status: 'success', claimedAt: ago(CLAIMED_STALE_MS * 10) }, now),
    null,
  );
});

test('恢复本机账号写入切换日志，说明列为恢复标记', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-restore-log-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 't.sqlite');
  try {
    await loadAppConfig();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    const store = await import('../src/store.js');
    await store.initStore();
    const jwt =
      'eyJhbGciOiJub25lIn0.' +
      Buffer.from(JSON.stringify({ sub: 'auth0|user_home_restore' })).toString('base64url') +
      '.x';
    const added = await store.addMember({
      displayName: '本机测',
      sessionToken: buildCookieValue('user_home_restore', jwt),
    });
    const { recordHomeAccountRestore } = await import('../src/account-switch.js');
    const okLog = await recordHomeAccountRestore({
      operatorUsername: 'admin',
      hostname: 'MacBook-Pro',
      userId: 'user_home_restore',
      email: 'home-restore@example.com',
      ok: true,
    });
    assert.equal(okLog.status, 'success');
    assert.equal(okLog.error, '恢复本机账号');
    assert.equal(okLog.memberId, added.id);
    assert.equal(okLog.memberEmail, 'home-restore@example.com');
    assert.equal(okLog.hostname, 'MacBook-Pro');
    assert.equal(okLog.ticketId, null);

    const failLog = await recordHomeAccountRestore({
      operatorUsername: 'admin',
      userId: 'user_home_restore',
      ok: false,
      error: '写入失败',
    });
    assert.equal(failLog.status, 'failed');
    assert.equal(failLog.error, '写入失败');
    await sqlite.close();
  } finally {
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    if (prevDriver === undefined) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await rm(dir, { recursive: true, force: true });
  }
});

test('topModelsByTokens 在 limit<=0 时保留全部模型', () => {
  const now = Date.parse('2026-09-15T12:00:00+08:00');
  const events = Array.from({ length: 9 }, (_, i) => ({
    timestamp: now,
    model: `m${i}`,
    inputTokens: 9 - i,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  }));
  assert.equal(topModelsByTokens(events, '2026-09-15').length, 8);
  assert.equal(topModelsByTokens(events, '2026-09-15', 0).length, 9);
});

test('aggregateTodayModels 跨账号按模型加总', async () => {
  const { aggregateTodayModels } = await import('../public/shared.js');
  const rows = aggregateTodayModels([
    {
      lastSnapshot: {
        spend: { todayModels: [{ model: 'composer', tokens: 10 }, { model: 'grok', tokens: 3 }] },
      },
    },
    {
      lastSnapshot: {
        spend: {
          todayModels: [
            { model: 'composer', tokens: 5 },
            { model: '', tokens: 9 },
            { model: 'empty', tokens: 0 },
          ],
        },
      },
    },
  ]);
  assert.deepEqual(rows, [
    { model: 'composer', tokens: 15, accounts: 2 },
    { model: 'grok', tokens: 3, accounts: 1 },
  ]);
});

test('rankAccountsByTodayModel 只保留用过该模型的账号并按 tokens 排序', async () => {
  const { rankAccountsByTodayModel } = await import('../public/shared.js');
  const a = { id: 'a', lastSnapshot: { spend: { todayModels: [{ model: 'composer', tokens: 4 }] } } };
  const b = { id: 'b', lastSnapshot: { spend: { todayModels: [{ model: 'composer', tokens: 9 }, { model: 'grok', tokens: 1 }] } } };
  const c = { id: 'c', lastSnapshot: { spend: { todayModels: [{ model: 'grok', tokens: 8 }] } } };
  const ranked = rankAccountsByTodayModel([a, b, c], 'composer');
  assert.deepEqual(
    ranked.map((row) => row.member.id),
    ['b', 'a'],
  );
  assert.equal(ranked[0].tokens, 9);
  assert.equal(rankAccountsByTodayModel([a], '').length, 0);
});

test('renderMarkdown 渲染规则常见块且转义原始 HTML', async () => {
  const { renderMarkdown } = await import('../public/shared.js');
  const html = renderMarkdown(
    [
      '## 标题',
      '- **纯 HTML**：用 `<p>`',
      '- 第二项 [文档](https://example.com)',
      '',
      '| type | 用途 |',
      '|---|---|',
      '| `fix` | 修复 |',
      '',
      '<p><b>根因</b></p>',
      '```',
      'a < b',
      '```',
    ].join('\n'),
  );
  assert.match(html, /<h2>标题<\/h2>/);
  assert.match(html, /<li><strong>纯 HTML<\/strong>：用 <code>&lt;p&gt;<\/code><\/li>/);
  assert.match(html, /<a href="https:\/\/example.com" target="_blank" rel="noreferrer">文档<\/a>/);
  assert.match(html, /<th>type<\/th><th>用途<\/th>/);
  assert.match(html, /<td><code>fix<\/code><\/td>/);
  assert.match(html, /<p>&lt;p&gt;&lt;b&gt;根因&lt;\/b&gt;&lt;\/p&gt;<\/p>/);
  assert.match(html, /<pre><code>a &lt; b<\/code><\/pre>/);
});

test('countWorkingDaysInclusive / computeUsagePace 按工作日节奏预警', async () => {
  const { countWorkingDaysInclusive, computeUsagePace } = await import('../public/shared.js');
  // 用本地正午构造日期，避免 CI（UTC）与 +08 偏移把边界日算错
  const localNoon = (y, m, d) => new Date(y, m - 1, d, 12, 0, 0, 0).getTime();
  // 2026-09-14 周一 → 2026-09-18 周五 = 5 个工作日
  const mon = localNoon(2026, 9, 14);
  const fri = localNoon(2026, 9, 18);
  assert.equal(countWorkingDaysInclusive(mon, fri), 5);
  // 含周末：9/14–9/20 = 仍为 5 工作日
  assert.equal(countWorkingDaysInclusive(mon, localNoon(2026, 9, 20)), 5);

  const member = {
    lastSnapshot: {
      meters: { totalPercentUsed: 50 },
      window: {
        startIso: new Date(2026, 8, 1, 0, 0, 0, 0).toISOString(),
        endIso: new Date(2026, 8, 30, 0, 0, 0, 0).toISOString(),
      },
    },
  };
  // 「今天」取本地周期中段工作日
  const pace = computeUsagePace(member, localNoon(2026, 9, 16));
  assert.ok(pace);
  assert.equal(pace.usedPercent, 50);
  assert.ok(pace.elapsedWorkDays >= 1);
  assert.ok(pace.dailyPercent > 0);
  assert.ok(['ok', 'warn', 'danger'].includes(pace.status));
  assert.ok(pace.label);
});

test('isOkAccountFlags：正常排除异常/临期/超速', async () => {
  const { isOkAccountFlags } = await import('../public/shared.js');
  assert.equal(isOkAccountFlags({}), true);
  assert.equal(isOkAccountFlags({ abnormal: false, expiring: false, speeding: false }), true);
  assert.equal(isOkAccountFlags({ speeding: true }), false);
  assert.equal(isOkAccountFlags({ expiring: true }), false);
  assert.equal(isOkAccountFlags({ abnormal: true }), false);
  assert.equal(isOkAccountFlags({ abnormal: true, speeding: true }), false);
});

test('buildLocalAuthPayload 从 cookie 抽出本机写入字段', async () => {
  const { buildCookieValue } = await import('../src/auth.js');
  const { buildLocalAuthPayload } = await import('../src/account-switch.js');
  // 伪造 session JWT：sub 带 provider，供 stripeMembershipAuthId 使用
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      sub: 'google-oauth2|user_test123',
      type: 'session',
      exp: Math.floor(Date.now() / 1000) + 3600,
    }),
  ).toString('base64url');
  const jwt = `${header}.${payload}.x`;
  const cookie = buildCookieValue('user_test123', jwt);
  const auth = buildLocalAuthPayload(cookie, { email: 'a@b.com' });
  assert.equal(auth.accessToken, jwt);
  assert.equal(auth.refreshToken, jwt);
  assert.equal(auth.cachedEmail, 'a@b.com');
  assert.equal(auth.stripeMembershipAuthId, 'google-oauth2|user_test123');
  assert.equal(auth.cachedSignUpType, 'google-oauth2');
  assert.equal(auth.userId, 'user_test123');
  const withRefresh = buildLocalAuthPayload(cookie, {
    email: 'a@b.com',
    refreshToken: 'stored-refresh',
  });
  assert.equal(withRefresh.accessToken, jwt);
  assert.equal(withRefresh.refreshToken, 'stored-refresh');
});

test('resolveStoredRefreshToken：换票缺 refresh 清空，同票缺字段保留', async () => {
  const { resolveStoredRefreshToken } = await import('../src/store-member-fields.js');
  assert.equal(resolveStoredRefreshToken('new-r', { cookieChanged: true, previous: 'old-r' }), 'new-r');
  assert.equal(resolveStoredRefreshToken('', { cookieChanged: true, previous: 'old-r' }), null);
  assert.equal(resolveStoredRefreshToken(undefined, { cookieChanged: false, previous: 'old-r' }), 'old-r');
  assert.equal(
    resolveStoredRefreshToken('cursor-safe-storage:v1:xx', { cookieChanged: false, previous: 'old-r' }),
    'old-r',
  );
});

test('pickHomeMemberByHostname 按首次上报主机名取最早一条', async () => {
  const { pickHomeMemberByHostname } = await import('../src/account-switch.js');
  const members = [
    { id: 'b', hostname: 'PC-A', createdAt: '2026-02-01T00:00:00.000Z' },
    { id: 'a', hostname: 'PC-A', createdAt: '2026-01-01T00:00:00.000Z' },
    { id: 'c', hostname: 'PC-B', createdAt: '2026-01-02T00:00:00.000Z' },
  ];
  assert.equal(pickHomeMemberByHostname(members, 'pc-a')?.id, 'a');
  assert.equal(pickHomeMemberByHostname(members, 'PC-B')?.id, 'c');
  assert.equal(pickHomeMemberByHostname(members, 'missing'), null);
  assert.equal(pickHomeMemberByHostname(members, ''), null);
});

test('用户名与密码校验', async () => {
  const { assertValidUsername, assertValidPassword, toPublicUser } = await import('../src/users.js');
  assert.equal(assertValidUsername('张三'), '张三');
  assert.throws(() => assertValidUsername('bad name!'), /用户名/);
  assert.equal(assertValidPassword('abcdefgh'), 'abcdefgh');
  assert.throws(() => assertValidPassword('abcd'), /至少 8 位/);
  assert.throws(() => assertValidPassword('admin'), /默认密码/);
  const pub = toPublicUser({
    username: 'u1',
    passwordHash: 'x',
    salt: 'y',
    role: 'user',
    createdAt: '2026-01-01T00:00:00.000Z',
    mustChangePassword: true,
    disabled: false,
    pending: true,
    guideCompleted: false,
    guideSeen: ['accounts', 'nope', 'accounts'],
  });
  assert.equal(pub.username, 'u1');
  assert.equal(pub.role, 'user');
  assert.equal(pub.pending, true);
  assert.equal(pub.guideCompleted, false);
  assert.deepEqual(pub.guideSeen, ['accounts']);
  assert.equal('passwordHash' in pub, false);
  assert.equal(pub.passwordResetPending, false);
  assert.equal('pendingPasswordHash' in pub, false);
});

test('用户完成引导后持久化状态', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-guide-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 'guide.sqlite');
  try {
    await loadAppConfig();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    const store = await import('../src/store.js');
    await store.initStore();
    const { completeGuideFor, getPublicUser, initUsers } = await import('../src/users.js');
    await initUsers();
    assert.equal((await getPublicUser('admin'))?.guideCompleted, false);
    await completeGuideFor('admin');
    assert.equal((await getPublicUser('admin'))?.guideCompleted, true);
    const { markGuideSeenFor } = await import('../src/users.js');
    await markGuideSeenFor('admin', { feature: 'accounts' });
    await markGuideSeenFor('admin', { feature: 'logs' });
    assert.deepEqual((await getPublicUser('admin'))?.guideSeen, ['accounts', 'logs']);
    await sqlite.close();
    await store.initStore();
    assert.equal((await getPublicUser('admin'))?.guideCompleted, true);
    assert.deepEqual((await getPublicUser('admin'))?.guideSeen, ['accounts', 'logs']);
    await markGuideSeenFor('admin', { reset: true });
    assert.deepEqual((await getPublicUser('admin'))?.guideSeen, []);
  } finally {
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    if (prevDriver === undefined) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await rm(dir, { recursive: true, force: true });
  }
});

test('切换报表汇总与 Total usage 快照', async () => {
  const {
    buildSwitchReport,
    recommendSwitchMember,
    switchBlockReason,
    usageTotalPercentOf,
  } = await import('../src/account-switch.js');

  assert.equal(
    usageTotalPercentOf({
      totalPercentUsed: 12,
      lastSnapshot: { meters: { totalPercentUsed: 45.67, primaryPercent: 10 } },
    }),
    45.7,
  );
  assert.equal(usageTotalPercentOf({ lastError: 'x' }), null);
  assert.equal(usageTotalPercentOf({ totalPercentUsed: 8 }), 8);
  assert.match(
    switchBlockReason({ lastSnapshot: { meters: { totalPercentUsed: 100 } } }),
    /额度已用完/,
  );
  assert.match(
    switchBlockReason({
      planName: 'Free',
      lastSnapshot: { plan: { membershipType: 'free' }, meters: { totalPercentUsed: 0 } },
    }),
    /Free/,
  );
  const recommended = recommendSwitchMember([
    {
      id: 'empty',
      lastSnapshot: {
        meters: { totalPercentUsed: 100 },
        window: { resetIso: '2026-10-11T00:00:00Z' },
      },
    },
    {
      id: 'later',
      lastSnapshot: {
        meters: { totalPercentUsed: 5 },
        window: { resetIso: '2026-10-20T00:00:00Z' },
      },
    },
    {
      id: 'soon',
      lastSnapshot: {
        meters: { totalPercentUsed: 56 },
        window: { resetIso: '2026-10-11T00:00:00Z' },
      },
    },
    {
      id: 'almost',
      lastSnapshot: {
        meters: { totalPercentUsed: 97 },
        window: { resetIso: '2026-10-12T00:00:00Z' },
      },
    },
  ]);
  // 剩余最多（95%）优先，不再按最早到期；所剩无几（3%）不进候选
  assert.equal(recommended.id, 'later');
  assert.equal(
    recommendSwitchMember([
      {
        id: 'almost',
        lastSnapshot: {
          meters: { totalPercentUsed: 97 },
          window: { resetIso: '2026-10-12T00:00:00Z' },
        },
      },
    ]),
    null,
  );
  // 剩余%相同：日均低、可撑更久的优先
  const nowMs = Date.parse('2026-10-10T12:00:00+08:00');
  const byPace = recommendSwitchMember(
    [
      {
        id: 'fast',
        lastSnapshot: {
          meters: { totalPercentUsed: 40 },
          window: {
            startIso: '2026-10-09T00:00:00+08:00',
            resetIso: '2026-10-31T00:00:00+08:00',
          },
        },
      },
      {
        id: 'slow',
        lastSnapshot: {
          meters: { totalPercentUsed: 40 },
          window: {
            startIso: '2026-09-01T00:00:00+08:00',
            resetIso: '2026-10-31T00:00:00+08:00',
          },
        },
      },
    ],
    nowMs,
  );
  assert.equal(byPace.id, 'slow');
  assert.match(
    switchBlockReason({
      activeUserCount: 3,
      maxUsers: 3,
      lastSnapshot: { meters: { totalPercentUsed: 10 } },
    }),
    /使用人数已满/,
  );

  const { maxUsersForMember, resolvePresenceIdentity } = await import(
    '../src/account-presence.js'
  );
  // 默认席位不受本机 .env 的 PRO_MAX_USERS 等影响，单独隔离再断言
  {
    const { loadAppConfig } = await import('../src/config.js');
    const seatKeys = [
      'PRO_MAX_USERS',
      'PRO_PLUS_MAX_USERS',
      'X_MAX_USERS',
      'PREMIUM_MAX_USERS',
      'X_PLUS_MAX_USERS',
      'X_PREMIUM_MAX_USERS',
      'X_SUPER_MAX_USERS',
      'X_ULTRA_MAX_USERS',
    ];
    const prevSeat = Object.fromEntries(seatKeys.map((k) => [k, process.env[k]]));
    for (const k of seatKeys) delete process.env[k];
    try {
      await loadAppConfig();
      assert.equal(maxUsersForMember({ planName: 'Pro' }), 3);
      assert.equal(maxUsersForMember({ planName: 'Pro+' }), 5);
      assert.equal(maxUsersForMember({ planName: 'Free' }), null);
      assert.equal(maxUsersForMember({ planName: 'Premium' }), 3);
      assert.equal(maxUsersForMember({ membershipType: 'premium' }), 3);
      assert.equal(maxUsersForMember({ planName: 'Plus' }), 3);
      assert.equal(
        maxUsersForMember({
          planName: 'Ultra',
          lastSnapshot: { plan: { includedUsagePeriod: 'INCLUDED_USAGE_PERIOD_WEEKLY' } },
        }),
        3,
      );
    } finally {
      for (const k of seatKeys) {
        if (prevSeat[k] === undefined) delete process.env[k];
        else process.env[k] = prevSeat[k];
      }
      await loadAppConfig();
    }
  }
  assert.deepEqual(
    resolvePresenceIdentity({
      username: '',
      label: '张三的开发机',
      hostname: 'DESKTOP-ABC',
    }),
    { username: null, label: '张三的开发机' },
  );
  assert.deepEqual(
    resolvePresenceIdentity({
      username: 'zhangsan',
      label: '张三的开发机',
      hostname: 'DESKTOP-ABC',
    }),
    { username: 'zhangsan', label: 'zhangsan' },
  );

  const report = buildSwitchReport([
    {
      operatorUsername: 'alice',
      memberId: 'm1',
      status: 'success',
      clientIp: '10.0.0.1',
      hostname: 'PC-A',
    },
    {
      operatorUsername: 'alice',
      memberId: 'm2',
      status: 'failed',
      clientIp: '10.0.0.1',
      hostname: 'PC-A',
    },
    {
      operatorUsername: 'bob',
      memberId: 'm1',
      status: 'success',
      clientIp: '10.0.0.2',
      hostname: null,
    },
  ]);
  assert.equal(report.length, 2);
  assert.equal(report[0].username, 'alice');
  assert.equal(report[0].switchCount, 2);
  assert.equal(report[0].successCount, 1);
  assert.equal(report[0].memberCount, 2);
  assert.deepEqual(report[0].ips, ['10.0.0.1']);
  assert.deepEqual(report[0].hostnames, ['PC-A']);
  assert.equal(report[1].username, 'bob');
  assert.equal(report[1].memberCount, 1);
});

test('人员详情：别名匹配相关号池账号', async () => {
  const { relatedPoolMembersForPerson } = await import('../src/people.js');
  const related = relatedPoolMembersForPerson(
    { alias: '王路峰' },
    [
      { id: 'a', displayName: '王路峰', email: 'a@x.com', hostname: 'PC-A' },
      { id: 'b', displayName: '宋文杰', email: 'b@x.com' },
    ],
  );
  assert.equal(related.length, 1);
  assert.equal(related[0].id, 'a');
  assert.deepEqual(relatedPoolMembersForPerson({ alias: '' }, [{ id: 'a', displayName: '王路峰' }]), []);
});

test('人员详情：无痕迹时 404；有上报则返回聚合', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-people-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 't.sqlite');
  try {
    await loadAppConfig();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    const store = await import('../src/store.js');
    await store.initStore();
    const { initUsers } = await import('../src/users.js');
    await initUsers();
    const { recordReportEvent } = await import('../src/report-log.js');
    const { getPersonDetail } = await import('../src/people.js');

    await assert.rejects(() => getPersonDetail('nobody_here'), /不存在/);

    await recordReportEvent({
      operatorUsername: 'alice',
      memberId: 'm1',
      memberDisplayName: '甲',
      hostname: 'PC-A',
      ok: true,
    });
    const detail = await getPersonDetail('alice');
    assert.equal(detail.username, 'alice');
    assert.equal(detail.reports.length, 1);
    assert.equal(detail.reports[0].memberDisplayName, '甲');
    assert.equal(detail.recentUsage.turns, 0);
    await assert.rejects(() => getPersonDetail('alice', { includeReports: false }), /不存在/);

    const { recordTurnUsage } = await import('../src/turn-usage.js');
    const turn = { turnId: 'g1', at: new Date().toISOString(), model: 'default', inputTokens: 100, outputTokens: 20 };
    assert.equal(await recordTurnUsage('alice', 'PC-A', [turn, turn]), true);
    assert.equal(await recordTurnUsage('alice', 'PC-B', [{ ...turn, turnId: 'g2', model: 'grok-4.7' }]), true);
    assert.equal(await recordTurnUsage('alice', 'PC-A', Array(201).fill(turn)), false);
    const used = (await getPersonDetail('alice')).recentUsage;
    assert.equal(used.turns, 2);
    assert.equal(used.totalTokens, 240);
    assert.deepEqual(used.models.map((m) => m.model).sort(), ['auto', 'grok-4.7']);
    assert.equal(used.records.length, 2);
    assert.deepEqual(used.records.map((r) => r.model).sort(), ['auto', 'grok-4.7']);
    assert.ok(used.records[0].at >= used.records[1].at);

    const { memberTurnUsage } = await import('../src/turn-usage.js');
    const jwt = `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify({ sub: 'auth0|user_turn' })).toString('base64url')}.x`;
    const added = await store.addMember({ displayName: '轮次测', sessionToken: buildCookieValue('user_turn', jwt) });
    await store.saveSyncResult(added.id, { snapshot: { email: 'Turn@x.com', syncedAt: turn.at } });
    await recordTurnUsage('alice', 'PC-A', [
      { ...turn, turnId: 'g3', userId: added.userId || 'user_turn' },
      { ...turn, turnId: 'g4', email: 'turn@X.com', at: new Date(Date.now() - 1000).toISOString() },
    ]);
    const bound = await memberTurnUsage(added.id);
    assert.equal(bound.length, 2);
    assert.equal(bound[0].username, 'alice');
    assert.equal(bound[0].totalTokens, 120);

    // 刚换号时本机缓存的账号 ID 可能还是旧的或已被新号覆盖，以事件邮箱为准
    const jwt2 = `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify({ sub: 'auth0|user_other' })).toString('base64url')}.x`;
    const other = await store.addMember({ displayName: '另一个', sessionToken: buildCookieValue('user_other', jwt2) });
    await store.saveSyncResult(other.id, { snapshot: { email: 'other@x.com', syncedAt: turn.at } });
    await recordTurnUsage('alice', 'PC-A', [
      { ...turn, turnId: 'g5', userId: 'user_turn', email: 'other@x.com', inputTokens: 500 },
      { ...turn, turnId: 'g6', userId: 'user_turn', email: 'outside@x.com' },
    ]);
    const accounts = (await getPersonDetail('alice')).recentUsage.accounts;
    assert.deepEqual(
      Object.fromEntries(accounts.map((a) => [a.displayName, [a.tokens, a.turns, a.outsidePool]])),
      {
        另一个: [520, 1, false],
        轮次测: [240, 2, false],
        null: [240, 2, false],
        'outside@x.com': [120, 1, true],
      },
    );
    assert.equal(accounts[0].memberId, other.id);

    const { dailyUserUsage } = await import('../src/turn-usage.js');
    const { localDayKeyFromMs, localDayStartMs } = await import('../src/usage-events.js');
    await recordTurnUsage('bob', 'PC-C', [{ ...turn, turnId: 'b1', email: 'me@home.com', inputTokens: 5000 }]);
    const today = await dailyUserUsage(null);
    assert.deepEqual(today.users.map((u) => u.username), ['bob', 'alice']);
    assert.equal(today.users[0].accounts[0].displayName, 'me@home.com');
    assert.equal(today.users[0].accounts[0].outsidePool, true);
    const yesterday = localDayKeyFromMs(localDayStartMs() - 86400000);
    await store.insertTurnUsage(
      [{ username: 'bob', turnId: 'y1', tsMs: localDayStartMs() - 1000, model: 'auto', inputTokens: 7, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }],
      0,
    );
    // 写入新数据不会清掉保留期内的历史
    await recordTurnUsage('bob', 'PC-C', [{ ...turn, turnId: 'b2' }]);
    const past = await dailyUserUsage(yesterday);
    assert.ok(past.users.some((u) => u.username === 'bob' && u.tokens === 7));
    assert.equal((await dailyUserUsage('2000-01-01')).date, today.minDate);
  } finally {
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    if (prevDriver === undefined) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await rm(dir, { recursive: true, force: true });
  }
});

test('使用人席位：别名优先，老插件回退主机中文备注', async () => {
  const { displayPresenceLabel } = await import('../src/account-presence.js');
  const aliasByUsername = new Map([['lukezhang', '陆克']]);
  const nameByHostname = new Map([
    ['allengao-pc', '高山'],
    ['desktop-q6vl93b', '王路峰'],
    ['luke-pc', '张朝刚'],
  ]);
  assert.equal(
    displayPresenceLabel(
      { username: 'lukezhang', hostname: 'LUKE-PC', label: 'lukezhang' },
      { aliasByUsername, nameByHostname },
    ),
    '陆克',
  );
  assert.equal(
    displayPresenceLabel(
      { username: null, hostname: 'allengao-pc', label: 'allengao-pc' },
      { aliasByUsername, nameByHostname },
    ),
    '高山',
  );
  assert.equal(
    displayPresenceLabel(
      { username: 'zephyrwang', hostname: 'DESKTOP-Q6VL93B', label: 'zephyrwang' },
      { aliasByUsername, nameByHostname },
    ),
    'zephyrwang',
  );
});

test('席位：切换后粘住，仅切换之后启动的上报可覆盖', async () => {
  const {
    isStaleReportVsSwitch,
    latestSuccessfulSwitchFinishedAt,
  } = await import('../src/account-presence.js');

  const t0 = '2026-11-13T08:00:00.000Z';
  const t1 = '2026-11-13T08:00:05.000Z';
  const t2 = '2026-11-13T08:00:10.000Z';

  // 上报在切换前开读 → 丢弃席位
  assert.equal(isStaleReportVsSwitch(t0, t1), true);
  // 上报在切换后开读 → 按上报
  assert.equal(isStaleReportVsSwitch(t2, t1), false);
  // 旧插件无时间戳 → 不判陈旧
  assert.equal(isStaleReportVsSwitch(null, t1), false);
  assert.equal(isStaleReportVsSwitch(t0, null), false);

  const logs = [
    { status: 'failed', hostname: 'PC-A', finishedAt: t2 },
    { status: 'success', hostname: 'PC-B', finishedAt: t2 },
    { status: 'success', hostname: 'PC-A', finishedAt: t0 },
    { status: 'success', hostname: 'pc-a', finishedAt: t1 },
  ];
  assert.equal(latestSuccessfulSwitchFinishedAt(logs, 'PC-A'), t1);
  assert.equal(latestSuccessfulSwitchFinishedAt(logs, 'other'), null);
});

test('使用人席位：上报粘性占有，不因断报清空；可手动移除', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-presence-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 't.sqlite');
  const presence = await import('../src/account-presence.js');
  try {
    await loadAppConfig();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    const store = await import('../src/store.js');
    await store.initStore();
    presence.resetPresenceCacheForTests();

    const member = { id: 'm1', planName: 'Pro', displayName: '甲' };
    await presence.recordAccountPresence({
      memberId: 'm1',
      memberDisplayName: '甲',
      hostname: 'PC-A',
      username: 'alice',
    });
    // 关 Cursor / 断报：即使 lastSeenAt 很旧，席位仍保留，直到被覆盖或移除
    const map = await store.loadAccountPresenceMap();
    map['pc-a'].lastSeenAt = new Date(Date.now() - 10 * 24 * 3600 * 1000).toISOString();
    await store.saveAccountPresenceMap(map);
    presence.resetPresenceCacheForTests();

    const cap = await presence.getMemberCapacity(member);
    assert.equal(cap.activeUserCount, 1);
    assert.equal(cap.activeUsers[0].hostname, 'PC-A');
    assert.ok(cap.maxUsers == null || cap.maxUsers >= 1);

    // 别的主机上报、运营清理，都不应误删这台机关机留下的席位
    await presence.recordAccountPresence({
      memberId: 'm3',
      memberDisplayName: '丙',
      hostname: 'PC-B',
      username: 'bob',
    });
    await store.pruneOperationalData();
    presence.resetPresenceCacheForTests();
    assert.equal((await presence.getMemberCapacity(member)).activeUserCount, 1);

    // 同一主机上报切到另一账号时，旧号席位让出
    await presence.recordAccountPresence({
      memberId: 'm2',
      memberDisplayName: '乙',
      hostname: 'PC-A',
      username: 'alice',
    });
    presence.resetPresenceCacheForTests();
    assert.equal((await presence.getMemberCapacity(member)).activeUserCount, 0);
    assert.equal(
      (await presence.getMemberCapacity({ id: 'm2', planName: 'Pro' })).activeUserCount,
      1,
    );

    const removed = await presence.removeMemberPresence('m2', 'PC-A');
    assert.equal(removed, true);
    assert.equal(
      (await presence.getMemberCapacity({ id: 'm2', planName: 'Pro' })).activeUserCount,
      0,
    );
    assert.equal(await presence.removeMemberPresence('m2', 'PC-A'), false);
  } finally {
    presence.resetPresenceCacheForTests();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    if (prevDriver === undefined) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await rm(dir, { recursive: true, force: true });
  }
});

test('未登录让出席位；刚切换成功的重启窗口内不让出', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-logout-seat-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 't.sqlite');
  const presence = await import('../src/account-presence.js');
  try {
    await loadAppConfig();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    const store = await import('../src/store.js');
    await store.initStore();
    presence.resetPresenceCacheForTests();

    const member = { id: 'm1', planName: 'Pro', displayName: '甲' };
    await presence.recordAccountPresence({
      memberId: 'm1',
      memberDisplayName: '甲',
      hostname: 'PC-OUT',
      username: 'janehao',
    });
    assert.equal(await presence.releaseLoggedOutPresence('PC-OUT'), true);
    presence.resetPresenceCacheForTests();
    assert.equal((await presence.getMemberCapacity(member)).activeUserCount, 0);

    await presence.recordAccountPresence({
      memberId: 'm1',
      memberDisplayName: '甲',
      hostname: 'PC-SW',
      username: 'janehao',
    });
    const now = new Date().toISOString();
    await store.insertSwitchLog({
      id: 'sw-grace',
      operatorUsername: 'janehao',
      memberId: 'm1',
      hostname: 'PC-SW',
      status: 'success',
      createdAt: now,
      finishedAt: now,
    });
    assert.equal(await presence.releaseLoggedOutPresence('PC-SW'), false);
    presence.resetPresenceCacheForTests();
    assert.equal((await presence.getMemberCapacity(member)).activeUserCount, 1);
  } finally {
    presence.resetPresenceCacheForTests();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    if (prevDriver === undefined) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await loadAppConfig();
    await rm(dir, { recursive: true, force: true });
  }
});

test('reconcile 不复活已删除席位；仅纠正库内错误归属', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-reconcile-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 't.sqlite');
  const presence = await import('../src/account-presence.js');
  try {
    await loadAppConfig();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    const store = await import('../src/store.js');
    await store.initStore();
    presence.resetPresenceCacheForTests();

    await presence.recordAccountPresence({
      memberId: 'm1',
      memberDisplayName: '甲',
      hostname: 'PC-GONE',
      username: 'alice',
    });
    assert.equal(await presence.removeMemberPresence('m1', 'PC-GONE'), true);

    const { recordReportEvent } = await import('../src/report-log.js');
    await recordReportEvent({
      operatorUsername: 'alice',
      memberId: 'm1',
      memberDisplayName: '甲',
      hostname: 'PC-GONE',
      ok: true,
    });

    // 库内仍占着、但审计显示已切到别的号 → 应纠正
    await presence.recordAccountPresence({
      memberId: 'm-other',
      memberDisplayName: '旁路',
      hostname: 'PC-OTHER',
      username: 'carol',
    });
    await presence.recordAccountPresence({
      memberId: 'm-old',
      memberDisplayName: '旧',
      hostname: 'PC-KEEP',
      username: 'bob',
    });
    await recordReportEvent({
      operatorUsername: 'bob',
      memberId: 'm-new',
      memberDisplayName: '新',
      hostname: 'PC-KEEP',
      ok: true,
    });

    presence.resetPresenceCacheForTests();
    const wrote = await presence.reconcilePresenceFromActivity();
    assert.ok(wrote >= 1);
    presence.resetPresenceCacheForTests();
    assert.equal((await presence.getMemberCapacity({ id: 'm1' })).activeUserCount, 0);
    assert.equal((await presence.getMemberCapacity({ id: 'm-old' })).activeUserCount, 0);
    assert.equal((await presence.getMemberCapacity({ id: 'm-new' })).activeUserCount, 1);
    assert.equal((await presence.getMemberCapacity({ id: 'm-other' })).activeUserCount, 1);
  } finally {
    presence.resetPresenceCacheForTests();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    if (prevDriver === undefined) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await rm(dir, { recursive: true, force: true });
  }
});

test('插件使用人签名与版本展示', async () => {
  const { loadAppConfig } = await import('../src/config.js');
  await loadAppConfig();
  const { signOperatorUsername, verifyOperatorUsername } = await import('../src/operator-proof.js');
  const proof = signOperatorUsername('张三');
  assert.equal(verifyOperatorUsername('张三', proof), true);
  assert.equal(verifyOperatorUsername('李四', proof), false);
  assert.equal(verifyOperatorUsername('张三', `${proof}x`), false);

  const { initStore } = await import('../src/store.js');
  await initStore();
  const {
    pluginClientView,
    isPluginOnline,
    PLUGIN_ONLINE_MS,
    recordPluginInstall,
    recordPluginReport,
    recordPluginHeartbeat,
    forgetPluginClient,
    listPluginClientViews,
  } = await import('../src/plugin-clients.js');
  assert.equal(
    pluginClientView({
      version: '0.2.8',
      build: 'new',
      installedAt: '2026-10-10T02:00:00.000Z',
      reportVersion: '0.2.7',
      reportedAt: '2026-10-10T01:00:00.000Z',
    }).version,
    '0.2.8',
  );
  assert.equal(
    pluginClientView({
      version: '0.2.7',
      installedAt: '2026-10-10T01:00:00.000Z',
      reportVersion: '0.2.8',
      reportBuild: 'run',
      reportedAt: '2026-10-10T02:00:00.000Z',
    }).build,
    'run',
  );
  const now = Date.parse('2026-10-15T12:00:00.000Z');
  assert.equal(isPluginOnline(new Date(now - PLUGIN_ONLINE_MS + 1000).toISOString(), now), true);
  assert.equal(isPluginOnline(new Date(now - PLUGIN_ONLINE_MS - 1000).toISOString(), now), false);
  assert.equal(isPluginOnline(null, now), false);
  assert.equal(
    pluginClientView({
      version: '0.2.8',
      installedAt: '2026-10-15T11:00:00.000Z',
      reportedAt: '2026-10-15T11:50:00.000Z',
    }).online,
    false,
  );
  assert.equal(
    pluginClientView({
      version: '0.2.8',
      heartbeatAt: new Date(Date.now() - 60_000).toISOString(),
    }).online,
    true,
  );

  const name = '__plugin_client_test__';
  await forgetPluginClient(name);
  const installed = await recordPluginInstall(name, { version: '0.2.8', build: 'abc' });
  assert.equal(installed.state, 'installed');
  assert.equal(installed.version, '0.2.8');
  assert.equal(installed.online, false);
  const beat = await recordPluginHeartbeat(name, { version: '0.2.8', hostname: 'PC-HB' });
  assert.equal(beat?.online, true);
  assert.equal(beat?.hostname, 'PC-HB');
  const reported = await recordPluginReport(name, {
    version: '0.2.8',
    build: 'def',
    hostname: 'PC-1',
  });
  assert.equal(reported.state, 'reported');
  assert.equal(reported.hostname, 'PC-HB');
  const grokReported = await recordPluginReport(name, {
    version: '0.2.8',
    grokVersion: '3.36.17',
  });
  assert.equal(grokReported?.grokVersion, '3.36.17');
  const grokKept = await recordPluginHeartbeat(name, { version: '0.2.8' });
  assert.equal(grokKept?.grokVersion, '3.36.17');
  const spoofed = await recordPluginHeartbeat(name, { version: '0.2.8', hostname: 'PC-VICTIM' });
  assert.equal(spoofed?.hostname, 'PC-HB');
  await recordPluginInstall(name, { version: '0.2.8', build: 'abc' });
  const rebound = await recordPluginHeartbeat(name, { version: '0.2.8', hostname: 'PC-NEW' });
  assert.equal(rebound?.hostname, 'PC-NEW');
  assert.equal(reported.online, true);
  assert.ok(reported.heartbeatAt);
  await recordPluginReport(name, { version: '<bad>', build: 'def' });
  const { recordPluginHookVerify } = await import('../src/plugin-clients.js');
  const verified = await recordPluginHookVerify(name, {
    ok: false,
    reason: 'hooks_unregistered',
    detail: '未挂上',
  });
  assert.equal(verified?.hookVerify?.reason, 'hooks_unregistered');
  const hookFailed = await recordPluginHookVerify(name, {
    ok: false,
    reason: 'no_token',
    detail: '读不到 accessToken',
    source: 'hook',
  });
  assert.equal(hookFailed?.hookVerify?.source, 'hook');
  const views = await listPluginClientViews();
  assert.equal(views[name].version, '0.2.8');
  assert.equal(views[name].hookVerify?.reason, 'no_token');
  assert.equal(views[name].hookVerify?.source, 'hook');
  await forgetPluginClient(name);
  const left = await listPluginClientViews();
  assert.equal(left[name], undefined);

  const { buildPluginGate, getPluginClientView } = await import('../src/plugin-clients.js');
  assert.deepEqual(buildPluginGate(null, '0.2.33'), {
    blocked: true,
    reasons: ['missing'],
    latestVersion: '0.2.33',
  });
  assert.deepEqual(
    buildPluginGate(
      {
        version: '0.2.30',
        online: true,
      },
      '0.2.33',
    ),
    { blocked: true, reasons: ['outdated'], latestVersion: '0.2.33' },
  );
  assert.deepEqual(
    buildPluginGate(
      {
        version: '0.2.33',
        online: false,
      },
      '0.2.33',
    ),
    { blocked: true, reasons: ['stale'], latestVersion: '0.2.33' },
  );
  assert.deepEqual(
    buildPluginGate(
      {
        version: '0.2.33',
        online: true,
      },
      '0.2.33',
    ),
    { blocked: false, reasons: [], latestVersion: '0.2.33' },
  );
  assert.deepEqual(
    buildPluginGate(
      {
        version: '0.2.30',
        online: false,
      },
      '0.2.33',
    ),
    { blocked: true, reasons: ['outdated', 'stale'], latestVersion: '0.2.33' },
  );
  assert.equal(await getPluginClientView(''), null);
});

test('插件升级日志字段：成功写版本，失败写错误，剥 hook- 前缀', async () => {
  const { pluginUpgradeLogFields } = await import('../src/plugin-upgrade.js');
  const ok = pluginUpgradeLogFields({
    operatorUsername: 'admin',
    source: 'hook',
    ok: true,
    fromVersion: 'hook-0.2.40',
    toVersion: '0.2.41',
    hostname: 'MacBook-Pro',
    grokVersion: '3.36.17',
  });
  assert.equal(ok['结果'], '成功');
  assert.equal(ok['来源'], 'hook');
  assert.equal(ok['旧版本'], '0.2.40');
  assert.equal(ok['新版本'], '0.2.41');
  assert.equal(ok['Grok版本'], '3.36.17');
  assert.equal(ok['错误'], undefined);

  const fail = pluginUpgradeLogFields({
    operatorUsername: 'admin',
    source: 'ide',
    ok: false,
    fromVersion: '0.2.40',
    toVersion: '0.2.41',
    error: '下载失败',
  });
  assert.equal(fail['结果'], '失败');
  assert.equal(fail['错误'], '下载失败');
});

test('席位上报节流：Hook 不节流，IDE 10min 备份，force 不跳过', async () => {
  const {
    shouldSkipByLastOk,
    HOOK_PRESENCE_BURST_MS,
    IDE_PRESENCE_REPORT_MIN_INTERVAL_MS,
    HOOK_UPDATE_CHECK_MIN_INTERVAL_MS,
    isNewerVersion,
    cursorCliSpawnSpec,
    cursorCliFromNodeExecPath,
    cursorCliWellKnownPaths,
    cursorHelperNodeFromCliPath,
    cursorHelperNodeFromCursorExe,
    cursorHelperNodeWellKnownPaths,
    resolveWindowsCursorCli,
    pickCursorCliFromLookup,
    reporterInstallFolderName,
    isExtensionInstallBusyError,
  } = await import('../extension/presence-skip.mjs');
  assert.equal(HOOK_PRESENCE_BURST_MS, 0);
  assert.equal(IDE_PRESENCE_REPORT_MIN_INTERVAL_MS, 10 * 60_000);
  assert.equal(HOOK_UPDATE_CHECK_MIN_INTERVAL_MS, 5 * 60_000);
  const now = Date.parse('2026-12-15T01:00:00.000Z');
  const justNow = new Date(now - 5_000).toISOString();
  const minuteAgo = new Date(now - 60_000).toISOString();
  const elevenMinAgo = new Date(now - 11 * 60_000).toISOString();
  // Hook：间隔 0，刚报过也不跳过
  assert.equal(shouldSkipByLastOk(justNow, HOOK_PRESENCE_BURST_MS, { nowMs: now }), false);
  assert.equal(shouldSkipByLastOk(minuteAgo, HOOK_PRESENCE_BURST_MS, { nowMs: now }), false);
  // IDE：10 分钟内跳过，超时后备份上报
  assert.equal(
    shouldSkipByLastOk(minuteAgo, IDE_PRESENCE_REPORT_MIN_INTERVAL_MS, { nowMs: now }),
    true,
  );
  assert.equal(
    shouldSkipByLastOk(elevenMinAgo, IDE_PRESENCE_REPORT_MIN_INTERVAL_MS, { nowMs: now }),
    false,
  );
  assert.equal(
    shouldSkipByLastOk(justNow, IDE_PRESENCE_REPORT_MIN_INTERVAL_MS, {
      force: true,
      nowMs: now,
    }),
    false,
  );
  assert.equal(shouldSkipByLastOk(null, IDE_PRESENCE_REPORT_MIN_INTERVAL_MS, { nowMs: now }), false);
  // Hook 更新检查：5 分钟内跳过，超时后再查
  const sixMinAgo = new Date(now - 6 * 60_000).toISOString();
  assert.equal(
    shouldSkipByLastOk(minuteAgo, HOOK_UPDATE_CHECK_MIN_INTERVAL_MS, { nowMs: now }),
    true,
  );
  assert.equal(
    shouldSkipByLastOk(sixMinAgo, HOOK_UPDATE_CHECK_MIN_INTERVAL_MS, { nowMs: now }),
    false,
  );
  assert.equal(isNewerVersion('0.2.38', '0.2.37'), true);
  assert.equal(isNewerVersion('0.2.37', '0.2.38'), false);
  assert.equal(isNewerVersion('0.2.38', '0.2.38'), false);
  // Windows 上 .cmd 必须经 cmd.exe，否则 spawn 直接 EINVAL
  const winSpec = cursorCliSpawnSpec(
    'C:\\Users\\a\\cursor.cmd',
    ['--install-extension', 'C:\\Temp\\a.vsix', '--force'],
    'win32',
    'C:\\Windows\\System32\\cmd.exe',
  );
  assert.equal(winSpec.command, 'C:\\Windows\\System32\\cmd.exe');
  assert.deepEqual(winSpec.args, [
    '/d',
    '/c',
    'C:\\Users\\a\\cursor.cmd',
    '--install-extension',
    'C:\\Temp\\a.vsix',
    '--force',
  ]);
  const macSpec = cursorCliSpawnSpec(
    '/Applications/Cursor.app/Contents/Resources/app/bin/cursor',
    ['--install-extension', '/tmp/a.vsix', '--force'],
    'darwin',
  );
  assert.equal(macSpec.command, '/Applications/Cursor.app/Contents/Resources/app/bin/cursor');
  // 官网安装：从 Cursor 自带 node 反推 CLI，不依赖 brew
  assert.equal(
    cursorCliFromNodeExecPath(
      '/Applications/Cursor.app/Contents/Resources/app/resources/helpers/node',
      'darwin',
    ),
    '/Applications/Cursor.app/Contents/Resources/app/bin/cursor',
  );
  assert.equal(cursorCliFromNodeExecPath('/opt/homebrew/bin/node', 'darwin'), '');
  assert.equal(
    cursorCliFromNodeExecPath(
      'C:\\Users\\a\\AppData\\Local\\Programs\\cursor\\resources\\app\\resources\\helpers\\node.exe',
      'win32',
    ),
    'C:\\Users\\a\\AppData\\Local\\Programs\\cursor\\resources\\app\\bin\\cursor.cmd',
  );
  const macKnown = cursorCliWellKnownPaths('darwin', '/Users/a');
  assert.ok(macKnown.includes('/Applications/Cursor.app/Contents/Resources/app/bin/cursor'));
  assert.ok(macKnown.includes('/opt/homebrew/bin/cursor'));
  const winKnown = cursorCliWellKnownPaths('win32', 'C:\\Users\\a', {
    LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local',
    ProgramW6432: 'C:\\Program Files',
  });
  assert.ok(
    winKnown.includes(
      'C:\\Users\\a\\AppData\\Local\\Programs\\cursor\\resources\\app\\bin\\cursor.cmd',
    ),
  );
  assert.ok(
    winKnown.includes('C:\\Program Files\\cursor\\resources\\app\\bin\\cursor.cmd'),
  );
  assert.equal(
    cursorHelperNodeFromCliPath(
      'D:\\cursor\\resources\\app\\bin\\cursor.cmd',
      'win32',
    ),
    'D:\\cursor\\resources\\app\\resources\\helpers\\node.exe',
  );
  assert.equal(
    cursorHelperNodeFromCursorExe('D:\\cursor\\Cursor.exe', 'win32'),
    'D:\\cursor\\resources\\app\\resources\\helpers\\node.exe',
  );
  assert.equal(
    cursorHelperNodeFromCursorExe(
      '/Applications/Cursor.app/Contents/MacOS/Cursor',
      'darwin',
    ),
    '/Applications/Cursor.app/Contents/Resources/app/resources/helpers/node',
  );
  assert.equal(cursorHelperNodeFromCliPath('/opt/homebrew/bin/cursor', 'darwin'), '');
  const winHelpers = cursorHelperNodeWellKnownPaths('win32', 'C:\\Users\\a', {
    LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local',
    ProgramW6432: 'C:\\Program Files',
  });
  assert.ok(
    winHelpers.includes(
      'C:\\Users\\a\\AppData\\Local\\Programs\\cursor\\resources\\app\\resources\\helpers\\node.exe',
    ),
  );
  // Windows：where 第一条常是无后缀 Unix 脚本，必须改用同目录 cursor.cmd
  const winFiles = new Set([
    'C:\\Program Files\\cursor\\resources\\app\\bin\\cursor',
    'C:\\Program Files\\cursor\\resources\\app\\bin\\cursor.cmd',
  ]);
  const existsWin = (p) => winFiles.has(p);
  assert.equal(
    resolveWindowsCursorCli('C:\\Program Files\\cursor\\resources\\app\\bin\\cursor', existsWin),
    'C:\\Program Files\\cursor\\resources\\app\\bin\\cursor.cmd',
  );
  assert.equal(
    resolveWindowsCursorCli('C:\\Program Files\\cursor\\resources\\app\\bin\\cursor.cmd', existsWin),
    'C:\\Program Files\\cursor\\resources\\app\\bin\\cursor.cmd',
  );
  assert.equal(
    pickCursorCliFromLookup(
      [
        'C:\\Program Files\\cursor\\resources\\app\\bin\\cursor',
        'C:\\Program Files\\cursor\\resources\\app\\bin\\cursor.cmd',
      ].join('\r\n'),
      'win32',
      existsWin,
    ),
    'C:\\Program Files\\cursor\\resources\\app\\bin\\cursor.cmd',
  );
  assert.equal(
    pickCursorCliFromLookup(
      '/usr/local/bin/cursor\n/usr/bin/cursor\n',
      'linux',
      (p) => p === '/usr/bin/cursor',
    ),
    '/usr/bin/cursor',
  );
  assert.equal(
    reporterInstallFolderName('0.2.45'),
    'poiig.cursor-team-usage-reporter-0.2.45',
  );
  assert.equal(
    isExtensionInstallBusyError(
      new Error(
        "EPERM: operation not permitted, rename 'c:\\Users\\EDY\\.cursor\\extensions\\.e632060b-979d-4bc9-9e2e-43147eb4d817' -> 'c:\\Users\\EDY\\.cursor\\extensions\\poiig.cursor-team-usage-reporter-0.2.45'",
      ),
    ),
    true,
  );
  assert.equal(isExtensionInstallBusyError(new Error('下载插件失败 HTTP 500')), false);
});

test('本机按日日志：日期键与过期清理', async () => {
  const { mkdtemp, readdir } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const {
    ctuLogDateKey,
    pruneCtuLogs,
    writeCtuLogLineForTest,
  } = await import('../extension/ctu-file-log.mjs');

  const now = new Date(2026, 11, 15, 12, 0, 0);
  assert.equal(ctuLogDateKey(now), '2026-12-15');

  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-logs-'));
  writeCtuLogLineForTest(dir, '2026-11-01', 'old');
  writeCtuLogLineForTest(dir, '2026-12-10', 'keep');
  writeCtuLogLineForTest(dir, '2026-12-15', 'today');
  const removed = pruneCtuLogs(30, now, dir);
  assert.equal(removed, 1);
  const left = (await readdir(dir)).sort();
  assert.deepEqual(left, ['2026-12-10.log', '2026-12-15.log']);

  const { recentCtuErrorLogs } = await import('../extension/ctu-file-log.mjs');
  writeCtuLogLineForTest(dir, '2026-12-14', '[2026-12-14 23:00:00] [warn] [extension] 心跳失败 fetch failed');
  writeCtuLogLineForTest(dir, '2026-12-15', '[2026-12-15 01:00:00] [info] [extension] 上报完成 已更新');
  writeCtuLogLineForTest(dir, '2026-12-15', '[2026-12-15 01:01:00] [info] [hook] skip: Token 解不开 DPAPI');
  writeCtuLogLineForTest(dir, '2026-12-15', '[2026-12-15 01:02:00] [info] [extension] 上报跳过：Token 解不开，席位保留');
  const recent = recentCtuErrorLogs(now, dir);
  assert.match(recent, /心跳失败 fetch failed/);
  assert.match(recent, /skip: Token 解不开 DPAPI/);
  assert.match(recent, /上报跳过：Token 解不开/);
  assert.doesNotMatch(recent, /上报完成 已更新/);
});

test('注册申请状态：通过、拒绝、删除后的展示', async () => {
  const { applicationMessage, reconcileStatus } = await import('../src/applications.js');
  assert.equal(reconcileStatus('pending', { pending: true }), 'pending');
  assert.equal(reconcileStatus('pending', { pending: false, disabled: false }), 'approved');
  assert.equal(reconcileStatus('approved', { disabled: true }), 'disabled');
  assert.equal(reconcileStatus('pending', null), 'rejected');
  assert.equal(reconcileStatus('approved', null), 'removed');
  assert.match(applicationMessage('approved', '张三'), /张三/);
  assert.match(applicationMessage('approved', '张三'), /可以直接登录/);
});

test('app-log 日期键、账号标签与过期清理', async () => {
  const { mkdtemp, writeFile, readdir } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const { logDateKey, memberLogLabel, pruneOldLogFiles } = await import('../src/app-log.js');

  assert.equal(logDateKey(new Date(2026, 8, 16)), '2026-09-16');

  const label = memberLogLabel({
    id: 'abc',
    displayName: '陈瑶',
    email: 'a@b.com',
    hostname: 'LUKE-PC',
  });
  assert.match(label, /陈瑶/);
  assert.equal(label, '陈瑶');
  assert.ok(!label.includes('id='));

  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-log-'));
  const oldDay = new Date(2020, 0, 15, 12, 0, 0, 0);
  const keepDay = new Date(2026, 8, 16, 12, 0, 0, 0);
  await writeFile(pathMod.join(dir, `${logDateKey(oldDay)}.log`), 'old\n', 'utf8');
  await writeFile(pathMod.join(dir, `${logDateKey(keepDay)}.log`), 'keep\n', 'utf8');
  await writeFile(pathMod.join(dir, 'ignore.txt'), 'x', 'utf8');

  const removed = await pruneOldLogFiles(30, keepDay, dir);
  assert.equal(removed, 1);
  const left = await readdir(dir);
  assert.ok(left.includes(`${logDateKey(keepDay)}.log`));
  assert.ok(!left.includes(`${logDateKey(oldDay)}.log`));
});

test('额度日历史：同步写入今天、凌晨归档昨天、日差与对比', () => {
  // 固定到 2026-10-12 12:00 本地，便于断言日键。
  const now = new Date(2026, 9, 12, 12, 0, 0, 0).getTime();
  const snap = {
    meters: { totalPercentUsed: 29.9, autoPercentUsed: 31.4, apiPercentUsed: 0 },
  };
  const todayHist = recordSyncPercents([], snap, now);
  assert.equal(todayHist.length, 1);
  assert.equal(todayHist[0].date, '2026-10-12');
  assert.equal(todayHist[0].total, 29.9);

  const withYesterday = archiveYesterdayPercents(
    [{ date: '2026-10-11', total: 24.9, auto: 26.1, api: 0 }],
    snap,
    now,
  );
  assert.equal(yesterdayDayKey(now), '2026-10-11');
  assert.equal(
    withYesterday.find((r) => r.date === '2026-10-11')?.total,
    29.9,
  );
  assert.equal(deltaVsYesterday(withYesterday, 'total', 29.9, now), 0);

  const hist = [
    { date: '2026-10-10', total: 20, auto: 21, api: 0 },
    { date: '2026-10-11', total: 24.9, auto: 26.1, api: 0 },
  ];
  assert.equal(deltaVsYesterday(hist, 'total', 29.9, now), 5);
  assert.deepEqual(dailyPercentDeltas(hist, 'total'), [
    { date: '2026-10-11', value: 4.9 },
  ]);

  // 换周期 / 新开通：累计%回落，不展示负差额；柱图用当日累计
  const resetHist = [
    { date: '2026-10-31', total: 52.5, auto: 50, api: 0 },
    { date: '2026-11-01', total: 7.2, auto: 7, api: 0 },
  ];
  assert.equal(deltaVsYesterday(resetHist, 'total', 7.2, Date.parse('2026-11-01T12:00:00+08:00')), null);
  assert.deepEqual(dailyPercentDeltas(resetHist, 'total'), [
    { date: '2026-11-01', value: 7.2 },
  ]);
  assert.equal(fieldForProgressLabel('Grok Build Models'), 'auto');
  assert.equal(fieldForProgressLabel('Cursor Models'), 'auto');

  // 新开账号没有昨日收盘：对比基线按 0，今日用量就是当前累计
  const freshHist = [{ date: '2026-10-12', total: 3.4, auto: 0, api: 0 }];
  assert.equal(todayUsagePercent(freshHist, 'total', 3.4, now), 3.4);
  assert.equal(deltaVsYesterday(freshHist, 'total', 3.4, now), 3.4);
  assert.equal(todayUsagePercent([], 'total', 3.4, now), 3.4);
  // 老账号缺昨日但更早有归档：不能把周期累计当成今日
  assert.equal(todayUsagePercent([{ date: '2026-10-10', total: 20 }], 'total', 29.9, now), null);

  const todayKey = (() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  })();
  const clientFresh = [{ date: todayKey, total: 3.4 }];
  assert.equal(todayUsagePercentClient(clientFresh, 'total', 3.4), 3.4);
  assert.equal(deltaVsYesterdayClient(clientFresh, 'total', 3.4), 3.4);
  assert.equal(
    todayUsagePercentClient([{ date: yesterdayDayKeyClient(), total: 20 }], 'total', 29.9),
    9.9,
  );
});

test('usage events 增量窗口与过期判断', () => {
  const now = Date.parse('2026-10-14T12:00:00+08:00');
  const empty = computeUsageEventsSyncWindow(null, now);
  assert.equal(empty.endMs, now);
  assert.equal(empty.startMs, now - USAGE_EVENTS_RETENTION_DAYS * 86400000);

  const wm = now - 3 * 86400000;
  const incr = computeUsageEventsSyncWindow(wm, now);
  assert.equal(incr.startMs, wm - USAGE_EVENTS_OVERLAP_MS);

  const catchup = computeUsageEventsSyncWindow(wm, now, { catchup: true });
  assert.equal(catchup.startMs, now - USAGE_EVENTS_CATCHUP_DAYS * 86400000);

  assert.equal(usageEventsNeedSync({ count: 0 }, now), true);
  assert.equal(usageEventsNeedSync({ count: 10, syncedAt: null }, now), true);
  assert.equal(
    usageEventsNeedSync(
      { count: 10, syncedAt: new Date(now - USAGE_EVENTS_STALE_MS - 1).toISOString() },
      now,
    ),
    true,
  );
  assert.equal(
    usageEventsNeedSync(
      { count: 10, syncedAt: new Date(now - 60_000).toISOString() },
      now,
    ),
    false,
  );
  assert.equal(
    usageEventsRecentlySynced(
      { count: 10, syncedAt: new Date(now - USAGE_EVENTS_MIN_SYNC_MS + 1).toISOString() },
      now,
    ),
    true,
  );
  assert.equal(usageEventsNeedCatchup({ count: 0 }, now), false);
  assert.equal(usageEventsNeedCatchup({ count: 10 }, now), true);
  assert.equal(
    usageEventsNeedCatchup(
      { count: 10, catchupAt: new Date(now - USAGE_EVENTS_CATCHUP_MS + 1).toISOString() },
      now,
    ),
    false,
  );

  const row = normalizeUsageEventForStore({
    id: 'e1',
    timestamp: Math.floor(now / 1000),
    model: 'grok',
    kind: 'USAGE_EVENT_KIND_INCLUDED',
    kindLabel: 'Included',
    isTokenBasedCall: true,
    inputTokens: 10,
    outputTokens: 2,
    cacheReadTokens: 0,
    totalTokens: 12,
    costLabel: 'Included',
    // 官方偶发小数 cents，落库须取整以免 PG INTEGER 报错。
    chargedCents: 209.52439880371094,
    tokenCents: '41.77399826049805',
  });
  assert.equal(row.eventId, 'e1');
  assert.equal(row.tsMs, now);
  assert.equal(row.totalTokens, 12);
  assert.equal(row.chargedCents, 210);
  assert.equal(row.tokenCents, 42);
});

test('usageEventsRangeStartMs 按本地自然日含今天', async () => {
  const { usageEventsRangeStartMs, localDayStartMs } = await import('../src/usage-events.js');
  const now = Date.parse('2026-10-14T12:12:00+08:00');
  const todayStart = localDayStartMs(now);
  assert.equal(usageEventsRangeStartMs(1, now), todayStart);
  assert.equal(usageEventsRangeStartMs(7, now), todayStart - 6 * 86400000);
});

test('近 24 小时窗口按本地整点对齐，并带上前一段对照窗', () => {
  const now = Date.parse('2026-10-14T12:12:00+08:00');
  const win = usage24hHourWindow(now);
  const hourStart = Date.parse('2026-10-14T12:00:00+08:00');
  assert.equal(win.endMs, now);
  assert.equal(win.startMs, hourStart - 23 * 3600000);
  assert.equal(win.prevEndMs, win.startMs);
  assert.equal(win.prevStartMs, win.startMs - 24 * 3600000);
});

test('今日整体报表只画到当前小时，并从 0 点起标峰值', () => {
  const startMs = Date.parse('2026-10-14T00:00:00+08:00');
  const nowMs = Date.parse('2026-10-14T02:12:00+08:00');
  const report = todayUsageReportFromRows({
    startMs,
    nowMs,
    accounts: 3,
    summary: {
      spendTokens: 900,
      requestCount: 5,
      spendDollars: 0,
      inputTokens: 100,
      outputTokens: 50,
      cacheReadTokens: 750,
      topModels: [{ model: 'auto', tokens: 900 }],
    },
    hourRows: [
      { hour_offset: 0, tokens: 200, requests: 2 },
      { hour_offset: 2, tokens: 700, requests: 3 },
      { hour_offset: 8, tokens: 999, requests: 1 },
    ],
  });
  assert.equal(report.hourly.length, 3);
  assert.equal(report.hourly[0].label, '00:00');
  assert.equal(report.hourly[2].label, '02:00');
  assert.equal(report.hourly[2].tokens, 700);
  assert.equal(report.peakHour?.label, '02:00');
  assert.equal(report.accounts, 3);
  assert.equal(report.tokens, 900);
  assert.equal(report.topModel, 'auto');
});

test('近 24 小时报表填满 24 个小时桶并标出峰值', () => {
  const startMs = Date.parse('2026-10-13T13:00:00+08:00');
  const report = usage24hReportFromRows({
    startMs,
    summary: {
      spendTokens: 3000,
      requestCount: 4,
      spendDollars: 1.2,
      inputTokens: 400,
      outputTokens: 200,
      cacheReadTokens: 2400,
      cacheWriteTokens: 0,
      topModels: [{ model: 'claude', tokens: 2100 }, { model: 'gpt', tokens: 900 }],
    },
    prevSummary: { spendTokens: 1500, requestCount: 2 },
    hourRows: [
      { hour_offset: 2, tokens: 500, requests: 1 },
      { hourOffset: 7, tokens: 2500, requests: 3 },
    ],
  });
  assert.equal(report.hourly.length, 24);
  assert.equal(report.hourly[2].tokens, 500);
  assert.equal(report.hourly[7].tokens, 2500);
  assert.equal(report.peakHour?.tokens, 2500);
  assert.equal(report.tokens, 3000);
  assert.equal(report.prevTokens, 1500);
  assert.equal(report.topModel, 'claude');
  assert.equal(report.topModelShare, 0.7);
  assert.equal(report.cacheReadShare, 0.8);
});

test('sqlite usage_events upsert 去重、model 筛选与分页', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-ev-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 't.sqlite');
  try {
    await loadAppConfig();
    const store = await import('../src/store-sqlite.js');
    await store.close().catch(() => {});
    await store.init();

    const now = Date.parse('2026-10-14T12:00:00+08:00');
    const memberId = 'm-test';
    const mk = (id, model, hoursAgo, tokens) => ({
      id,
      timestamp: now - hoursAgo * 3600000,
      model,
      kind: 'k',
      kindLabel: 'Included',
      isTokenBasedCall: true,
      inputTokens: tokens,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: tokens,
      costLabel: 'Included',
    });

    await store.upsertUsageEvents(memberId, [
      mk('a', 'default', 1, 100),
      mk('b', 'grok', 2, 200),
      mk('a', 'default', 1, 150), // 同 id 覆盖
      mk('c', 'grok', 3, 50),
      mk('d', 'composer', 40 * 24, 999), // 超出 7 天窗口
    ]);

    const wm = await store.getUsageEventsWatermark(memberId);
    assert.equal(wm, now - 3600000);

    const page1 = await store.listUsageEvents(memberId, {
      days: 7,
      page: 1,
      pageSize: 10,
      nowMs: now,
    });
    assert.equal(page1.total, 3);
    assert.equal(page1.events.length, 3);
    assert.equal(page1.hasNext, false);
    assert.equal(page1.events[0].id, 'a');
    assert.equal(page1.events[0].totalTokens, 150);
    assert.ok(page1.models.includes('default'));
    assert.ok(page1.models.includes('grok'));

    const grok = await store.listUsageEvents(memberId, {
      days: 7,
      model: 'grok',
      page: 1,
      pageSize: 50,
      nowMs: now,
    });
    assert.equal(grok.total, 2);
    assert.equal(grok.events.every((e) => e.model === 'grok'), true);

    const rangeStart = now - 7 * 86400000;
    const rangeEnd = now + 1;
    const models = await store.aggregateUsageModelsInRange(rangeStart, rangeEnd);
    const byModel = Object.fromEntries(models.map((row) => [row.model, row]));
    assert.equal(byModel.default.requests, 1);
    assert.equal(byModel.grok.requests, 2);
    assert.equal(byModel.composer, undefined); // 40 天前的事件不进 7 日窗
    const grokAccounts = await store.aggregateUsageModelAccountsInRange('grok', rangeStart, rangeEnd);
    assert.equal(grokAccounts.length, 1);
    assert.equal(grokAccounts[0].requests, 2);

    // 凑满超过一页，验证 hasNext（tokens 错开，避免指纹去重把同模型同刻合成一条）。
    const more = [];
    for (let i = 0; i < 12; i++) {
      more.push(mk(`x${i}`, 'default', 4 + i / 60, 10 + i));
    }
    await store.upsertUsageEvents(memberId, more);
    const paged = await store.listUsageEvents(memberId, {
      days: 7,
      model: 'default',
      page: 1,
      pageSize: 10,
      nowMs: now,
    });
    assert.equal(paged.total, 13);
    assert.equal(paged.events.length, 10);
    assert.equal(paged.hasNext, true);

    // days=1：仅今天（本地 0 点起）；今日内事件计入，40 天前的 d 不计。
    const { localDayStartMs } = await import('../src/usage-events.js');
    const dayStart = localDayStartMs(now);
    const todayOnly = await store.listUsageEvents(memberId, {
      days: 1,
      page: 1,
      pageSize: 50,
      nowMs: now,
    });
    assert.ok(todayOnly.total >= 1);
    assert.ok(todayOnly.events.every((e) => e.timestamp >= dayStart));
    assert.ok(!todayOnly.events.some((e) => e.id === 'd'));

    const hStart = now - 23 * 3600000;
    const hours = await store.aggregateUsageHoursInRange(memberId, hStart, now + 1);
    const hourTokens = hours.reduce((s, r) => s + (Number(r.tokens) || 0), 0);
    const hourSum = await store.summarizeUsageEventsInRange(memberId, hStart, now + 1);
    assert.equal(hourTokens, hourSum.spendTokens);
    assert.ok(hours.length >= 3);

    await store.upsertUsageEvents('m-other', [mk('z', 'auto', 1, 40)]);
    const team = await store.summarizeTeamUsageEventsInRange(dayStart, now + 1);
    const mine = await store.summarizeUsageEventsInRange(memberId, dayStart, now + 1);
    const other = await store.summarizeUsageEventsInRange('m-other', dayStart, now + 1);
    assert.equal(team.spendTokens, mine.spendTokens + other.spendTokens);
    assert.equal(team.accounts, 2);
    const excluded = await store.summarizeTeamUsageEventsInRange(dayStart, now + 1, ['m-other']);
    assert.equal(excluded.spendTokens, mine.spendTokens);
    assert.equal(excluded.accounts, 1);
    const teamHours = await store.aggregateTeamUsageHoursInRange(dayStart, now + 1);
    const teamHourTokens = teamHours.reduce((s, r) => s + (Number(r.tokens) || 0), 0);
    assert.equal(teamHourTokens, team.spendTokens);

    await store.close();
  } finally {
    if (prevDriver == null) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite == null) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

test('成员来源归一化与操作者别名展示', async () => {
  const {
    normalizeMemberSource,
    isManualMemberSource,
    MEMBER_SOURCE_MANUAL,
  } = await import('../src/store-member-fields.js');
  assert.equal(normalizeMemberSource('manual'), 'manual');
  assert.equal(normalizeMemberSource(null), 'report');
  assert.equal(isManualMemberSource(MEMBER_SOURCE_MANUAL), true);
  assert.equal(isManualMemberSource('report'), false);

  const { formatOperatorLabel } = await import('../public/shared.js');
  assert.equal(formatOperatorLabel('chenyao', '陈瑶'), 'chenyao（陈瑶）');
  assert.equal(formatOperatorLabel('chenyao', ''), 'chenyao');
});

test('Cursor OAuth：PKCE 与 poll Token 解析', async () => {
  const {
    generatePkce,
    buildCursorAuthorizeUrl,
    parseCursorPollTokens,
  } = await import('../src/cursor-oauth-login.js');
  const { createHash } = await import('node:crypto');
  const pkce = generatePkce();
  assert.equal(typeof pkce.verifier, 'string');
  assert.ok(pkce.verifier.length >= 40);
  const expected = createHash('sha256')
    .update(pkce.verifier)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
  assert.equal(pkce.challenge, expected);
  const url = buildCursorAuthorizeUrl({ challenge: pkce.challenge, uuid: 'u-1' });
  assert.match(url, /^https:\/\/cursor\.com\/loginDeepControl\?/);
  assert.match(url, /challenge=/);
  assert.match(url, /uuid=u-1/);
  assert.match(url, /mode=login/);
  assert.match(url, /redirectTarget=cli/);
  assert.equal(parseCursorPollTokens({ accessToken: 'a', refreshToken: 'r' })?.accessToken, 'a');
  assert.equal(parseCursorPollTokens({ access_token: 'a2' })?.accessToken, 'a2');
  assert.equal(parseCursorPollTokens({}), null);
});

test('Cursor OAuth：优先 POST poll，无路由时回退 GET', async () => {
  const {
    startCursorOAuthLogin,
    pollCursorOAuthLogin,
    beginClaimCursorOAuthLogin,
    setOAuthFetchForTests,
    resetOAuthLoginsForTests,
  } = await import('../src/cursor-oauth-login.js');
  /** 造一个带 sub 的假 JWT，仅供 cookie 组装。 */
  function fakeJwt(sub) {
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ sub })).toString('base64url');
    return `${header}.${payload}.x`;
  }

  resetOAuthLoginsForTests();
  const started = startCursorOAuthLogin({ displayName: '测' });
  /** @type {string[]} */
  const calls = [];
  setOAuthFetchForTests(async (url, init) => {
    const u = String(url);
    const method = String(init?.method || 'GET').toUpperCase();
    calls.push(`${method} ${u.includes('auth/poll') ? '/auth/poll' : u}`);
    if (u.includes('/auth/poll') && method === 'POST') {
      // 模拟旧后端：无 POST 路由（正文不是 pending 的 "Not found"）
      return new Response('Cannot POST /auth/poll', { status: 404 });
    }
    if (u.includes('/auth/poll') && method === 'GET') {
      return Response.json({
        accessToken: fakeJwt('auth0|user_oauth_test'),
        refreshToken: 'r',
      });
    }
    if (u.includes('/api/auth/me')) {
      return Response.json({ email: 'oauth@example.com', name: 'O' });
    }
    return new Response('nope', { status: 404 });
  });

  try {
    const pending = await pollCursorOAuthLogin(started.loginId);
    // 第一次：POST→回退 GET→拿到票
    assert.equal(pending.status, 'done');
    assert.ok(calls.some((c) => c.startsWith('POST ')));
    assert.ok(calls.some((c) => c.startsWith('GET ')));
    assert.match(String(pending.cookieValue || ''), /user_oauth_test/);

    const claim = beginClaimCursorOAuthLogin(started.loginId);
    assert.equal(claim?.status, 'ok');
    assert.equal(beginClaimCursorOAuthLogin(started.loginId)?.status, 'busy');
    claim.release();
    const again = beginClaimCursorOAuthLogin(started.loginId);
    assert.equal(again?.status, 'ok');
    again.consume();
    assert.equal(beginClaimCursorOAuthLogin(started.loginId), null);

    // 纯 pending：正文 "Not found" 不触发 GET 回退
    resetOAuthLoginsForTests();
    calls.length = 0;
    const s2 = startCursorOAuthLogin({});
    setOAuthFetchForTests(async (url, init) => {
      const method = String(init?.method || 'GET').toUpperCase();
      calls.push(method);
      if (method === 'POST') return new Response('Not found', { status: 404 });
      return new Response('should-not-get', { status: 500 });
    });
    const wait = await pollCursorOAuthLogin(s2.loginId);
    assert.equal(wait.status, 'pending');
    assert.deepEqual(calls, ['POST']);

    resetOAuthLoginsForTests();
    const owned = startCursorOAuthLogin({ startedBy: 'alice' });
    const stolen = await pollCursorOAuthLogin(owned.loginId, 'bob');
    assert.equal(stolen.status, 'expired');
    const ownWait = await pollCursorOAuthLogin(owned.loginId, 'alice');
    assert.equal(ownWait.status, 'pending');
  } finally {
    setOAuthFetchForTests(null);
    resetOAuthLoginsForTests();
  }
});

test('邮箱登录：解析 AuthKit 页、auth code 与会话 Cookie', async () => {
  const {
    parseAuthKitPage,
    extractAuthCode,
    extractSessionTokenFromSetCookie,
    isCloudflareChallenge,
    buildMultipartBody,
    buildAuthKitState,
  } = await import('../src/cursor-email-login.js');

  const actionId = '409dfdd69397fa9f326db3612977e0aa51bada7cdb';
  const html = [
    '<input type="hidden" name="authorization_session_id" value="01SESSION"/>',
    '<input type="hidden" name="redirect_uri" value="https://cursor.com/api/auth/callback"/>',
    '<input type="hidden" name="state" value="%7B%22nonce%22%3A%22x%22%7D"/>',
    `20:{"id":"${actionId}","bound":null}`,
    'signInAction\\":\\"$h20\\"',
    '"magic_codes":true',
    'name="password"',
  ].join('\n');

  const parsed = parseAuthKitPage(html);
  assert.equal(parsed.authorizationSessionId, '01SESSION');
  assert.equal(parsed.redirectUri, 'https://cursor.com/api/auth/callback');
  assert.equal(parsed.state, '%7B%22nonce%22%3A%22x%22%7D');
  assert.equal(parsed.signInActionId, actionId);
  assert.equal(parsed.hasMagicCodes, true);
  assert.equal(parsed.isPasswordStep, true);

  assert.equal(
    extractAuthCode('https://cursor.com/api/auth/callback?code=abc_DEF-12&state=x'),
    'abc_DEF-12',
  );
  assert.equal(extractAuthCode('no code here'), null);

  const rawCookie =
    'WorkosCursorSessionToken=user_01%3A%3AeyJhbGciOiJIUzI1NiJ9.e30.x; Path=/; HttpOnly';
  const token = extractSessionTokenFromSetCookie([rawCookie]);
  assert.ok(token);
  assert.equal(normalizeManualToken(token), 'user_01%3A%3AeyJhbGciOiJIUzI1NiJ9.e30.x');

  assert.equal(isCloudflareChallenge('<title>Just a moment...</title>'), true);
  assert.equal(isCloudflareChallenge('<html>Sign in</html>'), false);

  const body = buildMultipartBody({ email: 'a@b.com', code: '123456' }, '----BOUND');
  assert.match(body, /name="email"\r\n\r\na@b.com\r\n/);
  assert.match(body, /name="code"\r\n\r\n123456\r\n/);
  assert.match(body, /----BOUND--/);

  const state = buildAuthKitState('nonce-test');
  assert.match(state, /returnTo/);
  assert.match(decodeURIComponent(decodeURIComponent(state)), /nonce-test/);
});

test('wecom expiring notify: filter and body', async () => {
  const {
    buildExpiringNotifyText,
    daysUntilReset,
    formatResetCountdown,
    isExpiringSwitchableMember,
    msUntilNextLocalTime,
    resolveWecomWebhookUrl,
  } = await import('../src/notify.js');

  assert.equal(
    resolveWecomWebhookUrl('5b0e5d10-f9c3-47bd-ac21-f41c8c002aea'),
    'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=5b0e5d10-f9c3-47bd-ac21-f41c8c002aea',
  );
  assert.equal(
    resolveWecomWebhookUrl('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc'),
    'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc',
  );

  const now = Date.parse('2026-10-14T08:00:00+08:00');
  const resetSoon = new Date(now + 3 * 86400000).toISOString();
  const ok = {
    id: '1',
    displayName: 'expiring-ok',
    totalPercentUsed: 40,
    lastSnapshot: { window: { resetIso: resetSoon }, meters: { totalPercentUsed: 40 } },
  };
  const full = {
    id: '2',
    displayName: 'used-up',
    totalPercentUsed: 100,
    lastSnapshot: { window: { resetIso: resetSoon }, meters: { totalPercentUsed: 100 } },
  };
  const far = {
    id: '3',
    displayName: 'far-reset',
    totalPercentUsed: 20,
    lastSnapshot: {
      window: { resetIso: new Date(now + 30 * 86400000).toISOString() },
      meters: { totalPercentUsed: 20 },
    },
  };
  assert.equal(daysUntilReset(resetSoon, now), 3);
  assert.equal(
    formatResetCountdown(new Date(now + 1 * 86400000 + 5 * 3600000).toISOString(), now),
    '1 天 5 小时后重置',
  );
  assert.equal(formatResetCountdown(new Date(now + 5 * 3600000).toISOString(), now), '5 小时后重置');
  assert.equal(isExpiringSwitchableMember(ok, now), true);
  assert.equal(isExpiringSwitchableMember(full, now), false);
  assert.equal(isExpiringSwitchableMember(far, now), false);

  const free = {
    id: 'free',
    planName: 'Free',
    membershipType: 'free',
    totalPercentUsed: 0,
    lastSnapshot: {
      plan: { planName: 'Free', membershipType: 'free' },
      window: { resetIso: new Date(now + 10 * 86400000).toISOString() },
      meters: { totalPercentUsed: 0 },
    },
  };
  assert.equal(isExpiringSwitchableMember(free, now), false);

  // 已用 82% 但周期只剩两天，按工作日节奏仍是「充足」，应进入推荐
  const heavyOkNow = Date.parse('2026-10-21T09:30:00+08:00');
  const heavyOk = {
    id: 'heavy-ok',
    planName: 'Pro',
    lastSnapshot: {
      meters: { totalPercentUsed: 82.3 },
      window: {
        startIso: '2026-09-23T07:33:16.000Z',
        endIso: '2026-10-23T07:33:16.000Z',
        resetIso: '2026-10-23T07:33:16.000Z',
      },
    },
  };
  assert.equal(isExpiringSwitchableMember(heavyOk, heavyOkNow), true);

  const xaiOk = {
    id: 'xai-1',
    displayName: 'xai-expiring',
    totalPercentUsed: 30,
    lastSnapshot: {
      plan: { planName: 'Premium', includedUsagePeriod: 'INCLUDED_USAGE_PERIOD_WEEKLY' },
      window: { resetIso: resetSoon },
      meters: { totalPercentUsed: 30 },
    },
  };
  const built = buildExpiringNotifyText({
    members: [ok, full, far, free, xaiOk],
    panelUrl: 'http://192.168.1.1:3780/',
    nowMs: now,
  });
  assert.equal(built.count, 2);
  assert.doesNotMatch(built.text, /expiring-ok/);
  assert.doesNotMatch(built.text, /剩余 100%/);
  assert.match(built.text, /\*\*Grok Build订阅\*\*/);
  assert.match(built.text, /<font color="info">60%<\/font>/);
  assert.match(built.text, /\*\*XAI统一订阅\*\*/);
  assert.match(built.text, /<font color="info">70%<\/font>/);
  assert.match(built.text, /\[打开看板\]\(http:\/\/192\.168\.1\.1:3780\)/);
  assert.match(built.text, /# Grok Build Team Usage/);
  assert.match(built.text, /## 可使用账号 <font color="info">2<\/font>/);
  assert.match(built.text, /<font color="comment">切换后按需使用额度和模型。<\/font>/);
  assert.equal(built.tokenCount, 0);
  assert.doesNotMatch(built.text, /需要换票据/);

  const tokenBuilt = buildExpiringNotifyText({
    members: [
      { id: 't1', displayName: '张三', tokenExpiresAt: new Date(now + 86400000).toISOString() },
      { id: 't2', email: 'li@x.com', tokenExpiresAt: new Date(now - 1000).toISOString() },
      { id: 't3', tokenExpiresAt: new Date(now + 10 * 86400000).toISOString() },
      { id: 't4', skipExpiring: true, tokenExpiresAt: new Date(now).toISOString() },
      { id: 't7', archived: true, displayName: '已归档', tokenExpiresAt: new Date(now).toISOString() },
      { id: 't5' },
      {
        id: 't6',
        displayName: '王五',
        tokenExpiresAt: new Date(now + 50 * 86400000).toISOString(),
        lastError: '会话已失效，需重新登录',
      },
    ],
    nowMs: now,
  });
  assert.equal(tokenBuilt.count, 0);
  assert.equal(tokenBuilt.tokenCount, 3);
  assert.match(tokenBuilt.text, /## 需要换票据 <font color="warning">3<\/font>/);
  assert.match(tokenBuilt.text, /票据 3 天内过期、已过期或被吊销/);
  assert.match(tokenBuilt.text, /> 张三 · <font color="warning">即将过期<\/font>/);
  assert.match(tokenBuilt.text, /> li@x\.com · <font color="warning">已过期<\/font>/);
  assert.match(tokenBuilt.text, /> 王五 · <font color="warning">已过期<\/font>/);
  assert.match(tokenBuilt.text, /<font color="comment">当前暂无符合条件的可使用账号。<\/font>/);
  assert.doesNotMatch(tokenBuilt.text, /t3|t4|已归档/);

  const delay = msUntilNextLocalTime(9, 30, Date.parse('2026-10-14T08:00:00'));
  assert.ok(delay > 0 && delay < 2 * 3600 * 1000);
});

test('使用审批企微文案：@用户名，批准拒绝同步申请人', async () => {
  const { buildSwitchApprovalNotifyText, switchApprovalNotifyMentions } = await import('../src/notify.js');
  const users = [
    { username: 'Owner', role: 'user' },
    { username: 'admin', role: 'admin' },
    { username: 'gone', role: 'admin', disabled: true },
    { username: 'chenyao', role: 'user', alias: '陈瑶' },
  ];
  assert.deepEqual(switchApprovalNotifyMentions('request', { member: { addedBy: 'owner' } }, users), ['Owner']);
  assert.deepEqual(switchApprovalNotifyMentions('request', { member: { addedBy: 'missing' } }, users), ['admin']);
  assert.deepEqual(switchApprovalNotifyMentions('approved', { requester: 'ChenYao' }, users), ['chenyao']);

  const request = buildSwitchApprovalNotifyText({
    kind: 'request',
    requester: 'chenyao',
    requesterLabel: '陈瑶',
    owner: 'allengao',
    account: 'gaoshan960212@gmail.com',
    panelUrl: 'http://192.168.1.1:3780/',
  });
  assert.equal(
    request,
    [
      '# 账号使用申请',
      '',
      '<@allengao>',
      '',
      '> 陈瑶 申请使用 <@allengao> 添加的 gaoshan960212@gmail.com 账号',
      '> 请到看板批准或拒绝。申请 24 小时内有效。',
      '',
      '[打开看板](http://192.168.1.1:3780)',
    ].join('\n'),
  );
  assert.doesNotMatch(request, /使用审批|@allengao[^>]|申请使用 高山|看板：/);

  const approved = buildSwitchApprovalNotifyText({
    kind: 'approved',
    requester: 'chenyao',
    owner: 'allengao',
    account: 'gaoshan960212@gmail.com',
  });
  assert.equal(
    approved,
    [
      '# 账号使用申请',
      '',
      '<@chenyao>',
      '',
      '> 你申请使用 <@allengao> 添加的 gaoshan960212@gmail.com 账号已通过',
      '> 24 小时内可在看板使用一次。',
    ].join('\n'),
  );

  const rejected = buildSwitchApprovalNotifyText({
    kind: 'rejected',
    requester: 'chenyao',
    mentions: ['admin'],
    account: 'gaoshan960212@gmail.com',
  });
  assert.equal(
    rejected,
    ['# 账号使用申请', '', '<@chenyao>', '', '> 你申请使用 管理员维护的 gaoshan960212@gmail.com 账号未通过'].join('\n'),
  );
});

test('刷新退避：Retry-After / 鉴权 / 指数倍增', async () => {
  const { nextRefreshBackoffMs, isRefreshHeld } = await import('../src/refresh-due.js');
  assert.equal(nextRefreshBackoffMs(1, { auth: true }), 60 * 60 * 1000);
  assert.equal(nextRefreshBackoffMs(1, { retryAfterMs: 120000 }), 120000);
  assert.equal(nextRefreshBackoffMs(1, { retryAfterMs: 999999999 }), 60 * 60 * 1000);
  assert.equal(nextRefreshBackoffMs(1), 5 * 60 * 1000);
  assert.equal(nextRefreshBackoffMs(2), 10 * 60 * 1000);
  assert.equal(nextRefreshBackoffMs(8), 60 * 60 * 1000);
  const now = 1_000_000;
  assert.equal(isRefreshHeld({ untilMs: now + 1000 }, now), true);
  assert.equal(isRefreshHeld({ untilMs: now - 1 }, now), false);
  assert.equal(isRefreshHeld(null, now), false);
});

test('isMemberDue：同步周期与重置后补偿', async () => {
  const { isMemberDue } = await import('../src/refresh-due.js');

  const intervalSec = 600;
  const now = Date.parse('2026-11-10T09:27:00+08:00');
  const resetIso = '2026-11-10T09:23:38+08:00';
  const resetMs = Date.parse(resetIso);

  // 从未同步 → 到期
  assert.equal(isMemberDue({}, intervalSec, now), true);

  // 周期未到
  assert.equal(
    isMemberDue(
      {
        lastSyncedAt: new Date(now - 60 * 1000).toISOString(),
        lastSnapshot: {
          window: { resetIso: new Date(now + 5 * 86400000).toISOString() },
        },
      },
      intervalSec,
      now,
    ),
    false,
  );

  // 周期已到
  assert.equal(
    isMemberDue(
      {
        lastSyncedAt: new Date(now - intervalSec * 1000).toISOString(),
        lastSnapshot: {
          window: { resetIso: new Date(now + 5 * 86400000).toISOString() },
        },
      },
      intervalSec,
      now,
    ),
    true,
  );

  // 重置已过、上次同步仍早于重置 → 补偿刷
  assert.equal(
    isMemberDue(
      {
        lastSyncedAt: new Date(resetMs - 8 * 60 * 1000).toISOString(),
        lastSnapshot: { window: { resetIso } },
      },
      intervalSec,
      now,
    ),
    true,
  );

  // 重置后已刷过 → 走常规周期
  assert.equal(
    isMemberDue(
      {
        lastSyncedAt: new Date(resetMs + 30 * 1000).toISOString(),
        lastSnapshot: { window: { resetIso } },
      },
      intervalSec,
      now,
    ),
    false,
  );

  // 重置前不再提前刷（即使很近）
  const nearReset = resetMs - 5 * 60 * 1000;
  assert.equal(
    isMemberDue(
      {
        lastSyncedAt: new Date(nearReset - 2 * 60 * 1000).toISOString(),
        lastSnapshot: { window: { resetIso } },
      },
      intervalSec,
      nearReset,
    ),
    false,
  );
});

test('上个账单周期：窗口、收尾使用率留存与按模型汇总', async () => {
  const {
    carryCycleHistory,
    previousCycleFinalPercents,
    previousCycleWindow,
    summarizeCycleEvents,
  } = await import('../src/billing-cycle.js');

  const cur = { window: { startIso: '2026-10-18T08:43:00.000Z', endIso: '2026-11-18T08:43:00.000Z' } };
  const win = previousCycleWindow(cur);
  assert.equal(new Date(win.startMs).toISOString(), '2026-09-18T08:43:00.000Z');
  assert.equal(new Date(win.endMs).toISOString(), '2026-10-18T08:43:00.000Z');
  assert.equal(previousCycleWindow({}), null);

  const weeklySnap = {
    plan: { includedUsagePeriod: 'INCLUDED_USAGE_PERIOD_WEEKLY' },
    window: {
      startIso: '2026-11-02T05:10:36.797Z',
      endIso: '2026-11-09T05:10:36.797Z',
    },
  };
  const weeklyWin = previousCycleWindow(weeklySnap);
  assert.equal(new Date(weeklyWin.startMs).toISOString(), '2026-10-26T05:10:36.797Z');
  assert.equal(new Date(weeklyWin.endMs).toISOString(), '2026-11-02T05:10:36.797Z');

  const { cycleKindFromSnapshot } = await import('../src/billing-cycle.js');
  assert.equal(cycleKindFromSnapshot(weeklySnap), 'weekly');
  assert.equal(cycleKindFromSnapshot(cur), 'monthly');

  const prev = {
    window: { startIso: '2026-09-18T08:43:00.000Z', endIso: '2026-10-18T08:43:00.000Z' },
    meters: { totalPercentUsed: 97.5, autoPercentUsed: 80, apiPercentUsed: 99 },
    syncedAt: '2026-10-18T08:30:00.000Z',
  };
  const same = carryCycleHistory(prev, { window: { ...prev.window } });
  assert.deepEqual(same.cycleHistory, []);
  const next = carryCycleHistory(prev, { ...cur });
  assert.deepEqual(next.cycleHistory, []);
  const kept = carryCycleHistory(
    {
      plan: {
        subscriptionCycleStart: '2026-12-12T05:21:15.801Z',
        subscriptionCycleEnd: '2027-01-12T05:21:15.801Z',
      },
    },
    { plan: { planName: 'Premium' } },
  );
  assert.equal(kept.plan.subscriptionCycleStart, '2026-12-12T05:21:15.801Z');
  assert.equal(kept.plan.subscriptionCycleEnd, '2027-01-12T05:21:15.801Z');

  const exact = previousCycleFinalPercents(
    {
      lastSnapshot: next,
      prevCycleSummary: {
        startIso: prev.window.startIso,
        endIso: prev.window.endIso,
        total: 97.5,
        auto: 80,
        api: 99,
        closedAt: prev.syncedAt,
      },
    },
    win,
  );
  assert.equal(exact.approximate, false);
  assert.equal(exact.api, 99);
  const approx = previousCycleFinalPercents(
    {
      lastSnapshot: cur,
      usagePercentHistory: [
        { date: '2026-10-16', total: 90, auto: 70, api: 95 },
        { date: '2026-10-17', total: 96, auto: 79, api: 98 },
        { date: '2026-10-18', total: 2, auto: 1, api: 3 },
      ],
    },
    win,
  );
  assert.equal(approx.approximate, true);
  assert.equal(approx.total, 96);

  const t = Date.parse('2026-10-01T04:00:00Z');
  const s = summarizeCycleEvents([
    {
      timestamp: t,
      model: 'auto',
      kind: 'USAGE_EVENT_KIND_INCLUDED',
      inputTokens: 100,
      outputTokens: 0,
      tokenCents: 10,
      chargedCents: 10,
    },
    {
      timestamp: t,
      model: 'claude-4.5-sonnet',
      kind: 'USAGE_EVENT_KIND_USAGE_BASED',
      inputTokens: 300,
      outputTokens: 0,
      chargedCents: 30,
    },
    {
      timestamp: t + 1000,
      model: 'claude-4.5-sonnet',
      kind: 'USAGE_EVENT_KIND_INCLUDED',
      inputTokens: 600,
      outputTokens: 0,
      tokenCents: 60,
    },
  ]);
  assert.equal(s.totals.requests, 3);
  assert.equal(s.totals.totalTokens, 1000);
  // dollars = 用量价值（含 Included）；billedDollars = 仅 USAGE_BASED
  assert.equal(s.totals.dollars, 1.0);
  assert.equal(s.totals.billedDollars, 0.3);
  assert.equal(s.models[0].model, 'claude-4.5-sonnet');
  assert.equal(s.models[0].tokenShare, 90);
  assert.equal(s.groups.cursor.requests, 1);
  assert.equal(s.groups.other.tokenShare, 90);
  assert.equal(s.daily.length, 1);
});

test('上个周期预加载判定与报表分周/月桶', async () => {
  const {
    hasCachedPrevCycle,
    isPrevCycleSettled,
    prevCycleNeedsPreload,
    PREV_CYCLE_SETTLE_MS,
  } = await import('../src/usage-events-sync.js');
  const { buildPreviousCycleReport } = await import('../src/prev-cycle-report.js');
  const { previousCycleWindow } = await import('../src/billing-cycle.js');

  const monthlySnap = {
    plan: { planName: 'Pro', includedUsagePeriod: 'INCLUDED_USAGE_PERIOD_MONTHLY' },
    window: { startIso: '2026-11-01T00:00:00.000Z', endIso: '2026-12-01T00:00:00.000Z' },
  };
  const weeklySnap = {
    plan: { planName: 'Ultra', includedUsagePeriod: 'INCLUDED_USAGE_PERIOD_WEEKLY' },
    window: { startIso: '2026-11-16T00:00:00.000Z', endIso: '2026-11-23T00:00:00.000Z' },
  };
  const monthlyWin = previousCycleWindow(monthlySnap);
  const weeklyWin = previousCycleWindow(weeklySnap);
  assert.ok(monthlyWin && weeklyWin);

  // 两边窗口都过收尾等待，才能把缺缓存算进 missing（而非 settling）
  const settledAt =
    Math.max(monthlyWin.endMs, weeklyWin.endMs) + PREV_CYCLE_SETTLE_MS + 1000;
  assert.equal(isPrevCycleSettled(monthlyWin, settledAt), true);
  assert.equal(isPrevCycleSettled(weeklyWin, settledAt), true);
  assert.equal(isPrevCycleSettled(monthlyWin, monthlyWin.endMs + 1000), false);

  const monthlyCached = {
    id: 'm1',
    cookieValue: 'user%3A%3Atok',
    displayName: '月订号',
    lastSnapshot: monthlySnap,
    prevCycleSummary: {
      startIso: new Date(monthlyWin.startMs).toISOString(),
      endIso: new Date(monthlyWin.endMs).toISOString(),
      cycleKind: 'monthly',
      totals: {
        requests: 10,
        totalTokens: 1000,
        inputTokens: 800,
        outputTokens: 200,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        dollars: 1.5,
        billedDollars: 1.5,
      },
      models: [{ model: 'gpt-5', totalTokens: 1000, requests: 10, dollars: 1.5 }],
      storedAt: new Date(settledAt).toISOString(),
    },
  };
  const weeklyMissing = {
    id: 'w1',
    cookieValue: 'user%3A%3Atok',
    displayName: '周订号',
    lastSnapshot: weeklySnap,
    prevCycleSummary: null,
  };
  assert.equal(hasCachedPrevCycle(monthlyCached, monthlyWin), true);
  assert.equal(prevCycleNeedsPreload(monthlyCached, settledAt), false);
  assert.equal(prevCycleNeedsPreload(weeklyMissing, settledAt), true);
  assert.equal(prevCycleNeedsPreload(weeklyMissing, weeklyWin.endMs + 1000), false);

  const report = buildPreviousCycleReport([monthlyCached, weeklyMissing], { nowMs: settledAt });
  assert.equal(report.monthly.cachedCount, 1);
  assert.equal(report.monthly.totals.totalTokens, 1000);
  assert.equal(report.weekly.accountCount, 1);
  assert.equal(report.weekly.cachedCount, 0);
  assert.equal(report.preload.cached, 1);
  assert.equal(report.preload.missing, 1);
  assert.equal(report.teamModels[0]?.model, 'gpt-5');
  assert.match(report.note, /周订/);
  assert.equal(report.cohorts.pro.accountCount, 1);
  assert.equal(report.cohorts.pro.cachedCount, 1);
  assert.equal(report.cohorts.pro.totals.dollars, 1.5);
  assert.equal(report.cohorts.xai.accountCount, 1);
  assert.equal(report.cohorts.xai.cachedCount, 0);
  assert.equal(report.accounts[0]?.detailHref?.includes('from='), true);
  assert.equal(report.accounts[0]?.detailHref?.includes('to='), true);

  // Free 账号不进报表
  const withFree = buildPreviousCycleReport(
    [
      monthlyCached,
      {
        id: 'f1',
        planName: 'Free',
        lastSnapshot: monthlySnap,
        prevCycleSummary: monthlyCached.prevCycleSummary,
      },
    ],
    { nowMs: settledAt },
  );
  assert.equal(withFree.accounts.every((a) => a.id !== 'f1'), true);
  assert.equal(withFree.monthly.accountCount, 1);
});

test('套餐档位：Pro+/Super 先于 Pro/Premium；Free 可识别', async () => {
  const { planTierRank, isFreePlan, formatPlanLabel } = await import('../public/shared.js');
  assert.equal(isFreePlan({ planName: 'Free' }), true);
  assert.equal(isFreePlan({ planName: 'hobby' }), true);
  assert.equal(isFreePlan({ planName: 'Pro' }), false);
  assert.ok(planTierRank('Pro+', null) < planTierRank('Pro', null));
  assert.ok(planTierRank('Super', null) < planTierRank('Premium', null));
  assert.ok(planTierRank('Ultra', null) < planTierRank('Pro+', null));
  assert.equal(formatPlanLabel('unified_ultra'), 'Ultra');
});

test('额度百分比：缺测保持空；XAI 周池 Grok Build% 跟 Total%', async () => {
  const { percentsFromSnapshot } = await import('../src/usage-percent-history.js');
  assert.deepEqual(
    percentsFromSnapshot({
      meters: { totalPercentUsed: 12, autoPercentUsed: null, apiPercentUsed: null },
    }),
    { total: 12, auto: null, api: null },
  );
  assert.deepEqual(
    percentsFromSnapshot({
      plan: { isMerged: true, includedUsagePeriod: 'INCLUDED_USAGE_PERIOD_WEEKLY' },
      meters: { totalPercentUsed: 38.1, autoPercentUsed: null, apiPercentUsed: null },
    }),
    { total: 38.1, auto: 38.1, api: null },
  );
});

test('各订阅周期用量：收尾%与用完日；跨重置不误判超速', async () => {
  const { buildMemberCycleUsageRows } = await import('../src/billing-cycle.js');
  const { exhaustionFromPercentDays } = await import('../public/shared.js');

  // 窗内先涨到 100% 再回落：只认最后一段 → 未用完
  const cross = exhaustionFromPercentDays(
    [
      { date: '2026-11-01', total: 40 },
      { date: '2026-11-06', total: 100 },
      { date: '2026-11-07', total: 5 },
      { date: '2026-11-20', total: 34 },
    ],
    '2026-11-01',
    34,
  );
  assert.equal(cross.exhaustedDate, null);
  assert.equal(cross.peakTotal, 34);

  const member = {
    usagePercentHistory: [
      { date: '2026-10-02', total: 40 },
      { date: '2026-10-05', total: 100 },
      { date: '2026-10-10', total: 100 },
      { date: '2026-11-03', total: 20 },
    ],
    lastSnapshot: {
      window: { startIso: '2026-11-01T00:00:00.000Z', endIso: '2026-12-01T00:00:00.000Z' },
      plan: { planName: 'Premium', membershipType: 'premium' },
      meters: { totalPercentUsed: 20, autoPercentUsed: 10, apiPercentUsed: 5 },
      cycleHistory: [
        {
          startIso: '2026-10-01T00:00:00.000Z',
          endIso: '2026-11-01T00:00:00.000Z',
          cycleKind: 'monthly',
          planName: 'Pro',
          total: 100,
          auto: 90,
          api: 80,
          closedAt: '2026-11-01T00:00:00.000Z',
        },
      ],
    },
  };
  const rows = buildMemberCycleUsageRows(member);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].current, true);
  assert.equal(rows[0].planName, 'Premium');
  assert.equal(rows[1].planName, 'Pro');
  assert.equal(rows[1].exhaustedDate, '2026-10-05');
  assert.equal(rows[1].daysToExhaust, 5);
});

test('上个周期分群：Pro / Pro+ / XAI；用量价值与按量花费拆分', async () => {
  const { buildPreviousCycleReport, prevCycleCohortOf } = await import('../src/prev-cycle-report.js');
  const { summarizeCycleEvents } = await import('../src/billing-cycle.js');

  assert.equal(prevCycleCohortOf({ cycleKind: 'weekly', planName: 'Ultra' }), 'xai');
  assert.equal(prevCycleCohortOf({ cycleKind: 'monthly', planName: 'Pro' }), 'pro');
  assert.equal(prevCycleCohortOf({ cycleKind: 'monthly', planName: 'Pro+' }), 'pro_plus');
  assert.equal(prevCycleCohortOf({ cycleKind: 'monthly', membershipType: 'pro_plus' }), 'pro_plus');

  const included = {
    model: 'auto',
    kind: 'USAGE_EVENT_KIND_INCLUDED',
    kindLabel: 'Included',
    chargedCents: 120,
    tokenCents: 120,
    inputTokens: 100,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    timestamp: Date.now(),
  };
  const onDemand = {
    model: 'gpt-5',
    kind: 'USAGE_EVENT_KIND_USAGE_BASED',
    kindLabel: 'On-Demand',
    chargedCents: 50,
    tokenCents: 50,
    inputTokens: 40,
    outputTokens: 10,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    timestamp: Date.now(),
  };
  const sum = summarizeCycleEvents([included, onDemand]);
  // 用量价值含套餐内；按量花费仅 USAGE_BASED
  assert.equal(sum.totals.dollars, 1.7);
  assert.equal(sum.totals.billedDollars, 0.5);

  const proOnly = summarizeCycleEvents([included]);
  assert.equal(proOnly.totals.dollars, 1.2);
  assert.equal(proOnly.totals.billedDollars, 0);

  const now = Date.now();
  const report = buildPreviousCycleReport(
    [
      {
        id: 'p1',
        displayName: 'Pro甲',
        planName: 'Pro',
        lastSnapshot: {
          plan: { planName: 'Pro', includedUsagePeriod: 'INCLUDED_USAGE_PERIOD_MONTHLY' },
          window: { startIso: '2026-11-01T00:00:00.000Z', endIso: '2026-12-01T00:00:00.000Z' },
        },
        prevCycleSummary: {
          startIso: '2026-10-01T00:00:00.000Z',
          endIso: '2026-11-01T00:00:00.000Z',
          cycleKind: 'monthly',
          totals: { ...proOnly.totals },
          models: [],
          storedAt: new Date(now).toISOString(),
        },
      },
      {
        id: 'pp1',
        displayName: 'Pro+乙',
        planName: 'Pro+',
        lastSnapshot: {
          plan: { planName: 'Pro+', includedUsagePeriod: 'INCLUDED_USAGE_PERIOD_MONTHLY' },
          window: { startIso: '2026-11-01T00:00:00.000Z', endIso: '2026-12-01T00:00:00.000Z' },
        },
        prevCycleSummary: {
          startIso: '2026-10-01T00:00:00.000Z',
          endIso: '2026-11-01T00:00:00.000Z',
          cycleKind: 'monthly',
          totals: { ...sum.totals },
          models: [],
          storedAt: new Date(now).toISOString(),
        },
      },
    ],
    { nowMs: now },
  );
  assert.equal(report.cohorts.pro.totals.dollars, 1.2);
  assert.equal(report.cohorts.pro.totals.billedDollars, 0);
  assert.equal(report.cohorts.pro_plus.totals.dollars, 1.7);
  assert.equal(report.cohorts.pro_plus.totals.billedDollars, 0.5);
});

test('上报报表：按日拆 IDE/Hook，并统计时段频率', async () => {
  const { buildPresenceReport } = await import('../src/presence-report.js');
  const nowMs = new Date(2026, 11, 24, 15, 30, 0).getTime();
  const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute, 0).toISOString();
  const report = buildPresenceReport(
    [
      { createdAt: at(24, 9), pluginBuild: '0.2.58', operatorUsername: 'alice', ok: true },
      { createdAt: at(24, 9, 10), pluginBuild: 'cursor-hook', operatorUsername: 'alice', ok: true },
      { createdAt: at(24, 10), pluginBuild: 'cursor-hook', operatorUsername: 'bob', ok: false },
      { createdAt: at(23, 9), pluginBuild: '0.2.57', operatorUsername: 'alice', ok: true },
      { createdAt: at(23, 21), pluginBuild: 'cursor-hook', operatorUsername: 'bob', ok: true },
      { createdAt: at(16, 9), pluginBuild: '0.2.51', operatorUsername: 'alice', ok: true },
      { createdAt: 'bad', pluginBuild: 'cursor-hook', operatorUsername: 'bob', ok: true },
    ],
    { nowMs, days: 7, retainedMax: 3000 },
  );
  assert.equal(report.today.ide, 1);
  assert.equal(report.today.hook, 2);
  assert.equal(report.today.hookFail, 1);
  assert.equal(report.yesterday.ide, 1);
  assert.equal(report.yesterday.hook, 1);
  assert.equal(report.window.ide, 2);
  assert.equal(report.window.hook, 3);
  assert.equal(report.daily.length, 7);
  assert.equal(report.daily[0].date, '2026-12-18');
  assert.equal(report.daily.at(-1).date, '2026-12-24');
  assert.equal(report.hourly[9].ide, 2);
  assert.equal(report.hourly[9].hook, 1);
  assert.equal(report.hourly[9].idePerDay, 0.3);
  assert.equal(report.hourly[10].hook, 1);
  assert.equal(report.todayHourly[9].ide, 1);
  assert.equal(report.todayHourly[9].hook, 1);
  assert.equal(report.peakHour, 9);
  assert.equal(report.users.find((u) => u.username === 'alice')?.todayIde, 1);
  assert.equal(report.users.find((u) => u.username === 'alice')?.windowHook, 1);
  assert.equal(report.truncated, false);
  assert.equal(report.retained, 6);
  // 15:30 时 9–15 点已过观察窗；样例只在 9/10/21 点有数，工作日白天其余整点 IDE 为 0 算异常
  assert.equal(report.todayHourly[11].ideZeroAnomaly, true);
  assert.equal(report.todayHourly[8].hookZeroAnomaly, false);

  const missing = buildPresenceReport(
    [
      { createdAt: at(24, 11), pluginBuild: '0.2.58', operatorUsername: 'jane', hostname: 'PC-J', ok: true },
      { createdAt: at(24, 11, 5), pluginBuild: 'cursor-hook', operatorUsername: 'bob', hostname: 'PC-B', ok: true },
    ],
    {
      nowMs,
      days: 7,
      retainedMax: 3000,
      plugins: {
        jane: { online: true, hostname: 'PC-J' },
        bob: { online: true, hostname: 'PC-B' },
        iris: { online: true, hostname: 'PC-I' },
      },
    },
  );
  assert.equal(missing.users.find((u) => u.username === 'jane')?.anomaly, 'hook_missing');
  assert.equal(missing.users.find((u) => u.username === 'bob')?.anomaly, 'ide_missing');
  assert.equal(missing.users.find((u) => u.username === 'iris')?.anomaly, 'online_silent');
  assert.ok(missing.anomalyCount >= 3);

  const truncated = buildPresenceReport(
    [{ createdAt: at(24, 9), pluginBuild: 'cursor-hook', operatorUsername: 'alice', ok: true }],
    { nowMs, days: 7, retainedMax: 1 },
  );
  assert.equal(truncated.truncated, true);

  const verified = buildPresenceReport(
    [{ createdAt: at(24, 11), pluginBuild: '0.2.59', operatorUsername: 'jane', hostname: 'PC-J', ok: true }],
    {
      nowMs,
      days: 7,
      plugins: {
        jane: {
          online: true,
          hostname: 'PC-J',
          hookVerify: { at: at(24, 11), ok: false, reason: 'hooks_unregistered', detail: '未挂上' },
        },
      },
    },
  );
  assert.equal(verified.users.find((u) => u.username === 'jane')?.hookVerify?.reason, 'hooks_unregistered');
  assert.equal(verified.hosts.find((h) => h.hostname === 'PC-J')?.hookVerify?.ok, false);
});

test('Hook 自检结论清洗，以及 hooks.json 未挂上能被看出来', async () => {
  const { cleanHookVerify } = await import('../src/hook-verify.js');
  assert.equal(cleanHookVerify({}), null);
  assert.equal(cleanHookVerify({ ok: true, reason: 'script_ok', detail: 'node=22\nfoo' })?.detail, 'node=22 foo');
  assert.equal(cleanHookVerify({ ok: 'yes', reason: 'script_ok' })?.ok, false);
  assert.equal(cleanHookVerify({ ok: false, reason: 'no_token', source: 'hook' })?.source, 'hook');
  assert.equal(cleanHookVerify({ ok: true, reason: 'script_ok', source: 'ide' })?.source, 'ide');
  assert.equal(cleanHookVerify({ ok: false, reason: 'no_token', source: 'other' })?.source, null);

  const { hookErrorReportDue } = await import('../extension/cursor-plugin/hooks/ctu-hook-report.mjs');
  const now = Date.parse('2026-12-25T10:00:00.000Z');
  assert.equal(hookErrorReportDue('no_token', '', ''), true);
  assert.equal(hookErrorReportDue('no_token', 'http_fail', '2026-12-25T09:59:00.000Z', now), true);
  assert.equal(hookErrorReportDue('no_token', 'no_token', '2026-12-25T09:55:00.000Z', now), false);
  assert.equal(hookErrorReportDue('no_token', 'no_token', '2026-12-25T09:49:00.000Z', now), true);

  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { inspectPresenceUserHooks, presenceHookDir, syncPresenceUserHooks, userHooksFile } =
    await import('../extension/presence-user-hooks.mjs');
  const home = mkdtempSync(path.join(tmpdir(), 'ctu-hook-inspect-'));
  const ext = path.join(home, 'ext');
  mkdirSync(path.join(ext, 'cursor-plugin', 'hooks'), { recursive: true });
  writeFileSync(path.join(ext, 'cursor-plugin', 'hooks', 'ctu-hook-report.mjs'), 'x');
  writeFileSync(path.join(ext, 'cursor-plugin', 'hooks', 'run-report.sh'), '#!/bin/sh\n');
  writeFileSync(path.join(ext, 'cursor-plugin', 'hooks', 'run-report.cmd'), '@echo off\n');
  writeFileSync(path.join(ext, 'presence-skip.mjs'), '');
  writeFileSync(path.join(ext, 'ctu-file-log.mjs'), '');
  writeFileSync(path.join(ext, 'presence-hooks-config.mjs'), '');
  writeFileSync(path.join(ext, 'presence-user-hooks.mjs'), '');
  try {
    const missing = inspectPresenceUserHooks({ home, platform: 'darwin' });
    assert.equal(missing.registered, false);
    assert.ok(missing.missingFiles.includes('ctu-hook-report.mjs'));
    syncPresenceUserHooks(ext, { home, platform: 'darwin' });
    const ok = inspectPresenceUserHooks({ home, platform: 'darwin' });
    assert.equal(ok.registered, true);
    assert.deepEqual(ok.missingFiles, []);
    writeFileSync(userHooksFile(home), JSON.stringify({ version: 1, hooks: {} }));
    const gone = inspectPresenceUserHooks({ home, platform: 'darwin' });
    assert.equal(gone.registered, false);
    assert.equal(gone.missingFiles.length, 0);
    assert.ok(presenceHookDir(home).includes('ctu-presence'));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('订阅报表：快照价签、公开标价、周期均用量与每美元 Tokens', async () => {
  const {
    parsePlanPriceUsd,
    monthlyUsdForMember,
    buildSubscriptionReport,
  } = await import('../src/subscription-report.js');

  assert.equal(parsePlanPriceUsd('$20/mo'), 20);
  assert.equal(parsePlanPriceUsd('Free'), 0);
  assert.equal(parsePlanPriceUsd('$300/yr'), 25);
  assert.equal(monthlyUsdForMember({ lastSnapshot: { plan: { price: '$60/mo' } } }), 60);
  assert.equal(
    monthlyUsdForMember({ planName: 'Premium', membershipType: 'premium', lastSnapshot: { plan: {} } }),
    30,
  );

  const report = buildSubscriptionReport(
    [
      {
        id: 'pro1',
        planName: 'Pro',
        membershipType: 'pro',
        lastSnapshot: {
          plan: { planName: 'Pro', price: '$20/mo', includedUsagePeriod: 'INCLUDED_USAGE_PERIOD_MONTHLY' },
          window: { startIso: '2026-12-01T00:00:00.000Z', endIso: '2027-01-01T00:00:00.000Z' },
        },
        activeUsers: [{ username: 'alice', label: '爱丽丝' }],
      },
      {
        id: 'prem1',
        planName: 'Premium',
        membershipType: 'premium',
        lastSnapshot: {
          plan: { planName: 'Premium', membershipType: 'premium', includedUsagePeriod: 'INCLUDED_USAGE_PERIOD_WEEKLY' },
          window: { startIso: '2026-12-15T00:00:00.000Z', endIso: '2026-12-22T00:00:00.000Z' },
        },
        activeUsers: [{ username: 'alice', label: '爱丽丝' }, { username: 'bob', label: '鲍勃' }],
      },
      {
        id: 'free1',
        planName: 'Free',
        membershipType: 'free',
        lastSnapshot: { plan: { planName: 'Free', price: 'Free' } },
        activeUsers: [{ username: 'carol', label: '卡萝' }],
      },
    ],
    {
      pro1: [
        {
          status: 'closed',
          cycleKind: 'monthly',
          totalPct: 100,
          totals: { totalTokens: 800_000_000, requests: 1000, dollars: 480 },
        },
      ],
      prem1: [
        {
          status: 'closed',
          cycleKind: 'weekly',
          totalPct: 100,
          totals: { totalTokens: 350_000_000, requests: 3500, dollars: 0 },
        },
        {
          status: 'closed',
          cycleKind: 'monthly',
          totalPct: 0,
          totals: { totalTokens: 999, requests: 1, dollars: 0 },
        },
      ],
    },
  );

  assert.equal(report.activeUserCount, 2);
  assert.equal(report.monthSubscriptionUsd, 50);
  const pro = report.plans.find((p) => p.plan === 'Pro');
  const prem = report.plans.find((p) => p.plan === 'Premium');
  assert.equal(pro.avgCycleTokens, 800_000_000);
  assert.equal(pro.tokensPerUsd, Math.round(800_000_000 / 20));
  assert.equal(prem.avgCycleTokens, 350_000_000);
  assert.ok(prem.monthlyTokens > prem.avgCycleTokens);
  assert.equal(report.plans.some((p) => p.plan === 'Free'), false);
});

test('上个账单周期：拉全后落库，同周期再进不请求 Cursor；刚结束不落库', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-prev-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 't.sqlite');
  const realFetch = globalThis.fetch;
  try {
    await loadAppConfig();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    const store = await import('../src/store.js');
    await store.initStore();
    const { loadPreviousCycle } = await import('../src/usage-events-sync.js');

    const added = await store.addMember({
      displayName: '甲',
      sessionToken: buildCookieValue('user_prev', 'h.eyJzdWIiOiJhdXRoMHx1c2VyX3ByZXYifQ.s'),
    });
    const lastSnapshot = { window: { startIso: '2026-10-18T08:43:00.000Z' } };
    const cycleEnd = Date.parse(lastSnapshot.window.startIso);
    const load = async (nowMs) =>
      loadPreviousCycle({ ...(await store.getMemberInternal(added.id)), lastSnapshot }, { nowMs });

    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return new Response(
        JSON.stringify({
          usageEventsDisplay: [{ id: 'e1', timestamp: cycleEnd - 86400000, model: 'auto', tokenUsage: { inputTokens: 10 } }],
          totalUsageEventsCount: 1,
        }),
      );
    };

    const fresh = await load(cycleEnd + 10 * 60 * 1000);
    assert.equal(fresh.source, 'cursor');
    assert.equal((await store.getMemberInternal(added.id)).prevCycleSummary, null);

    const first = await load(cycleEnd + 2 * 3600 * 1000);
    assert.equal(first.source, 'cursor');
    assert.equal(first.totals.requests, 1);
    const callsAfterStore = calls;

    globalThis.fetch = async () => {
      throw new Error('不应再请求 Cursor');
    };
    const second = await load(cycleEnd + 3 * 3600 * 1000);
    assert.equal(calls, callsAfterStore);
    assert.equal(second.source, 'stored');
    assert.equal(second.totals.requests, 1);
    assert.ok(second.storedAt);
  } finally {
    globalThis.fetch = realFetch;
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    if (prevDriver === undefined) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

test('详情周期：缺 closed 时用真实 prevCycleSummary；不推算上个窗', async () => {
  const { resolveDetailBillingCycles, viewRowFromPrevSummary } = await import(
    '../src/member-billing-cycles.js'
  );
  const summary = {
    startIso: '2026-10-10T01:55:53.000Z',
    endIso: '2026-11-10T01:55:53.000Z',
    cycleKind: 'monthly',
    planName: 'Pro+',
    total: 100,
    auto: 99,
    api: 80,
    storedAt: '2026-11-10T02:00:00.000Z',
  };
  const fromSum = viewRowFromPrevSummary(summary);
  assert.equal(fromSum.current, false);
  assert.equal(fromSum.total, 100);

  const member = {
    id: 'm-detail',
    planName: 'Pro+',
    prevCycleSummary: summary,
    usagePercentHistory: [
      { date: '2026-10-15', total: 50 },
      { date: '2026-11-05', total: 100 },
    ],
    lastSnapshot: {
      window: {
        startIso: '2026-11-10T01:55:53.000Z',
        endIso: '2026-12-10T01:55:53.000Z',
        source: 'billing',
      },
      plan: { planName: 'Pro+', membershipType: 'pro_plus' },
      meters: { totalPercentUsed: 43 },
    },
  };
  // 表里只有 current：应仍能补出 previous
  const onlyCurrent = [
    {
      memberId: 'm-detail',
      startIso: member.lastSnapshot.window.startIso,
      endIso: member.lastSnapshot.window.endIso,
      cycleKind: 'monthly',
      planName: 'Pro+',
      membershipType: 'pro_plus',
      source: 'billing',
      status: 'current',
      totalPct: 43,
      autoPct: 44,
      apiPct: 6,
      peakTotal: 43,
      exhaustedDate: null,
      daysToExhaust: null,
      totals: null,
      models: null,
      closedAt: null,
      storedAt: '2026-11-23T00:00:00.000Z',
      updatedAt: '2026-11-23T00:00:00.000Z',
    },
  ];
  // closeBillingCycle 会打真实 store；无 init 时吞错仍返回展示行
  const resolved = await resolveDetailBillingCycles(member, onlyCurrent);
  assert.equal(resolved.current.startIso, member.lastSnapshot.window.startIso);
  assert.equal(resolved.previous.startIso, summary.startIso);
  assert.equal(resolved.previous.total, 100);
  assert.equal(resolved.previous.planName, 'Pro+');

  // 摘要只有事件、无%：应回落到按日历史，并补套餐
  const { previousCycleFinalPercents } = await import('../src/billing-cycle.js');
  const eventsOnly = {
    ...member,
    prevCycleSummary: {
      startIso: summary.startIso,
      endIso: summary.endIso,
      totals: { requests: 10, dollars: 1 },
      models: [],
      storedAt: summary.storedAt,
    },
  };
  const fp = previousCycleFinalPercents(eventsOnly, {
    startMs: Date.parse(summary.startIso),
    endMs: Date.parse(summary.endIso),
  });
  assert.equal(fp.approximate, true);
  assert.equal(fp.total, 100);
  const filled = await resolveDetailBillingCycles(eventsOnly, onlyCurrent);
  assert.equal(filled.previous.total, 100);
  assert.equal(filled.previous.planName, 'Pro+');
  assert.equal(filled.cycles.length, 2);

  // 新订阅只有本周期：不得按当前窗往前推一期
  const fresh = {
    id: 'm-new',
    createdAt: '2026-12-21T01:33:14.653Z',
    planName: 'Ultra',
    usagePercentHistory: [{ date: '2026-12-21', total: 0.6 }],
    lastSnapshot: {
      window: {
        startIso: '2026-12-21T01:31:05.023Z',
        endIso: '2026-12-28T01:31:05.023Z',
        source: 'billing',
      },
      plan: {
        planName: 'Ultra',
        membershipType: 'unified_ultra',
        includedUsagePeriod: 'INCLUDED_USAGE_PERIOD_WEEKLY',
      },
      meters: { totalPercentUsed: 0.6, autoPercentUsed: 0, apiPercentUsed: 0 },
    },
    prevCycleSummary: {
      startIso: '2026-12-14T01:31:05.023Z',
      endIso: '2026-12-21T01:31:05.023Z',
      cycleKind: 'weekly',
      planName: 'Ultra',
      total: null,
      totals: { requests: 0 },
    },
  };
  const onlyFresh = [
    {
      memberId: 'm-new',
      startIso: fresh.lastSnapshot.window.startIso,
      endIso: fresh.lastSnapshot.window.endIso,
      cycleKind: 'weekly',
      planName: 'Ultra',
      status: 'current',
      totalPct: 0.6,
      autoPct: 0,
      apiPct: 0,
      peakTotal: 0.6,
    },
    {
      memberId: 'm-new',
      startIso: '2026-12-14T01:31:05.023Z',
      endIso: '2026-12-21T01:31:05.023Z',
      cycleKind: 'weekly',
      planName: 'Ultra',
      status: 'closed',
      totalPct: null,
      peakTotal: 0.2,
    },
  ];
  const freshResolved = await resolveDetailBillingCycles(fresh, onlyFresh);
  assert.equal(freshResolved.previous, null);
  assert.equal(freshResolved.cycles.length, 1);
  assert.equal(freshResolved.cycles[0].current, true);

  // 入池前已结束、只有事件没有收尾%：不进各订阅周期表
  const joinedLate = {
    id: 'm-late',
    createdAt: '2026-12-23T03:31:04.828Z',
    usagePercentHistory: [{ date: '2026-12-23', total: 38.1, auto: 0, api: 0 }],
    lastSnapshot: {
      window: {
        startIso: '2026-12-19T05:21:40.505Z',
        endIso: '2026-12-26T05:21:40.505Z',
        source: 'billing',
      },
      plan: {
        planName: 'Premium',
        membershipType: 'premium',
        isMerged: true,
        includedUsagePeriod: 'INCLUDED_USAGE_PERIOD_WEEKLY',
      },
      meters: { totalPercentUsed: 38.1, autoPercentUsed: null, apiPercentUsed: null },
    },
  };
  const lateResolved = await resolveDetailBillingCycles(joinedLate, [
    {
      startIso: joinedLate.lastSnapshot.window.startIso,
      endIso: joinedLate.lastSnapshot.window.endIso,
      status: 'current',
      cycleKind: 'weekly',
      planName: 'Premium',
      totalPct: 38.1,
      autoPct: 0,
      apiPct: 0,
    },
    {
      startIso: '2026-12-12T05:21:40.505Z',
      endIso: '2026-12-19T05:21:40.505Z',
      status: 'closed',
      cycleKind: 'weekly',
      planName: 'Premium',
      totalPct: null,
      autoPct: null,
      apiPct: null,
      totals: { requests: 3924 },
    },
  ]);
  assert.equal(lateResolved.previous, null);
  assert.equal(lateResolved.cycles.length, 1);
  assert.equal(lateResolved.cycles[0].auto, 38.1);
  assert.equal(lateResolved.cycles[0].api, null);

  // 已落库的多期都要返回，不能只留最近一期
  const many = await resolveDetailBillingCycles(
    { id: 'm-many', usagePercentHistory: [] },
    [
      {
        startIso: '2026-12-15T00:00:00.000Z',
        endIso: '2026-12-22T00:00:00.000Z',
        status: 'current',
        cycleKind: 'weekly',
        totalPct: 10,
      },
      {
        startIso: '2026-12-08T00:00:00.000Z',
        endIso: '2026-12-15T00:00:00.000Z',
        status: 'closed',
        cycleKind: 'weekly',
        totalPct: 100,
      },
      {
        startIso: '2026-12-01T00:00:00.000Z',
        endIso: '2026-12-08T00:00:00.000Z',
        status: 'closed',
        cycleKind: 'weekly',
        totalPct: 90,
      },
    ],
  );
  assert.equal(many.cycles.length, 3);
  assert.equal(many.cycles[2].total, 90);
});

test('账单周期落库：假窗拒绝、换期双槽、list 最多取本+上', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const {
    buildBillingCycleRow,
    persistMemberBillingCycle,
    pickCurrentAndPrevious,
    billingCycleToViewRow,
  } = await import('../src/member-billing-cycles.js');
  const { isSyntheticBillingWindow } = await import('../public/shared.js');

  const fakeWin = {
    startIso: '2026-11-01T00:00:00.000+08:00',
    endIso: '2026-11-20T23:59:59.999+08:00',
    source: 'fallback',
  };
  assert.equal(isSyntheticBillingWindow(fakeWin), true);
  assert.equal(
    buildBillingCycleRow(
      'm1',
      { window: fakeWin, plan: { planName: 'Pro' }, meters: { totalPercentUsed: 50 } },
      [],
      'current',
    ),
    null,
  );

  const official = {
    startIso: '2026-10-18T08:43:00.000Z',
    endIso: '2026-11-18T08:43:00.000Z',
    source: 'billing',
  };
  assert.equal(isSyntheticBillingWindow(official), false);

  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-bc-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 't.sqlite');
  try {
    await loadAppConfig();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    const store = await import('../src/store.js');
    await store.initStore();

    const added = await store.addMember({
      displayName: '周期甲',
      sessionToken: buildCookieValue('user_bc', 'h.eyJzdWIiOiJhdXRoMHx1c2VyX2JjIn0.s'),
    });
    const mid = added.id;
    const hist = [
      { date: '2026-10-20', total: 40 },
      { date: '2026-11-01', total: 100 },
      { date: '2026-11-10', total: 100 },
    ];
    const snap1 = {
      window: official,
      plan: { planName: 'Pro', membershipType: 'pro' },
      meters: { totalPercentUsed: 88, autoPercentUsed: 70, apiPercentUsed: 90 },
      syncedAt: '2026-11-17T12:00:00.000Z',
    };
    await persistMemberBillingCycle(mid, { lastSnapshot: null, usagePercentHistory: [] }, snap1, hist);
    let cur = await store.getCurrentBillingCycle(mid);
    assert.equal(cur.status, 'current');
    assert.equal(cur.startIso, official.startIso);
    assert.equal(cur.exhaustedDate, '2026-11-01');

    const nextOfficial = {
      startIso: '2026-11-18T08:43:00.000Z',
      endIso: '2026-12-18T08:43:00.000Z',
      source: 'billing',
    };
    const snap2 = {
      window: nextOfficial,
      plan: { planName: 'Pro', membershipType: 'pro' },
      meters: { totalPercentUsed: 12, autoPercentUsed: 10, apiPercentUsed: 5 },
      syncedAt: '2026-11-19T09:00:00.000Z',
    };
    await persistMemberBillingCycle(
      mid,
      { lastSnapshot: snap1, usagePercentHistory: hist },
      snap2,
      [...hist, { date: '2026-11-19', total: 12 }],
    );
    const rows = await store.listBillingCycles(mid, { limit: 10 });
    assert.equal(rows.length, 2);
    const picked = pickCurrentAndPrevious(rows);
    assert.equal(picked.current.startIso, nextOfficial.startIso);
    assert.equal(picked.previous.startIso, official.startIso);
    assert.equal(picked.previous.status, 'closed');
    assert.ok(billingCycleToViewRow(picked.previous).current === false);

    // 假窗同步不得新增行
    await persistMemberBillingCycle(
      mid,
      { lastSnapshot: snap2, usagePercentHistory: hist },
      { window: fakeWin, plan: { planName: 'Pro' }, meters: { totalPercentUsed: 1 }, syncedAt: '2026-11-20T01:00:00.000Z' },
      hist,
    );
    assert.equal((await store.listBillingCycles(mid, { limit: 10 })).length, 2);
  } finally {
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    if (prevDriver === undefined) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

test('cursor-safe-storage Windows v10 AES-GCM 可解', async () => {
  const {
    decryptWindowsV10,
    CURSOR_SAFE_STORAGE_PREFIX,
    unwrapCursorAuthToken,
  } = await import('../src/cursor-safe-storage.js');
  const crypto = await import('node:crypto');
  const key = crypto.randomBytes(32);
  const nonce = crypto.randomBytes(12);
  const plain = 'header.payload.sig';
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const payload = Buffer.concat([Buffer.from('v10'), nonce, ciphertext, tag]);
  assert.equal(decryptWindowsV10(payload, key), plain);
  assert.equal(unwrapCursorAuthToken(plain), plain);
  assert.equal(unwrapCursorAuthToken(null), null);
  assert.match(CURSOR_SAFE_STORAGE_PREFIX, /^cursor-safe-storage:v1:/);
});

test('presence Hook 与扩展同口径：Windows v10 / 明文 / Linux peanuts', async () => {
  const {
    decryptWindowsV10,
    decryptLinuxPeanutsV10,
    unwrapCursorAuthToken,
  } = await import('../extension/cursor-plugin/hooks/ctu-hook-report.mjs');
  const crypto = await import('node:crypto');
  const key = crypto.randomBytes(32);
  const nonce = crypto.randomBytes(12);
  const plain = 'hook.win.token';
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const winPayload = Buffer.concat([Buffer.from('v10'), nonce, ciphertext, tag]);
  assert.equal(decryptWindowsV10(winPayload, key), plain);
  assert.equal(unwrapCursorAuthToken(plain), plain);
  assert.equal(unwrapCursorAuthToken(null), null);

  const linuxPlain = 'hook.linux.token';
  const linuxKey = crypto.pbkdf2Sync('peanuts', 'saltysalt', 1, 16, 'sha1');
  const linuxIv = Buffer.alloc(16, 0x20);
  const linuxCipher = crypto.createCipheriv('aes-128-cbc', linuxKey, linuxIv);
  const linuxBody = Buffer.concat([linuxCipher.update(linuxPlain, 'utf8'), linuxCipher.final()]);
  const linuxPayload = Buffer.concat([Buffer.from('v10'), linuxBody]);
  assert.equal(decryptLinuxPeanutsV10(linuxPayload), linuxPlain);

  const { grokBuildVersion } = await import('../extension/cursor-plugin/hooks/ctu-hook-report.mjs');
  const grokVer = grokBuildVersion();
  if (grokVer) assert.match(grokVer, /^\d+\.\d+/);
});

test('presence Hook 按平台写绝对路径', async () => {
  const { presenceUserHookCommand } = await import('../extension/presence-hooks-config.mjs');
  const dir = '/tmp/ctu-presence/hooks';
  assert.match(presenceUserHookCommand(dir, 'win32'), /run-report\.cmd/);
  assert.match(presenceUserHookCommand(dir, 'win32'), /^cmd \/c /);
  assert.match(presenceUserHookCommand(dir, 'darwin'), /run-report\.sh/);
  assert.match(presenceUserHookCommand(dir, 'darwin'), /^bash /);
  assert.match(presenceUserHookCommand(dir, 'linux'), /run-report\.sh/);
  assert.doesNotMatch(presenceUserHookCommand(dir, 'darwin'), /CURSOR_PLUGIN_ROOT/);
});

test('安装插件时把 hook 合并进用户 hooks.json，升级换脚本且不回退', async () => {
  const { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const {
    findNewestReporterExtensionRoot,
    presenceHookDir,
    syncPresenceUserHooksFromExtension,
    syncPresenceUserHooksIfNewer,
    userHooksFile,
  } = await import('../extension/presence-user-hooks.mjs');

  const home = mkdtempSync(path.join(tmpdir(), 'ctu-hook-home-'));
  const writeExt = (version, marker) => {
    const root = path.join(
      home,
      '.cursor',
      'extensions',
      `poiig.cursor-team-usage-reporter-${version}`,
    );
    mkdirSync(path.join(root, 'cursor-plugin', 'hooks'), { recursive: true });
    writeFileSync(path.join(root, 'cursor-plugin', 'hooks', 'ctu-hook-report.mjs'), marker);
    writeFileSync(path.join(root, 'cursor-plugin', 'hooks', 'run-report.sh'), '#!/bin/sh\n');
    writeFileSync(path.join(root, 'cursor-plugin', 'hooks', 'run-report.cmd'), '@echo off\n');
    writeFileSync(path.join(root, 'build-info.json'), JSON.stringify({ version }));
    writeFileSync(path.join(root, 'presence-skip.mjs'), `export const marker = ${JSON.stringify(version)};\n`);
    return root;
  };

  try {
    writeExt('0.2.9', 'script-0.2.9');
    const newer = writeExt('0.2.45', 'script-0.2.45');
    assert.equal(findNewestReporterExtensionRoot(home), newer);

    const legacy = path.join(home, '.cursor', 'plugins', 'local', 'cursor-team-usage-presence');
    mkdirSync(legacy, { recursive: true });
    mkdirSync(path.dirname(userHooksFile(home)), { recursive: true });
    writeFileSync(
      userHooksFile(home),
      `${JSON.stringify({
        version: 1,
        hooks: {
          sessionStart: [{ command: '/opt/homebrew/bin/node "/keep/me.js"', timeout: 15 }],
          workspaceOpen: [],
        },
      }, null, 2)}\n`,
    );

    const dest = syncPresenceUserHooksIfNewer({ home, platform: 'darwin' });
    assert.equal(dest, presenceHookDir(home));
    assert.equal(existsSync(legacy), false);
    const hooks = JSON.parse(readFileSync(userHooksFile(home), 'utf8'));
    assert.equal(hooks.hooks.sessionStart.length, 2);
    assert.match(hooks.hooks.sessionStart[0].command, /\/keep\/me\.js/);
    assert.match(hooks.hooks.sessionStart[1].command, /run-report\.sh/);
    assert.match(hooks.hooks.sessionStart[1].command, /^bash /);
    assert.equal(hooks.hooks.workspaceOpen.length, 1);
    assert.equal(hooks.hooks.stop.length, 1);
    assert.equal(hooks.hooks.sessionEnd.length, 1);
    assert.equal(hooks.hooks.subagentStop.length, 1);
    assert.equal(hooks.hooks.postToolUseFailure.length, 1);
    assert.doesNotMatch(hooks.hooks.sessionStart[1].command, /run-report\.cmd/);
    assert.doesNotMatch(hooks.hooks.sessionStart[1].command, /CURSOR_PLUGIN_ROOT/);
    assert.equal(readFileSync(path.join(dest, 'ctu-hook-report.mjs'), 'utf8'), 'script-0.2.45');
    assert.equal(
      JSON.parse(readFileSync(path.join(home, '.cursor', 'ctu-presence', 'build-info.json'), 'utf8')).version,
      '0.2.45',
    );
    assert.match(readFileSync(path.join(home, '.cursor', 'ctu-presence', 'presence-skip.mjs'), 'utf8'), /0\.2\.45/);

    const before = readFileSync(userHooksFile(home), 'utf8');
    assert.equal(syncPresenceUserHooksIfNewer({ home, platform: 'darwin' }), null);
    assert.equal(readFileSync(userHooksFile(home), 'utf8'), before);
    assert.equal(JSON.parse(before).hooks.sessionStart.length, 2);

    // 旧版升级时只拷了新脚本，下次同步要补上 stop 并保留别人的条目
    const legacyHooks = JSON.parse(before);
    legacyHooks.hooks.stop = [{ command: '/keep/stop.js' }];
    writeFileSync(userHooksFile(home), `${JSON.stringify(legacyHooks, null, 2)}\n`);
    assert.equal(syncPresenceUserHooksIfNewer({ home, platform: 'darwin' }), null);
    const upgraded = JSON.parse(readFileSync(userHooksFile(home), 'utf8'));
    assert.equal(upgraded.hooks.stop.length, 2);
    assert.equal(upgraded.hooks.stop[0].command, '/keep/stop.js');
    assert.match(upgraded.hooks.stop[1].command, /run-report\.sh/);
    writeFileSync(userHooksFile(home), before);

    mkdirSync(legacy, { recursive: true });
    const withLegacy = JSON.parse(before);
    withLegacy.hooks.sessionStart.push({
      command: 'bash "/Users/x/.cursor/plugins/local/cursor-team-usage-presence/hooks/run-report.sh"',
      timeout: 35,
    });
    writeFileSync(userHooksFile(home), `${JSON.stringify(withLegacy, null, 2)}\n`);
    assert.equal(syncPresenceUserHooksIfNewer({ home, platform: 'darwin' }), null);
    assert.equal(existsSync(legacy), false);
    const cleaned = JSON.parse(readFileSync(userHooksFile(home), 'utf8'));
    assert.equal(cleaned.hooks.sessionStart.length, 2);
    assert.match(cleaned.hooks.sessionStart[0].command, /\/keep\/me\.js/);
    assert.doesNotMatch(JSON.stringify(cleaned), /cursor-team-usage-presence/);

    const brokenHome = mkdtempSync(path.join(tmpdir(), 'ctu-hook-broken-'));
    try {
      const brokenExt = writeExt('0.2.45', 'script-0.2.45');
      const brokenHooks = path.join(brokenHome, '.cursor', 'hooks.json');
      mkdirSync(path.dirname(brokenHooks), { recursive: true });
      writeFileSync(brokenHooks, '{');
      assert.throws(
        () => syncPresenceUserHooksFromExtension(brokenExt, { home: brokenHome, platform: 'darwin' }),
        /未改写/,
      );
      assert.equal(readFileSync(brokenHooks, 'utf8'), '{');
    } finally {
      rmSync(brokenHome, { recursive: true, force: true });
    }

    const winHome = mkdtempSync(path.join(tmpdir(), 'ctu-hook-win-'));
    try {
      const winExt = path.join(winHome, '.cursor', 'extensions', 'poiig.cursor-team-usage-reporter-0.2.47');
      mkdirSync(path.join(winExt, 'cursor-plugin', 'hooks'), { recursive: true });
      writeFileSync(path.join(winExt, 'cursor-plugin', 'hooks', 'ctu-hook-report.mjs'), 'script-win');
      writeFileSync(path.join(winExt, 'cursor-plugin', 'hooks', 'run-report.cmd'), '@echo off\n');
      writeFileSync(path.join(winExt, 'build-info.json'), JSON.stringify({ version: '0.2.47' }));
      syncPresenceUserHooksFromExtension(winExt, { home: winHome, platform: 'win32' });
      const winHooks = JSON.parse(readFileSync(userHooksFile(winHome), 'utf8'));
      assert.match(winHooks.hooks.sessionStart[0].command, /run-report\.cmd/);
      assert.match(winHooks.hooks.sessionStart[0].command, /^cmd \/c /);
      assert.doesNotMatch(winHooks.hooks.sessionStart[0].command, /run-report\.sh/);
    } finally {
      rmSync(winHome, { recursive: true, force: true });
    }

    writeExt('0.2.47', 'script-0.2.47');
    const refreshed = syncPresenceUserHooksIfNewer({ home, platform: 'darwin' });
    assert.equal(refreshed, dest);
    assert.equal(readFileSync(path.join(dest, 'ctu-hook-report.mjs'), 'utf8'), 'script-0.2.47');

    syncPresenceUserHooksFromExtension(newer, { home, platform: 'darwin' });
    assert.equal(readFileSync(path.join(dest, 'ctu-hook-report.mjs'), 'utf8'), 'script-0.2.47');
    const kept = JSON.parse(readFileSync(userHooksFile(home), 'utf8'));
    assert.equal(kept.hooks.sessionStart.length, 2);
    assert.match(kept.hooks.sessionStart[0].command, /\/keep\/me\.js/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('Windows 上 bash 入口让路，避免双挂连报', async () => {
  const { existsSync, readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const shUrl = new URL('../extension/cursor-plugin/hooks/run-report.sh', import.meta.url);
  const src = readFileSync(shUrl, 'utf8');
  assert.match(src, /MINGW\*|MSYS\*|CYGWIN\*/);
  assert.match(src, /\[A-Za-z\]:\*/);
  if (process.platform !== 'win32') return;
  const gitBash = [
    'C:\\Programs\\Git\\bin\\bash.exe',
    'C:\\Program Files\\Git\\bin\\bash.exe',
  ].find((p) => existsSync(p));
  if (!gitBash) return;
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync(gitBash, [fileURLToPath(shUrl)], {
    encoding: 'utf8',
    windowsHide: true,
    env: {
      ...process.env,
      CTU_HOOK_SKIP_UPDATE: '1',
      CURSOR_PLUGIN_ROOT: 'C:\\cursor-plugin',
    },
  });
  assert.equal(r.status, 0);
  assert.equal(String(r.stderr || ''), '');
  assert.equal(String(r.stdout || ''), '');
});

test('Hook 启动脚本优先 helper Node，PATH Node 要能读库', async () => {
  const { readFileSync } = await import('node:fs');
  const cmd = readFileSync(
    new URL('../extension/cursor-plugin/hooks/run-report.cmd', import.meta.url),
    'utf8',
  );
  const sh = readFileSync(
    new URL('../extension/cursor-plugin/hooks/run-report.sh', import.meta.url),
    'utf8',
  );
  const mjs = readFileSync(
    new URL('../extension/cursor-plugin/hooks/ctu-hook-report.mjs', import.meta.url),
    'utf8',
  );
  assert.match(cmd, /Get-Process -Name Cursor/);
  assert.match(cmd, /require\('node:sqlite'\)/);
  assert.match(cmd, /resources\\app\\resources\\helpers\\node\.exe/);
  assert.match(cmd, /hook-node\.txt/);
  assert.match(sh, /helpers\/node/);
  assert.match(sh, /has_sqlite/);
  assert.match(sh, /helpers\/node[\s\S]*command -v node/);
  assert.match(sh, /hook-node/);
  assert.match(mjs, /scheduleStopBackground/);
  assert.match(mjs, /CTU_TURN_USAGE_FLUSH/);
  assert.match(mjs, /skip: 读不到 accessToken/);
  assert.match(mjs, /skip: Token 解不开/);
  assert.match(mjs, /reexecIfNoSqlite/);
  assert.match(mjs, /stdio: 'inherit'/);
  assert.match(mjs, /source: 'hook'/);
  assert.match(mjs, /grokVersion: grokBuildVersion\(\) \|\| undefined/);
  assert.match(mjs, /fail-report:/);
  assert.match(mjs, /leave: 已通知看板让出席位/);
});

test('Hook 批处理入口必须 CRLF，否则 cmd.exe 解析错乱、上报不触发', async () => {
  const { readFileSync } = await import('node:fs');
  const raw = readFileSync(
    new URL('../extension/cursor-plugin/hooks/run-report.cmd', import.meta.url),
    'latin1',
  );
  assert.ok(raw.includes('\r\n'));
  assert.doesNotMatch(raw, /(^|[^\r])\n/);
});

test('normalizePluginVersion 去掉 hook- 前缀供门禁比较', async () => {
  const { normalizePluginVersion } = await import('../src/plugin-clients.js');
  assert.equal(normalizePluginVersion('0.2.36'), '0.2.36');
  assert.equal(normalizePluginVersion('hook-0.2.36'), '0.2.36');
  assert.equal(normalizePluginVersion('HOOK-0.2.36'), '0.2.36');
  assert.equal(normalizePluginVersion(''), '');
  assert.equal(normalizePluginVersion('bad version'), '');
});

test('The X Subscription 四档席位可分别配置，未配置的档沿用 X_MAX_USERS', async () => {
  const { loadAppConfig } = await import('../src/config.js');
  const { maxUsersForMember } = await import('../src/account-presence.js');
  const keys = ['X_MAX_USERS', 'X_PLUS_MAX_USERS', 'X_PREMIUM_MAX_USERS', 'X_SUPER_MAX_USERS', 'X_ULTRA_MAX_USERS'];
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  process.env.X_MAX_USERS = '3';
  process.env.X_PLUS_MAX_USERS = '1';
  process.env.X_PREMIUM_MAX_USERS = '2';
  process.env.X_SUPER_MAX_USERS = '5';
  delete process.env.X_ULTRA_MAX_USERS;
  try {
    await loadAppConfig();
    const weekly = { plan: { includedUsagePeriod: 'INCLUDED_USAGE_PERIOD_WEEKLY' } };
    const m = (planName) => ({ planName, lastSnapshot: weekly });
    assert.equal(maxUsersForMember(m('Plus')), 1);
    assert.equal(maxUsersForMember(m('Premium')), 2);
    assert.equal(maxUsersForMember(m('Super')), 5);
    assert.equal(maxUsersForMember(m('Ultra')), 3);
    assert.equal(maxUsersForMember({ planName: 'Ultra', lastSnapshot: {} }), null);
  } finally {
    for (const k of keys) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
    await loadAppConfig();
  }
});

test('快照遇到 401 先重试一次再判鉴权失败', async () => {
  const { fetchMemberSnapshotWithRetry } = await import('../src/cursor-api.js');
  const realFetch = globalThis.fetch;
  let meCalls = 0;
  try {
    globalThis.fetch = async (url) => {
      if (String(url).includes('/api/auth/me')) meCalls++;
      return new Response(JSON.stringify({ error: 'not_authenticated' }), { status: 401 });
    };
    await assert.rejects(
      fetchMemberSnapshotWithRetry('user_abc%3A%3Atoken', { authRetryDelayMs: 0 }),
      { status: 401 },
    );
    assert.equal(meCalls, 2);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('needsReauth：临期或服务端吊销会话都要更新票据', async () => {
  const { needsReauth } = await import('../public/shared.js');
  const far = new Date(Date.now() + 40 * 86400000).toISOString();
  assert.equal(needsReauth({ tokenExpiresAt: far }), false);
  assert.equal(needsReauth({ tokenExpiresAt: far, lastError: '会话已失效，需重新登录' }), true);
  assert.equal(needsReauth({ tokenExpiresAt: far, lastError: 'not_authenticated (HTTP 401)' }), true);
  assert.equal(needsReauth({ tokenExpiresAt: far, lastError: 'fetch failed' }), false);
  assert.equal(needsReauth({ tokenExpiresAt: new Date(Date.now() + 86400000).toISOString() }), true);
});

test('可使用票据建议跟套餐人数上限走', () => {
  const catalog = formatSeatTicketCatalog({
    pro: { normal: 2, expiring: 3 },
    proPlus: { normal: 2, expiring: 4 },
    xPlus: { normal: 2, expiring: 3 },
    xPremium: { normal: 2, expiring: 3 },
    xSuper: { normal: 2, expiring: 3 },
    xUltra: { normal: 2, expiring: 3 },
  });
  assert.match(catalog, /Pro 2 路（临期 3 路）/);
  assert.match(catalog, /Pro\+ 2 路（临期 4 路）/);
  assert.match(catalog, /The X 各档 2 路（临期 3 路）/);
  assert.equal(formatMemberSeatAdvice({ maxUsers: 2, switchableTotal: 0 }), '当前套餐建议可使用票据 2 路，当前 0 路，还可再添加 2 路。');
  assert.equal(formatMemberSeatAdvice({ maxUsers: 2, switchableTotal: 2 }), '当前套餐建议可使用票据 2 路，当前 2 路，已够用。');
});

test('localSessionExpiryState 与 summarizeSessions：过期路不算空闲', async () => {
  const { localSessionExpiryState, summarizeSessions } = await import('../src/member-sessions.js');
  const now = Date.parse('2026-12-21T00:00:00Z');
  const liveJwt =
    'eyJhbGciOiJub25lIn0.' +
    Buffer.from(JSON.stringify({ sub: 'auth0|u1', exp: Math.floor(now / 1000) + 86400 })).toString(
      'base64url',
    ) +
    '.x';
  const deadJwt =
    'eyJhbGciOiJub25lIn0.' +
    Buffer.from(JSON.stringify({ sub: 'auth0|u1', exp: Math.floor(now / 1000) - 10 })).toString(
      'base64url',
    ) +
    '.x';
  const liveCookie = buildCookieValue('u1', liveJwt);
  const deadCookie = buildCookieValue('u1', deadJwt);
  assert.equal(localSessionExpiryState(liveCookie, now).ok, true);
  assert.equal(localSessionExpiryState(deadCookie, now).ok, false);
  const summary = summarizeSessions(
    [
      { role: 'console', cookieValue: liveCookie, status: 'idle' },
      { id: 'a', role: 'seat', cookieValue: liveCookie, status: 'idle' },
      { id: 'b', role: 'seat', cookieValue: liveCookie, status: 'occupied' },
      { id: 'c', role: 'seat', cookieValue: deadCookie, status: 'idle' },
    ],
    now,
  );
  assert.equal(summary.switchableTotal, 3);
  assert.equal(summary.switchableIdle, 1);
  assert.equal(summary.switchableOccupied, 1);
  assert.equal(summary.switchableDead, 1);
  assert.match(summary.sessions[0].tokenKey, /^sk_/);
  assert.equal(summary.sessions[0].tokenKey, sessionDisplayKey(liveCookie));
});

test('seatsNeedingProbe：只探未待补的席位路，不探控制台', async () => {
  const { seatsNeedingProbe } = await import('../src/member-sessions.js');
  const rows = seatsNeedingProbe([
    { id: 'c', role: 'console', status: 'idle' },
    { id: 'a', role: 'seat', status: 'idle' },
    { id: 'b', role: 'seat', status: 'occupied' },
    { id: 'd', role: 'seat', status: 'dead' },
    { id: 'e', role: 'seat', status: 'reserved' },
  ]);
  assert.deepEqual(
    rows.map((r) => r.id),
    ['a', 'b', 'e'],
  );
});

test('switchBlockReason：没有空闲可使用票据时管理员也不能切', async () => {
  const { switchBlockReason } = await import('../src/account-switch.js');
  assert.match(
    switchBlockReason({ switchableTotal: 0, switchableIdle: 0 }, { isAdmin: true }),
    /添加票据后再使用/,
  );
  assert.match(
    switchBlockReason(
      { switchableTotal: 0, switchableIdle: 0, addedByLabel: '梁萍' },
      { isAdmin: true },
    ),
    /添加票据后再使用/,
  );
  assert.match(
    switchBlockReason({ switchableTotal: 2, switchableIdle: 0 }, { isAdmin: true }),
    /添加票据，或稍后再试/,
  );
  assert.equal(
    switchBlockReason(
      {
        switchableTotal: 2,
        switchableIdle: 1,
        lastSnapshot: { meters: { totalPercentUsed: 10 } },
      },
      { isAdmin: true },
    ),
    null,
  );
});

test('switchBlockReason：人数未满仍要有空闲票据，人数满了普通用户不能用', async () => {
  const { switchBlockReason } = await import('../src/account-switch.js');
  const base = {
    lastSnapshot: { meters: { totalPercentUsed: 10 } },
    maxUsers: 2,
    activeUserCount: 1,
  };
  assert.match(
    switchBlockReason({ ...base, switchableTotal: 2, switchableIdle: 0 }),
    /添加票据，或稍后再试/,
  );
  assert.equal(
    switchBlockReason({ ...base, switchableTotal: 2, switchableIdle: 1 }),
    null,
  );
  assert.match(
    switchBlockReason({
      ...base,
      activeUserCount: 2,
      switchableTotal: 4,
      switchableIdle: 2,
    }),
    /人数已满/,
  );
  assert.equal(
    switchBlockReason(
      {
        ...base,
        activeUserCount: 2,
        activeUsers: [{ username: 'janehao' }, { username: 'bob' }],
        switchableTotal: 4,
        switchableIdle: 2,
      },
      { username: 'janehao' },
    ),
    null,
  );
});

test('主机上报离开后回收席位：活票回空闲，死票留待补，探活失败也放掉占用', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-recycle-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 't.sqlite');
  const liveJwt =
    'eyJhbGciOiJub25lIn0.' +
    Buffer.from(JSON.stringify({ sub: 'auth0|u1', exp: Math.floor(Date.now() / 1000) + 86400 })).toString(
      'base64url',
    ) +
    '.x';
  const liveCookie = buildCookieValue('u1', liveJwt);
  const realFetch = globalThis.fetch;
  try {
    await loadAppConfig();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    const store = await import('../src/store.js');
    await store.initStore();
    const now = new Date().toISOString();
    const seat = (id, memberId) => ({
      id,
      memberId,
      role: 'seat',
      cookieValue: liveCookie,
      refreshToken: null,
      tokenExpiresAt: now,
      status: 'occupied',
      lastError: null,
      occupiedHostname: 'Host-A',
      occupiedUsername: 'alice',
      reservedUntil: null,
      ticketId: null,
      createdAt: now,
      updatedAt: now,
    });
    await store.saveMemberSession(seat('s-leave', 'm-old'));
    await store.saveMemberSession(seat('s-stay', 'm-new'));
    globalThis.fetch = async (url) => {
      if (String(url).includes('/api/auth/me')) {
        return new Response(JSON.stringify({ email: 'a@example.com' }), { status: 200 });
      }
      return realFetch(url);
    };
    const { recycleSeatsForHostname } = await import('../src/member-sessions.js');
    await recycleSeatsForHostname('host-a', { exceptMemberId: 'm-new' });
    const left = await store.getMemberSession('s-leave');
    assert.equal(left.status, 'idle');
    assert.equal(left.occupiedHostname, 'Host-A');
    assert.equal((await store.getMemberSession('s-stay')).status, 'occupied');

    await store.saveMemberSession(seat('s-dead', 'm-old'));
    await store.saveMemberSession({ ...seat('s-old-dead', 'm-old'), status: 'dead' });
    globalThis.fetch = async (url) => {
      if (String(url).includes('/api/auth/me')) {
        return new Response(JSON.stringify({ error: 'not_authenticated' }), { status: 401 });
      }
      return realFetch(url);
    };
    await recycleSeatsForHostname('host-a', { exceptMemberId: 'm-new' });
    assert.equal((await store.getMemberSession('s-dead'))?.status, 'dead');
    assert.equal((await store.getMemberSession('s-old-dead'))?.status, 'dead');

    // 探活网络失败：不能删票，人已离开所以放回空闲，上次主机留下
    await store.saveMemberSession(seat('s-net', 'm-old'));
    globalThis.fetch = async (url) => {
      if (String(url).includes('/api/auth/me')) throw new Error('connect ETIMEDOUT');
      return realFetch(url);
    };
    await recycleSeatsForHostname('host-a', { exceptMemberId: 'm-new' });
    const net = await store.getMemberSession('s-net');
    assert.equal(net.status, 'idle');
    assert.equal(net.occupiedHostname, 'Host-A');
    assert.match(net.lastError, /ETIMEDOUT/);
    await store.deleteMemberSessions('m-old');
    await store.deleteMemberSessions('m-new');
  } finally {
    globalThis.fetch = realFetch;
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    if (prevDriver === undefined) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await loadAppConfig();
    await rm(dir, { recursive: true, force: true });
  }
});

test('上报回席位时挂回本机原先那路票，不另领空闲票', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-reoccupy-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 't.sqlite');
  const liveJwt =
    'eyJhbGciOiJub25lIn0.' +
    Buffer.from(JSON.stringify({ sub: 'auth0|u1', exp: Math.floor(Date.now() / 1000) + 86400 })).toString(
      'base64url',
    ) +
    '.x';
  const liveCookie = buildCookieValue('u1', liveJwt);
  try {
    await loadAppConfig();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    const store = await import('../src/store.js');
    await store.initStore();
    const now = new Date().toISOString();
    const idleSeat = (id, host, user) => ({
      id,
      memberId: 'm-reoccupy',
      role: 'seat',
      cookieValue: liveCookie,
      refreshToken: null,
      tokenExpiresAt: now,
      status: 'idle',
      lastError: null,
      occupiedHostname: host,
      occupiedUsername: user,
      reservedUntil: null,
      ticketId: null,
      createdAt: now,
      updatedAt: now,
    });
    await store.saveMemberSession(idleSeat('s-other', null, null));
    await store.saveMemberSession(idleSeat('s-prev', 'jim', 'jasonsong'));
    const { occupySeatForReportedHost } = await import('../src/member-sessions.js');
    const occupied = await occupySeatForReportedHost('m-reoccupy', {
      hostname: 'jim',
      username: 'jasonsong',
    });
    assert.equal(occupied?.id, 's-prev');
    assert.equal(occupied?.status, 'occupied');
    assert.equal(occupied?.occupiedHostname, 'jim');
    assert.equal(occupied?.occupiedUsername, 'jasonsong');
    assert.equal((await store.getMemberSession('s-other'))?.status, 'idle');
    const again = await occupySeatForReportedHost('m-reoccupy', {
      hostname: 'jim',
      username: 'jasonsong',
    });
    assert.equal(again?.id, 's-prev');
    const stranger = await occupySeatForReportedHost('m-reoccupy', {
      hostname: 'other-pc',
      username: 'nobody',
    });
    assert.equal(stranger, null);
    assert.equal((await store.getMemberSession('s-other'))?.status, 'idle');
    await store.deleteMemberSessions('m-reoccupy');
  } finally {
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    if (prevDriver === undefined) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await loadAppConfig();
    await rm(dir, { recursive: true, force: true });
  }
});

test('按 ticketId 释放卡住的 reserved 席位', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-release-ticket-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 't.sqlite');
  try {
    await loadAppConfig();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    const store = await import('../src/store.js');
    await store.initStore();
    const now = new Date().toISOString();
    await store.saveMemberSession({
      id: 's-res',
      memberId: 'm1',
      role: 'seat',
      cookieValue: 'user_x%3A%3Atoken',
      refreshToken: null,
      tokenExpiresAt: now,
      status: 'reserved',
      lastError: null,
      occupiedHostname: null,
      occupiedUsername: 'bob',
      reservedUntil: new Date(Date.now() + 60_000).toISOString(),
      ticketId: 'tick-1',
      createdAt: now,
      updatedAt: now,
    });
    const { releaseSeatReservation, releaseSeatReservationByTicketId } = await import(
      '../src/member-sessions.js'
    );
    await releaseSeatReservation('s-res', 'tick-old');
    assert.equal((await store.getMemberSession('s-res')).status, 'reserved');
    await releaseSeatReservationByTicketId('tick-1');
    const seat = await store.getMemberSession('s-res');
    assert.equal(seat.status, 'idle');
    assert.equal(seat.ticketId, null);
    assert.equal(seat.occupiedUsername, 'bob');
    await store.deleteMemberSessions('m1');
  } finally {
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    if (prevDriver === undefined) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await loadAppConfig();
    await rm(dir, { recursive: true, force: true });
  }
});

test('同一使用人再切时复用已占用席位，超时预留可全表收回', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-reuse-seat-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 't.sqlite');
  const liveJwt =
    'eyJhbGciOiJub25lIn0.' +
    Buffer.from(JSON.stringify({ sub: 'auth0|u-reuse', exp: Math.floor(Date.now() / 1000) + 86400 })).toString(
      'base64url',
    ) +
    '.x';
  const liveCookie = buildCookieValue('u-reuse', liveJwt);
  const realFetch = globalThis.fetch;
  try {
    await loadAppConfig();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    const store = await import('../src/store.js');
    await store.initStore();
    const added = await store.addMember({
      displayName: '复用测',
      sessionToken: liveCookie,
    });
    const now = new Date().toISOString();
    await store.saveMemberSession({
      id: 's-occ',
      memberId: added.id,
      role: 'seat',
      cookieValue: liveCookie,
      refreshToken: null,
      tokenExpiresAt: now,
      status: 'occupied',
      lastError: null,
      occupiedHostname: 'jim',
      occupiedUsername: 'jasonsong',
      reservedUntil: null,
      ticketId: 'tick-old',
      createdAt: now,
      updatedAt: now,
    });
    await store.saveMemberSession({
      id: 's-idle',
      memberId: added.id,
      role: 'seat',
      cookieValue: liveCookie,
      refreshToken: null,
      tokenExpiresAt: now,
      status: 'idle',
      lastError: null,
      occupiedHostname: null,
      occupiedUsername: null,
      reservedUntil: null,
      ticketId: null,
      createdAt: now,
      updatedAt: now,
    });
    globalThis.fetch = async (url) => {
      if (String(url).includes('/api/auth/me')) {
        return new Response(JSON.stringify({ email: 'a@example.com' }), { status: 200 });
      }
      return realFetch(url);
    };
    const { reserveSeatForSwitch, releaseAllStaleReservations } = await import('../src/member-sessions.js');
    const reused = await reserveSeatForSwitch(added.id, { username: 'jasonsong', ticketId: 'tick-new' });
    assert.equal(reused.id, 's-occ');
    assert.equal(reused.status, 'occupied');
    assert.equal((await store.getMemberSession('s-idle')).status, 'idle');

    await store.saveMemberSession({
      ...(await store.getMemberSession('s-idle')),
      status: 'reserved',
      occupiedUsername: 'bob',
      reservedUntil: new Date(Date.now() - 1000).toISOString(),
      ticketId: 'tick-stale',
      updatedAt: now,
    });
    await releaseAllStaleReservations();
    const freed = await store.getMemberSession('s-idle');
    assert.equal(freed.status, 'idle');
    assert.equal(freed.ticketId, null);
    await store.deleteMemberSessions(added.id);
  } finally {
    globalThis.fetch = realFetch;
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    if (prevDriver === undefined) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await loadAppConfig();
    await rm(dir, { recursive: true, force: true });
  }
});

test('member_sessions 可写入并按账号列出', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-sessions-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 't.sqlite');
  try {
    await loadAppConfig();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    const store = await import('../src/store.js');
    await store.initStore();
    const now = new Date().toISOString();
    await store.saveMemberSession({
      id: 's1',
      memberId: 'm1',
      role: 'seat',
      cookieValue: 'user_x%3A%3Atoken',
      refreshToken: null,
      tokenExpiresAt: now,
      status: 'idle',
      lastError: null,
      occupiedHostname: null,
      occupiedUsername: null,
      reservedUntil: null,
      ticketId: null,
      createdAt: now,
      updatedAt: now,
    });
    const rows = await store.listMemberSessions('m1');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].role, 'seat');
    await store.deleteMemberSessions('m1');
    assert.equal((await store.listMemberSessions('m1')).length, 0);
  } finally {
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    if (prevDriver === undefined) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await loadAppConfig();
    await rm(dir, { recursive: true, force: true });
  }
});

test('录入人回填：上报号优先最早上报人，手工号优先创建人', async () => {
  const { pickMemberAddedBy } = await import('../src/member-added-by.js');
  const { accountToastTitle, assigneeDeniedReason, busySeatTicketReason, combineUseBlockReasons, noSeatTicketReason } =
    await import('../public/shared.js');
  assert.equal(
    pickMemberAddedBy({
      source: 'report',
      reportOperator: 'doraliang',
      createOperator: 'admin',
      hostOperator: 'admin',
    }),
    'doraliang',
  );
  assert.equal(
    pickMemberAddedBy({
      source: 'manual',
      reportOperator: 'doraliang',
      createOperator: 'admin',
      hostOperator: 'allengao',
    }),
    'admin',
  );
  assert.equal(
    pickMemberAddedBy({ source: 'manual', hostOperator: 'irisliu', hostnameUser: 'pattyhu' }),
    'irisliu',
  );
  assert.equal(
    accountToastTitle({ email: 'liangping951230@gmail.com', displayName: '梁萍' }, false),
    '账号：liangping951230@gmail.com（梁萍）',
  );
  assert.equal(
    noSeatTicketReason({ addedByLabel: '梁萍' }),
    '这个账号还没有可使用票据，请先添加票据后再使用',
  );
  assert.equal(
    assigneeDeniedReason({ addedByLabel: '张朝刚' }),
    '该账号已指定共享使用人，你还不在名单里。请联系录入人 张朝刚 把你加进去后再试',
  );
  assert.equal(
    busySeatTicketReason({ addedByLabel: '张朝刚' }),
    '可使用票据都在使用中，请联系录入人 张朝刚 添加票据，或稍后再试',
  );
  assert.equal(
    combineUseBlockReasons(busySeatTicketReason({ addedByLabel: '张朝刚' }), assigneeDeniedReason({ addedByLabel: '张朝刚' })),
    '可使用票据都在使用中，请联系录入人 张朝刚 添加票据，或稍后再试；该账号已指定共享使用人，你还不在名单里。请联系录入人 张朝刚 把你加进去后再试',
  );
});

test('库内事件汇总与 JS 逐条加总同口径', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-agg-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 't.sqlite');
  try {
    await loadAppConfig();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    const store = await import('../src/store.js');
    await store.initStore();
    const jwt =
      'eyJhbGciOiJub25lIn0.' +
      Buffer.from(JSON.stringify({ sub: 'auth0|user_agg' })).toString('base64url') +
      '.x';
    const added = await store.addMember({
      displayName: '汇总测',
      sessionToken: buildCookieValue('user_agg', jwt),
    });
    const now = Date.now();
    const todayStart = (() => {
      const d = new Date(now);
      d.setHours(0, 0, 0, 0);
      return d.getTime();
    })();
    // 时间戳必须落在「今天且早于现在」：CI 在 UTC 凌晨跑时不能用 todayStart+2h（还在未来）。
    const todayTs1 = Math.min(todayStart + 60_000, now - 2_000);
    const todayTs2 = Math.min(todayStart + 120_000, now - 1_000);
    const events = [
      {
        id: 'e-included',
        timestamp: Math.max(todayStart, todayTs1),
        model: 'gpt-5',
        kind: 'USAGE_EVENT_KIND_INCLUDED_IN_PRO',
        chargedCents: 120,
        tokenCents: 80,
        inputTokens: 10,
        outputTokens: 20,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
      {
        id: 'e-based',
        timestamp: Math.max(todayStart + 1, todayTs2),
        model: 'claude-4',
        kind: 'USAGE_EVENT_KIND_USAGE_BASED',
        chargedCents: 250,
        tokenCents: 40,
        inputTokens: 5,
        outputTokens: 5,
        cacheReadTokens: 1,
        cacheWriteTokens: 1,
      },
      {
        id: 'e-free',
        timestamp: todayStart - 3600000,
        model: 'gpt-5',
        kind: 'USAGE_EVENT_KIND_FREE_CREDIT',
        chargedCents: 90,
        tokenCents: 10,
        inputTokens: 3,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
    ];
    await store.upsertUsageEvents(added.id, events);
    const range = await store.summarizeUsageEventsInRange(added.id, todayStart - 86400000, todayStart + 86400000);
    const jsEvents = events.map((e) =>
      usageEventFromStoreRow({
        event_id: e.id,
        ts_ms: e.timestamp,
        model: e.model,
        kind: e.kind,
        charged_cents: e.chargedCents,
        token_cents: e.tokenCents,
        input_tokens: e.inputTokens,
        output_tokens: e.outputTokens,
        cache_read_tokens: e.cacheReadTokens,
        cache_write_tokens: e.cacheWriteTokens,
        total_tokens: e.inputTokens + e.outputTokens + e.cacheReadTokens + e.cacheWriteTokens,
      }),
    );
    const jsUsage = summarizeEvents(jsEvents);
    const jsCell = spendCellFromEvents(jsEvents);
    assert.equal(range.requestCount, jsUsage.requestCount);
    assert.equal(range.billedDollars, jsUsage.billedDollars);
    assert.equal(range.tokenValueDollars, jsUsage.tokenValueDollars);
    assert.equal(range.totalTokens, jsUsage.totalTokens);
    assert.equal(range.spendTokens, jsCell.tokens);
    assert.equal(range.spendDollars, jsCell.dollars);
    assert.deepEqual(range.topModels, jsUsage.topModels);

    const last30Start = todayStart - 29 * 86400000;
    const days = await store.aggregateMemberSpendDays(
      added.id,
      last30Start,
      Date.now() + 1,
      todayStart,
    );
    const fromSql = spendPeriodsFromDayRows(days.dayRows, days.todayModelRows, last30Start);
    const fromJs = aggregateSpendPeriods(jsEvents);
    assert.deepEqual(fromSql.today, fromJs.today);
    assert.deepEqual(fromSql.yesterday, fromJs.yesterday);
    assert.deepEqual(fromSql.last30, fromJs.last30);
    assert.deepEqual(fromSql.todayModels, fromJs.todayModels);

    const snap = {
      window: {
        startIso: new Date(todayStart - 86400000).toISOString(),
        endIso: new Date(todayStart + 86400000).toISOString(),
      },
      usage: { totalTokens: 1, requestCount: 1, billedDollars: 0, tokenValueDollars: 0, topModels: [] },
      spend: { today: { tokens: 0, dollars: 0, requests: 0 } },
    };
    const filled = await fillSnapshotSpendFromLocalEvents(added.id, snap, { force: true });
    assert.equal(filled.filled, true);
    assert.equal(snap.usage.totalTokens, jsUsage.totalTokens);
    assert.equal(snap.spend.today.tokens, fromJs.today.tokens);

    const stale = {
      syncedAt: new Date(todayStart - 3600000).toISOString(),
      window: snap.window,
      spend: { today: { tokens: 66879904, dollars: 0, requests: 586 } },
    };
    const staleFilled = await fillSnapshotSpendFromLocalEvents(added.id, stale);
    assert.equal(staleFilled.filled, true);
    assert.equal(stale.spend.today.tokens, fromJs.today.tokens);
    await sqlite.close();
  } finally {
    const store = await import('../src/store-sqlite.js');
    await store.close().catch(() => {});
    if (prevDriver === undefined) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await rm(dir, { recursive: true, force: true });
  }
});

test('用量事件翻页留间隔，快照遇到 429 不吞掉', async () => {
  const session = { cookieValue: buildCookieValue('user_gap', 'h.p.s') };
  const realFetch = globalThis.fetch;
  try {
    const stamps = [];
    globalThis.fetch = async (url) => {
      stamps.push(Date.now());
      const u = String(url);
      if (u.includes('cursor=')) {
        return new Response(JSON.stringify({ data: [], pagination: { hasMore: false } }));
      }
      return new Response(
        JSON.stringify({
          data: [{ billingItemId: 'b1', eventTime: '2026-12-21T00:00:00.000Z', model: 'auto' }],
          pagination: { hasMore: true, nextCursor: 'n1' },
        }),
      );
    };
    await fetchV2BillingItems(session, '2026-12-20T00:00:00.000Z', '2026-12-21T00:00:00.000Z');
    assert.equal(stamps.length, 2);
    assert.ok(stamps[1] - stamps[0] >= USAGE_EVENTS_PAGE_GAP_MS);

    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/api/auth/me')) {
        return new Response(JSON.stringify({ email: 'gap@example.com', name: 'gap' }));
      }
      if (u.includes('query-billing-items') || u.includes('get-filtered-usage-events')) {
        return new Response(JSON.stringify({ error: 'Rate limit exceeded' }), { status: 429 });
      }
      return new Response(JSON.stringify({}));
    };
    await assert.rejects(
      fetchMemberSnapshot(session.cookieValue),
      (err) => isCursorRateLimited(err),
    );
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('快照批处理留间隔；个人号也合并 v2 billing', async () => {
  const dash = mergeCursorClientHeaders('https://cursor.com/api/auth/me', {
    Cookie: 'WorkosCursorSessionToken=x',
  });
  assert.equal(dash.Origin, 'https://cursor.com');
  assert.match(String(dash['User-Agent']), /Cursor\//);
  assert.equal(dash['sec-fetch-site'], 'same-origin');
  assert.equal(dash.Cookie, 'WorkosCursorSessionToken=x');

  const stamps = [];
  await settleInBatches(
    [
      async () => {
        stamps.push(Date.now());
        return 1;
      },
      async () => {
        stamps.push(Date.now());
        return 2;
      },
      async () => {
        stamps.push(Date.now());
        return 3;
      },
    ],
    { batchSize: 2, gapMs: SNAPSHOT_API_BATCH_GAP_MS },
  );
  assert.equal(stamps.length, 3);
  // Date.now 毫秒截断时，250ms 间隔可能记成 249
  assert.ok(stamps[2] - stamps[0] >= SNAPSHOT_API_BATCH_GAP_MS - 5);

  const session = { cookieValue: buildCookieValue('user_solo', 'h.p.s') };
  const realFetch = globalThis.fetch;
  const hits = [];
  try {
    globalThis.fetch = async (url) => {
      const u = String(url);
      hits.push(u);
      if (u.includes('get-filtered-usage-events')) {
        return new Response(JSON.stringify({}));
      }
      if (u.includes('query-billing-items')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                billingItemId: 'b-ultra',
                eventTime: '2026-12-22T01:29:48.873Z',
                usageType: 'included',
                displayExtras: { model: 'auto' },
                totalTokens: 12,
              },
            ],
            pagination: { hasMore: false },
          }),
        );
      }
      return new Response(JSON.stringify({}));
    };
    const merged = await fetchUsageEventsMerged(session, Date.now() - 86400000, Date.now());
    assert.equal(merged.length, 1);
    assert.equal(merged[0].id, 'b-ultra');
    assert.equal(hits.some((u) => u.includes('query-billing-items')), true);

    hits.length = 0;
    globalThis.fetch = async (url) => {
      const u = String(url);
      hits.push(u);
      if (u.includes('get-filtered-usage-events')) {
        return new Response(
          JSON.stringify({
            usageEventsDisplay: [
              {
                id: 'e1',
                timestamp: Date.now(),
                model: 'auto',
                tokenUsage: { inputTokens: 1 },
              },
            ],
            totalUsageEventsCount: 1,
          }),
        );
      }
      if (u.includes('query-billing-items')) {
        return new Response(JSON.stringify({ availability: 'missing_team_id' }));
      }
      return new Response(JSON.stringify({}));
    };
    const probed = await fetchUsageEventsMerged(session, Date.now() - 86400000, Date.now());
    assert.equal(probed.length, 1);
    assert.equal(hits.filter((u) => u.includes('query-billing-items')).length, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('看板发版信息来自 git commit 与构建时间', () => {
  const live = getAppRelease();
  assert.match(live.version, /^[0-9a-f]{7,40}$/);
  assert.equal(Number.isNaN(new Date(live.releasedAt).getTime()), false);
  // CI 整包测试可能超过 1 分钟，窗口放宽到 10 分钟仍能拦住提交时间那种旧值
  assert.ok(Math.abs(Date.now() - new Date(live.releasedAt).getTime()) < 10 * 60_000);

  const prevSha = process.env.GIT_SHA;
  const prevDate = process.env.RELEASED_AT;
  try {
    process.env.GIT_SHA = '269d9602726d912d22ff594556dbfc0436f69ceb';
    process.env.RELEASED_AT = '2026-12-22T09:31:05+08:00';
    assert.deepEqual(getAppRelease(), {
      version: '269d9602726d912d22ff594556dbfc0436f69ceb',
      releasedAt: '2026-12-22T09:31:05+08:00',
    });
    process.env.GIT_SHA = 'not-a-sha';
    process.env.RELEASED_AT = '12/22/2026';
    const fallback = getAppRelease();
    assert.match(fallback.version, /^[0-9a-f]{7,40}$/);
    assert.notEqual(fallback.version, 'not-a-sha');
  } finally {
    if (prevSha == null) delete process.env.GIT_SHA;
    else process.env.GIT_SHA = prevSha;
    if (prevDate == null) delete process.env.RELEASED_AT;
    else process.env.RELEASED_AT = prevDate;
  }
});

test('会话带口令指纹，改密后旧票失效', async () => {
  await loadAppConfig();
  const { issueSessionToken, verifySessionToken, sessionMatchesPassword } = await import(
    '../src/session-auth.js'
  );
  const token = issueSessionToken('alice', 'hash-old');
  const session = verifySessionToken(token);
  assert.equal(session?.username, 'alice');
  assert.equal(sessionMatchesPassword(session, 'hash-old'), true);
  assert.equal(sessionMatchesPassword(session, 'hash-new'), false);
  assert.equal(verifySessionToken('not-a-token'), null);
});

test('本机账号查询：必须对上已登记插件主机，席位被别人占用则拒绝', async () => {
  const { canOperatorQueryHomeAccount, publicSwitchLog } = await import('../src/account-switch.js');
  assert.equal(
    canOperatorQueryHomeAccount('alice', 'PC-A', { pluginHostname: 'PC-A' }),
    true,
  );
  assert.equal(
    canOperatorQueryHomeAccount('alice', 'PC-A', {
      pluginHostname: 'PC-A',
      presenceUsername: 'alice',
    }),
    true,
  );
  assert.equal(
    canOperatorQueryHomeAccount('bob', 'PC-A', {
      pluginHostname: 'PC-A',
      presenceUsername: 'alice',
    }),
    false,
  );
  assert.equal(
    canOperatorQueryHomeAccount('alice', 'PC-A', { presenceUsername: 'alice' }),
    false,
  );
  assert.equal(
    canOperatorQueryHomeAccount('alice', 'PC-B', { pluginHostname: 'PC-A' }),
    false,
  );
  assert.equal('ticketId' in publicSwitchLog({ id: '1', ticketId: 'secret' }), false);
});

test('改密：强制改密可跳过当前密码，平时必须核对', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-password-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 't.sqlite');
  try {
    await loadAppConfig();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    const store = await import('../src/store.js');
    await store.initStore();
    const { initUsers, createUser, changeOwnPassword, authenticateUser } = await import(
      '../src/users.js'
    );
    await initUsers();
    await createUser({ username: 'alice', password: 'alice-old' });
    await changeOwnPassword('alice', 'alice-new1');
    await assert.rejects(() => changeOwnPassword('alice', 'alice-new2'), /当前密码错误/);
    await assert.rejects(
      () => changeOwnPassword('alice', 'alice-new2', 'wrong-pass'),
      /当前密码错误/,
    );
    await changeOwnPassword('alice', 'alice-new2', 'alice-new1');
    assert.equal((await authenticateUser('alice', 'alice-new2'))?.username, 'alice');
    assert.equal(await authenticateUser('alice', 'alice-new1'), null);
  } finally {
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    if (prevDriver === undefined) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await loadAppConfig();
    await rm(dir, { recursive: true, force: true });
  }
});

test('密码重置：提交后立刻换新密码，旧密码失效', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-reset-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 't.sqlite');
  try {
    await loadAppConfig();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    const store = await import('../src/store.js');
    await store.initStore();
    const {
      initUsers,
      createUser,
      changeOwnPassword,
      requestPasswordReset,
      authenticateUser,
    } = await import('../src/users.js');
    await initUsers();
    await createUser({ username: 'bob', password: 'bob-old-1' });
    await changeOwnPassword('bob', 'bob-keep-1');
    await requestPasswordReset({ username: 'bob', password: 'bob-reset-1' });
    assert.equal((await authenticateUser('bob', 'bob-reset-1'))?.username, 'bob');
    assert.equal(await authenticateUser('bob', 'bob-keep-1'), null);
  } finally {
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    if (prevDriver === undefined) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await loadAppConfig();
    await rm(dir, { recursive: true, force: true });
  }
});

test('席位按行写入：更新一台主机不会抹掉其它主机', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-presence-row-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 't.sqlite');
  try {
    await loadAppConfig();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    const store = await import('../src/store.js');
    await store.initStore();
    const now = new Date().toISOString();
    await store.saveAccountPresenceMap({
      'pc-a': {
        memberId: 'm1',
        hostname: 'PC-A',
        username: 'alice',
        label: 'alice',
        lastSeenAt: now,
      },
      'pc-b': {
        memberId: 'm2',
        hostname: 'PC-B',
        username: 'bob',
        label: 'bob',
        lastSeenAt: now,
      },
    });
    await store.upsertAccountPresence('pc-a', {
      memberId: 'm3',
      hostname: 'PC-A',
      username: 'carol',
      label: 'carol',
      lastSeenAt: now,
    });
    const afterUpsert = await store.loadAccountPresenceMap();
    assert.equal(afterUpsert['pc-a'].memberId, 'm3');
    assert.equal(afterUpsert['pc-b'].memberId, 'm2');
    await store.deleteAccountPresence('pc-a');
    const afterDelete = await store.loadAccountPresenceMap();
    assert.equal(afterDelete['pc-a'], undefined);
    assert.equal(afterDelete['pc-b'].username, 'bob');
  } finally {
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    if (prevDriver === undefined) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await loadAppConfig();
    await rm(dir, { recursive: true, force: true });
  }
});

test('切换领取：使用人必须匹配，并发只能领到一次，列表不回 ticketId', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-claim-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 't.sqlite');
  const liveJwt =
    'eyJhbGciOiJub25lIn0.' +
    Buffer.from(
      JSON.stringify({ sub: 'auth0|u-claim', exp: Math.floor(Date.now() / 1000) + 86400 }),
    ).toString('base64url') +
    '.x';
  const liveCookie = buildCookieValue('u-claim', liveJwt);
  const realFetch = globalThis.fetch;
  try {
    await loadAppConfig();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    const store = await import('../src/store.js');
    await store.initStore();
    const { initUsers } = await import('../src/users.js');
    await initUsers();
    const added = await store.addMember({
      displayName: '领取测',
      sessionToken: liveCookie,
    });
    const now = new Date().toISOString();
    await store.saveMemberSession({
      id: 's-claim',
      memberId: added.id,
      role: 'seat',
      cookieValue: liveCookie,
      refreshToken: null,
      tokenExpiresAt: new Date(Date.now() + 86400000).toISOString(),
      status: 'idle',
      lastError: null,
      occupiedHostname: null,
      occupiedUsername: null,
      reservedUntil: null,
      ticketId: null,
      createdAt: now,
      updatedAt: now,
    });
    globalThis.fetch = async (url) => {
      if (String(url).includes('/api/auth/me')) {
        return new Response(JSON.stringify({ email: 'claim@example.com' }), { status: 200 });
      }
      return realFetch(url);
    };
    const { createAccountSwitch, claimAccountSwitch, listAccountSwitchLogs, finishAccountSwitch } =
      await import('../src/account-switch.js');
    const created = await createAccountSwitch({
      memberId: added.id,
      operatorUsername: 'admin',
    });
    assert.ok(created.ticketId);
    const listed = await listAccountSwitchLogs({ limit: 10 });
    assert.equal(listed.some((row) => row.ticketId), false);

    await assert.rejects(
      () =>
        claimAccountSwitch({
          ticketId: created.ticketId,
          hostname: 'PC-A',
          operatorUsername: 'bob',
        }),
      /不属于当前使用人/,
    );

    const raced = await Promise.allSettled([
      claimAccountSwitch({
        ticketId: created.ticketId,
        hostname: 'PC-A',
        operatorUsername: 'admin',
      }),
      claimAccountSwitch({
        ticketId: created.ticketId,
        hostname: 'PC-A',
        operatorUsername: 'admin',
      }),
    ]);
    const won = raced.filter((row) => row.status === 'fulfilled');
    const lost = raced.filter((row) => row.status === 'rejected');
    assert.equal(won.length, 1);
    assert.equal(lost.length, 1);
    assert.match(String(lost[0].reason?.message || lost[0].reason), /已被领取/);

    await assert.rejects(
      () =>
        finishAccountSwitch({
          logId: created.logId,
          ok: true,
          hostname: 'PC-A',
          operatorUsername: 'bob',
        }),
      /不属于当前使用人/,
    );
    const finished = await finishAccountSwitch({
      logId: created.logId,
      ok: true,
      hostname: 'PC-A',
      operatorUsername: 'admin',
    });
    assert.equal(finished.status, 'success');
    assert.equal('ticketId' in finished, false);
  } finally {
    globalThis.fetch = realFetch;
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    if (prevDriver === undefined) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await loadAppConfig();
    await rm(dir, { recursive: true, force: true });
  }
});

test('列表批量补席位：一次汇总各账号，并收回过期预留', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-enrich-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 't.sqlite');
  const liveJwt = (sub) =>
    'eyJhbGciOiJub25lIn0.' +
    Buffer.from(JSON.stringify({ sub, exp: Math.floor(Date.now() / 1000) + 86400 })).toString(
      'base64url',
    ) +
    '.x';
  try {
    await loadAppConfig();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    const store = await import('../src/store.js');
    await store.initStore();
    const cookieA = buildCookieValue('u-enrich-a', liveJwt('auth0|u-enrich-a'));
    const cookieB = buildCookieValue('u-enrich-b', liveJwt('auth0|u-enrich-b'));
    const a = await store.addMember({ displayName: '甲', sessionToken: cookieA });
    const b = await store.addMember({ displayName: '乙', sessionToken: cookieB });
    const now = new Date().toISOString();
    const seat = (id, memberId, cookie, status, extra = {}) => ({
      id,
      memberId,
      role: 'seat',
      cookieValue: cookie,
      refreshToken: null,
      tokenExpiresAt: new Date(Date.now() + 86400000).toISOString(),
      status,
      lastError: null,
      occupiedHostname: extra.occupiedHostname || null,
      occupiedUsername: extra.occupiedUsername || null,
      reservedUntil: extra.reservedUntil || null,
      ticketId: extra.ticketId || null,
      createdAt: now,
      updatedAt: now,
    });
    await store.saveMemberSession(seat('seat-a-idle', a.id, cookieA, 'idle'));
    await store.saveMemberSession(
      seat('seat-a-stale', a.id, cookieA, 'reserved', {
        reservedUntil: new Date(Date.now() - 1000).toISOString(),
        ticketId: 'stale-ticket',
        occupiedHostname: 'PC-OLD',
      }),
    );
    await store.saveMemberSession(
      seat('seat-b-occ', b.id, cookieB, 'occupied', {
        occupiedHostname: 'PC-B',
        occupiedUsername: 'bob',
      }),
    );
    const { enrichMembersSessions } = await import('../src/member-sessions.js');
    const listed = await store.listMembers();
    const enriched = await enrichMembersSessions(listed);
    const byId = new Map(enriched.map((m) => [m.id, m]));
    assert.equal(byId.get(a.id).switchableTotal, 2);
    assert.equal(byId.get(a.id).switchableIdle, 2);
    assert.equal(byId.get(a.id).switchableOccupied, 0);
    assert.equal(byId.get(b.id).switchableTotal, 1);
    assert.equal(byId.get(b.id).switchableOccupied, 1);
    assert.ok(byId.get(a.id).consoleTokenKey);
    const stale = await store.getMemberSession('seat-a-stale');
    assert.equal(stale.status, 'idle');
    assert.equal(stale.ticketId, null);
    const consoles = (await store.listMemberSessions()).filter((r) => r.role === 'console');
    assert.equal(consoles.length, 2);
  } finally {
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    if (prevDriver === undefined) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await loadAppConfig();
    await rm(dir, { recursive: true, force: true });
  }
});

test('logoutCursorSession：Bearer 注销长票，已失效视为成功', async () => {
  const { logoutCursorSession } = await import('../src/cursor-api.js');
  const jwt =
    'eyJhbGciOiJub25lIn0.' +
    Buffer.from(JSON.stringify({ sub: 'auth0|u-logout', exp: Math.floor(Date.now() / 1000) + 86400 })).toString(
      'base64url',
    ) +
    '.x';
  const cookie = buildCookieValue('u-logout', jwt);
  const realFetch = globalThis.fetch;
  const calls = [];
  try {
    globalThis.fetch = async (url, init) => {
      calls.push({
        url: String(url),
        auth: init?.headers?.Authorization || init?.headers?.authorization,
        body: init?.body,
      });
      return new Response('', { status: 200 });
    };
    await logoutCursorSession(cookie);
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/auth\/logout$/);
    assert.equal(calls[0].auth, `Bearer ${jwt}`);
    assert.equal(calls[0].body, '{}');

    globalThis.fetch = async () =>
      new Response(JSON.stringify({ error: 'not_authenticated' }), { status: 401 });
    await logoutCursorSession(cookie);

    await assert.rejects(() => logoutCursorSession(cookie, { refreshToken: 'session_rt_x' }), {
      message: /设备绑定票据/,
    });
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('回收票据：先注销再删席位路，切换中拒绝', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-recycle-ticket-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 't.sqlite');
  const liveJwt =
    'eyJhbGciOiJub25lIn0.' +
    Buffer.from(JSON.stringify({ sub: 'auth0|u-rec', exp: Math.floor(Date.now() / 1000) + 86400 })).toString(
      'base64url',
    ) +
    '.x';
  const liveCookie = buildCookieValue('u-rec', liveJwt);
  const realFetch = globalThis.fetch;
  try {
    await loadAppConfig();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    const store = await import('../src/store.js');
    await store.initStore();
    const now = new Date().toISOString();
    const seat = {
      id: 's-rec',
      memberId: 'm-rec',
      role: 'seat',
      cookieValue: liveCookie,
      refreshToken: null,
      tokenExpiresAt: now,
      status: 'occupied',
      lastError: null,
      occupiedHostname: 'host-a',
      occupiedUsername: 'alice',
      reservedUntil: null,
      ticketId: null,
      createdAt: now,
      updatedAt: now,
    };
    await store.saveMemberSession(seat);
    await store.saveMemberSession({ ...seat, id: 's-res', status: 'reserved', occupiedHostname: null });
    let logoutHits = 0;
    globalThis.fetch = async (url) => {
      if (String(url).includes('/auth/logout')) {
        logoutHits += 1;
        return new Response('', { status: 200 });
      }
      return realFetch(url);
    };
    const { recycleSeatTicket } = await import('../src/member-sessions.js');
    const recycled = await recycleSeatTicket('m-rec', 's-rec');
    assert.equal(recycled.occupiedHostname, 'host-a');
    assert.equal(logoutHits, 1);
    assert.equal(await store.getMemberSession('s-rec'), null);
    await assert.rejects(() => recycleSeatTicket('m-rec', 's-res'), { message: /正在切换中/ });
    assert.ok(await store.getMemberSession('s-res'));
    await store.deleteMemberSessions('m-rec');
  } finally {
    globalThis.fetch = realFetch;
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    if (prevDriver === undefined) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await loadAppConfig();
    await rm(dir, { recursive: true, force: true });
  }
});

test('待补票巡检回收：仅使用人仍在席位且无可用票时保留，切换占用不删票', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-dead-clean-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 't.sqlite');
  const mkCookie = (sub) =>
    buildCookieValue(
      sub,
      'eyJhbGciOiJub25lIn0.' +
        Buffer.from(JSON.stringify({ sub: `auth0|${sub}`, exp: Math.floor(Date.now() / 1000) + 86400 })).toString(
          'base64url',
        ) +
        '.x',
    );
  const deadCookie = mkCookie('u-dead');
  const liveCookie = mkCookie('u-live');
  const realFetch = globalThis.fetch;
  try {
    await loadAppConfig();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    const store = await import('../src/store.js');
    await store.initStore();
    const now = new Date().toISOString();
    const base = {
      memberId: 'm-clean',
      role: 'seat',
      refreshToken: null,
      tokenExpiresAt: now,
      lastError: null,
      reservedUntil: null,
      ticketId: null,
      createdAt: now,
      updatedAt: now,
    };
    await store.upsertAccountPresence('host-stay', {
      memberId: 'm-clean',
      hostname: 'Host-Stay',
      username: 'alice',
      label: 'alice',
      lastSeenAt: now,
    });
    await store.upsertAccountPresence('host-gone', {
      memberId: 'm-other',
      hostname: 'Host-Gone',
      username: 'bob',
      label: 'bob',
      lastSeenAt: now,
    });
    await store.saveMemberSession({
      ...base,
      id: 's-idle-fail',
      cookieValue: deadCookie,
      status: 'idle',
      occupiedHostname: null,
      occupiedUsername: null,
    });
    await store.saveMemberSession({
      ...base,
      id: 's-gone-dead',
      cookieValue: deadCookie,
      status: 'dead',
      occupiedHostname: 'Host-Gone',
      occupiedUsername: 'bob',
    });
    await store.saveMemberSession({
      ...base,
      id: 's-stay-fail',
      cookieValue: deadCookie,
      status: 'occupied',
      occupiedHostname: 'Host-Stay',
      occupiedUsername: 'alice',
    });
    // 网页切换可能只有使用人、还没绑主机；长票换短票后探活失败也不能删
    await store.saveMemberSession({
      ...base,
      id: 's-user-only',
      cookieValue: deadCookie,
      status: 'reserved',
      occupiedHostname: null,
      occupiedUsername: 'alice',
    });

    globalThis.fetch = async (url, init) => {
      if (String(url).includes('/api/auth/me')) {
        const auth = init?.headers?.Cookie || init?.headers?.cookie || '';
        if (String(auth).includes('u-live')) {
          return new Response(JSON.stringify({ email: 'ok@example.com' }), { status: 200 });
        }
        return new Response(JSON.stringify({ error: 'not_authenticated' }), { status: 401 });
      }
      if (String(url).includes('/auth/logout')) {
        return new Response('{}', { status: 200 });
      }
      return realFetch(url, init);
    };

    const { probeMemberSeatTickets, occupySeat } = await import('../src/member-sessions.js');
    const first = await probeMemberSeatTickets('m-clean');
    assert.equal(first.probed, 3);
    assert.equal(first.dead, 3);
    assert.equal(first.deleted, 2);
    assert.equal(first.recycled.length, 2);
    assert.equal(await store.getMemberSession('s-idle-fail'), null);
    assert.equal(await store.getMemberSession('s-gone-dead'), null);
    assert.equal((await store.getMemberSession('s-stay-fail'))?.status, 'dead');
    assert.equal((await store.getMemberSession('s-user-only'))?.status, 'dead');
    assert.equal((await store.getMemberSession('s-user-only'))?.occupiedUsername, 'alice');

    await store.saveMemberSession({
      ...base,
      id: 's-stay-new',
      cookieValue: liveCookie,
      status: 'reserved',
      occupiedHostname: null,
      occupiedUsername: 'alice',
    });
    await occupySeat('s-stay-new', { hostname: 'Host-Stay', username: 'alice' });
    assert.equal((await store.getMemberSession('s-stay-fail'))?.status, 'dead');
    assert.equal((await store.getMemberSession('s-stay-new'))?.status, 'occupied');

    const second = await probeMemberSeatTickets('m-clean');
    assert.equal(second.deleted, 2);
    assert.equal(second.recycled.every((r) => r.reason === '使用人已领到新票'), true);
    assert.equal(await store.getMemberSession('s-stay-fail'), null);
    assert.equal(await store.getMemberSession('s-user-only'), null);
  } finally {
    globalThis.fetch = realFetch;
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    if (prevDriver === undefined) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await loadAppConfig();
    await rm(dir, { recursive: true, force: true });
  }
});

test('添加票据：待补且仍有使用人时另开一路，不顶替原票', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-add-seat-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 't.sqlite');
  const mkCookie = (jwtSub) =>
    buildCookieValue(
      'u-add',
      'eyJhbGciOiJub25lIn0.' +
        Buffer.from(JSON.stringify({ sub: `auth0|${jwtSub}`, exp: Math.floor(Date.now() / 1000) + 86400 })).toString(
          'base64url',
        ) +
        '.x',
    );
  const memberCookie = mkCookie('u-add');
  const deadCookie = mkCookie('u-dead-seat');
  const newCookie = mkCookie('u-new-seat');
  const realFetch = globalThis.fetch;
  try {
    await loadAppConfig();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    const store = await import('../src/store.js');
    await store.initStore();
    const added = await store.addMember({ displayName: '补票测', sessionToken: memberCookie });
    const now = new Date().toISOString();
    await store.saveMemberSession({
      id: 's-dead-occ',
      memberId: added.id,
      role: 'seat',
      cookieValue: deadCookie,
      refreshToken: null,
      tokenExpiresAt: now,
      status: 'dead',
      lastError: '会话已失效，需重新登录',
      occupiedHostname: 'RT-SZ-26082401',
      occupiedUsername: 'janehao',
      reservedUntil: null,
      ticketId: null,
      createdAt: now,
      updatedAt: now,
    });
    globalThis.fetch = async (url) => {
      if (String(url).includes('/api/auth/me')) {
        return new Response(JSON.stringify({ email: 'ok@example.com' }), { status: 200 });
      }
      return realFetch(url);
    };
    const { addSeatSession } = await import('../src/member-sessions.js');
    const saved = await addSeatSession(added.id, { cookieValue: newCookie });
    assert.notEqual(saved.id, 's-dead-occ');
    assert.equal(saved.status, 'idle');
    assert.equal(saved.cookieValue, newCookie);
    const kept = await store.getMemberSession('s-dead-occ');
    assert.equal(kept?.status, 'dead');
    assert.equal(kept?.occupiedUsername, 'janehao');
    assert.equal(kept?.cookieValue, deadCookie);
    const seats = (await store.listMemberSessions(added.id)).filter((r) => r.role === 'seat');
    assert.equal(seats.length, 2);
  } finally {
    globalThis.fetch = realFetch;
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    if (prevDriver === undefined) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await loadAppConfig();
    await rm(dir, { recursive: true, force: true });
  }
});

test('本人账号上报占用不补待补占位，旧占位行会清掉', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-fill-dead-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 't.sqlite');
  const liveJwt =
    'eyJhbGciOiJub25lIn0.' +
    Buffer.from(JSON.stringify({ sub: 'auth0|u-fill', exp: Math.floor(Date.now() / 1000) + 86400 })).toString(
      'base64url',
    ) +
    '.x';
  const liveCookie = buildCookieValue('u-fill', liveJwt);
  try {
    await loadAppConfig();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    const store = await import('../src/store.js');
    await store.initStore();
    const added = await store.addMember({ displayName: '补行测', sessionToken: liveCookie });
    const now = new Date().toISOString();
    await store.upsertAccountPresence('rt-sz-26082401', {
      memberId: added.id,
      hostname: 'RT-SZ-26082401',
      username: 'janehao',
      label: '郝艳珍',
      lastSeenAt: now,
    });
    await store.saveMemberSession({
      id: `missing-seat:${added.id}:rt-sz-26082401`,
      memberId: added.id,
      role: 'seat',
      cookieValue: `missing-seat:${added.id}:rt-sz-26082401`,
      refreshToken: null,
      tokenExpiresAt: null,
      status: 'dead',
      lastError: '原票据已丢失',
      occupiedHostname: 'RT-SZ-26082401',
      occupiedUsername: 'janehao',
      reservedUntil: null,
      ticketId: null,
      createdAt: now,
      updatedAt: now,
    });
    const { enrichMemberSessions, isMissingSeatCookie } = await import('../src/member-sessions.js');
    const filled = await enrichMemberSessions({ id: added.id });
    assert.equal(filled.sessions.some((s) => s.occupiedUsername === 'janehao'), false);
    assert.equal(filled.switchableDead, 0);
    assert.equal(
      (await store.listMemberSessions(added.id)).some((r) => isMissingSeatCookie(r.cookieValue)),
      false,
    );
  } finally {
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    if (prevDriver === undefined) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await loadAppConfig();
    await rm(dir, { recursive: true, force: true });
  }
});

test('待补票：上报仍在本账号就留下，上报已换号才自动释放', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-dead-report-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 't.sqlite');
  const deadCookie = buildCookieValue(
    'u-dead-report',
    'eyJhbGciOiJub25lIn0.' +
      Buffer.from(JSON.stringify({ sub: 'auth0|u-dead-report', exp: Math.floor(Date.now() / 1000) + 86400 })).toString(
        'base64url',
      ) +
      '.x',
  );
  const realFetch = globalThis.fetch;
  try {
    await loadAppConfig();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    const store = await import('../src/store.js');
    await store.initStore();
    const now = new Date().toISOString();
    await store.saveMemberSession({
      id: 's-report-stay',
      memberId: 'm-report',
      role: 'seat',
      cookieValue: deadCookie,
      refreshToken: null,
      tokenExpiresAt: now,
      status: 'dead',
      lastError: '会话已失效，需重新登录',
      occupiedHostname: 'Host-Stay',
      occupiedUsername: 'alice',
      reservedUntil: null,
      ticketId: null,
      createdAt: now,
      updatedAt: now,
    });
    await store.upsertAccountPresence('host-stay', {
      memberId: 'm-other',
      hostname: 'Host-Stay',
      username: 'alice',
      label: 'alice',
      lastSeenAt: now,
    });
    await store.insertReportEvent({
      id: 'r-stay',
      createdAt: now,
      operatorUsername: 'alice',
      memberId: 'm-report',
      hostname: 'Host-Stay',
      ok: true,
    });
    globalThis.fetch = async (url) => {
      if (String(url).includes('/auth/logout')) return new Response('{}', { status: 200 });
      return realFetch(url);
    };
    const { probeMemberSeatTickets } = await import('../src/member-sessions.js');
    const kept = await probeMemberSeatTickets('m-report');
    assert.equal(kept.deleted, 0);
    assert.equal((await store.getMemberSession('s-report-stay'))?.status, 'dead');

    await store.insertReportEvent({
      id: 'r-left',
      createdAt: new Date(Date.now() + 1000).toISOString(),
      operatorUsername: 'alice',
      memberId: 'm-other',
      hostname: 'Host-Stay',
      ok: true,
    });
    const released = await probeMemberSeatTickets('m-report');
    assert.equal(released.deleted, 1);
    assert.equal(released.recycled[0]?.reason, '使用人已离开');
    assert.equal(await store.getMemberSession('s-report-stay'), null);
  } finally {
    globalThis.fetch = realFetch;
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    if (prevDriver === undefined) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await loadAppConfig();
    await rm(dir, { recursive: true, force: true });
  }
});

test('账号 24 小时电脑数：只做展示，不拦截使用；超额设备在详情里标记', async () => {
  const { switchBlockReason } = await import('../src/account-switch.js');
  const { computerNextSlotAt, computerQuotaFields, computerUsageDevices } = await import(
    '../src/computer-quota.js'
  );
  const usable = { lastSnapshot: { meters: { totalPercentUsed: 10 } }, computers24h: 6 };
  assert.equal(switchBlockReason(usable, { username: 'bob' }), null);
  assert.equal(switchBlockReason({ ...usable, computers24h: 9 }, { username: 'bob', isAdmin: true }), null);

  const mkEntry = (names, grokBotAt = null) => ({
    hosts: new Map(
      names.map((name, idx) => [
        name.toLowerCase(),
        { hostname: name, users: new Set([`u-${name.toLowerCase()}`]), lastAt: (idx + 1) * 1000 },
      ]),
    ),
    users: new Set(names.map((n) => `u-${n.toLowerCase()}`)),
    grokBotAt,
  });

  const full = mkEntry(['a', 'b', 'c', 'd', 'e', 'f']);

  // 超限 8/6：仅最近活跃的 c..h 共 6 台放行，最早未活跃的 a、b 标为超额
  const over = mkEntry(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
  assert.equal(computerQuotaFields(over).computers24h, 8);
  assert.deepEqual(
    computerUsageDevices(over).filter((d) => !d.inQuota).map((d) => d.hostname),
    ['b', 'a'],
  );

  // Grok Bot 占一台：6 台电脑 + Grok Bot = 7/6，主机只剩最近 5 个槽位
  const withBot = mkEntry(['a', 'b', 'c', 'd', 'e', 'f'], 9000);

  // 何时能加人：未满为 null；满 6/6 等最久未用的一台滑出；8/6 要滑出 3 台才降到 5
  const DAY = 24 * 3600_000;
  assert.equal(computerNextSlotAt(mkEntry(['a', 'b'])), null);
  assert.equal(computerNextSlotAt(full), new Date(1000 + DAY).toISOString());
  assert.equal(computerNextSlotAt(over), new Date(3000 + DAY).toISOString());
  assert.equal(computerNextSlotAt(withBot), new Date(2000 + DAY).toISOString());
  const devices = computerUsageDevices(full, { inUseHosts: new Set(['f']) });
  assert.equal(devices.find((d) => d.hostname === 'f').inUse, true);
  assert.equal(devices.find((d) => d.hostname === 'a').inUse, false);
  assert.equal(devices.find((d) => d.hostname === 'a').releaseAt, new Date(1000 + DAY).toISOString());
});

test('loadComputerUsage：hook 或 IDE 上报占名额，刚切入未上报占位 30 分钟，已离开或超时不算', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-computers-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 't.sqlite');
  try {
    await loadAppConfig();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    const store = await import('../src/store.js');
    await store.initStore();
    const nowMs = Date.now();
    const at = (hoursAgo) => new Date(nowMs - hoursAgo * 3600_000).toISOString();
    const report = (id, hoursAgo, hostname, ok, hook = true) =>
      store.insertReportEvent({
        id,
        createdAt: at(hoursAgo),
        operatorUsername: 'alice',
        memberId: 'm1',
        hostname,
        pluginBuild: hook ? 'cursor-hook' : 'ide',
        ok,
      });
    await report('r1', 1, 'PC-A', true, false);
    await report('r2', 2, 'pc-a', true);
    await report('r3', 3, 'PC-B', true);
    await report('r4', 4, 'PC-C', false);
    await report('r5', 30, 'PC-OLD', true);
    await report('r6', 1, 'PC-IDE', true, false);
    const log = (hoursAgo, hostname, status) =>
      store.insertSwitchLog({
        id: `sw-${hostname}`,
        operatorUsername: 'bob',
        memberId: 'm1',
        hostname,
        status,
        createdAt: at(hoursAgo),
      });
    await log(5, 'PC-D', 'success');
    await log(6, 'PC-E', 'failed');
    await log(0.1, 'PC-F', 'success');
    await log(0.1, 'PC-G', 'success');
    await store.upsertAccountPresence('pc-f', {
      memberId: 'm1',
      hostname: 'PC-F',
      username: 'bob',
      label: 'bob',
      lastSeenAt: at(0.1),
    });
    const usageEvent = (id, model, hoursAgo) => ({
      id,
      timestamp: nowMs - hoursAgo * 3600_000,
      model,
      kind: 'k',
      kindLabel: 'Included',
      isTokenBasedCall: true,
      inputTokens: 10,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 10,
      costLabel: 'Included',
    });
    await store.upsertUsageEvents('m1', [
      usageEvent('e1', 'grok-bot-default', 2),
      usageEvent('e2', 'grok-4.7-high', 1),
    ]);
    await store.upsertUsageEvents('m2', [usageEvent('e3', 'grok-bot-automation', 30)]);
    const { loadComputerUsage, computerQuotaFields, computerUsageDevices } = await import(
      '../src/computer-quota.js'
    );
    const usage = await loadComputerUsage({ fresh: true, nowMs });
    const fields = computerQuotaFields(usage.get('m1'));
    assert.equal(fields.computers24h, 5);
    assert.ok(fields.computerHosts24h.includes('Grok Bot'));
    assert.equal(fields.hookReports24h, 2);
    assert.equal(fields.ideReports24h, 2);
    const devices = computerUsageDevices(usage.get('m1'));
    // PC-D 切入 5 小时仍无上报、PC-G 已离开席位，均不占名额；PC-IDE 只有 IDE 定时上报也算
    assert.deepEqual(
      devices.map((d) => d.hostname),
      ['PC-F', 'PC-A', 'PC-IDE', 'Grok Bot', 'PC-B'],
    );
    assert.equal(computerQuotaFields(usage.get('m2')).computers24h, 0);
    assert.equal(computerQuotaFields(usage.get('m2')).hookReports24h, 0);
    assert.equal(computerQuotaFields(usage.get('m2')).ideReports24h, 0);

    // 管理员删除 PC-A 的使用记录后不再占名额，24 小时外的旧记录保留
    await store.deleteHostActivitySince('m1', 'pc-a', at(24));
    const afterDelete = await loadComputerUsage({ fresh: true, nowMs });
    assert.deepEqual(
      computerUsageDevices(afterDelete.get('m1')).map((d) => d.hostname),
      ['PC-F', 'PC-IDE', 'Grok Bot', 'PC-B'],
    );
    assert.equal(computerQuotaFields(afterDelete.get('m1')).hookReports24h, 1);
    assert.equal(computerQuotaFields(afterDelete.get('m1')).ideReports24h, 1);
    assert.ok((await store.listReportHostsSince(at(48))).some((r) => r.hostname === 'PC-OLD'));
  } finally {
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    if (prevDriver === undefined) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await loadAppConfig();
    await rm(dir, { recursive: true, force: true });
  }
});

test('使用审批：录入人/管理员/指定使用人免审批，指定后名单外非管理员不能用，开关可关闭', async () => {
  const { assigneeBlockReason, needsSwitchApproval, effectiveApprovalStatus, approverOf, canReviewApproval } =
    await import('../src/switch-approval.js');
  const { switchBlockReason } = await import('../src/account-switch.js');
  await loadAppConfig();
  const member = { addedBy: 'Owner', assignedUsers: [] };
  assert.equal(needsSwitchApproval(member, { username: 'bob' }), true);
  assert.equal(needsSwitchApproval(member, { username: 'owner' }), false);
  assert.equal(needsSwitchApproval(member, { username: 'bob', isAdmin: true }), false);

  const assigned = { ...member, assignedUsers: ['Alice'] };
  assert.equal(needsSwitchApproval(assigned, { username: 'alice' }), false);
  assert.equal(assigneeBlockReason(assigned, { username: 'alice' }), '');
  assert.match(assigneeBlockReason(assigned, { username: 'bob' }), /共享使用人/);
  assert.match(assigneeBlockReason(assigned, { username: 'owner' }), /共享使用人/);
  assert.equal(assigneeBlockReason(assigned, { username: 'bob', isAdmin: true }), '');
  const usable = { ...assigned, lastSnapshot: { meters: { totalPercentUsed: 10 } } };
  assert.match(switchBlockReason(usable, { username: 'bob' }), /共享使用人/);
  assert.equal(switchBlockReason(usable, { username: 'alice' }), null);
  assert.equal(switchBlockReason(usable, { username: 'bob', isAdmin: true }), null);
  // 推荐不带使用人，指定了使用人的号不进推荐
  assert.match(switchBlockReason(usable), /共享使用人/);
  // 没有空闲票据时直接失败，不走审批
  assert.match(
    switchBlockReason({ ...usable, switchableTotal: 1, switchableIdle: 0 }, { username: 'alice' }),
    /添加票据，或稍后再试/,
  );
  // 既没票又不在名单时两条都提示，只处理一条仍用不了
  const bothBlocked = switchBlockReason(
    { ...usable, assignedUsers: ['Alice'], addedByLabel: 'Owner', switchableTotal: 1, switchableIdle: 0 },
    { username: 'bob' },
  );
  assert.match(bothBlocked, /添加票据，或稍后再试/);
  assert.match(bothBlocked, /共享使用人/);
  assert.match(bothBlocked, /录入人 Owner/);

  const nowMs = Date.parse('2026-12-23T12:00:00Z');
  const hoursAgo = (h) => new Date(nowMs - h * 3600_000).toISOString();
  assert.equal(effectiveApprovalStatus({ status: 'pending', createdAt: hoursAgo(1) }, nowMs), 'pending');
  assert.equal(effectiveApprovalStatus({ status: 'pending', createdAt: hoursAgo(25) }, nowMs), 'expired');
  assert.equal(
    effectiveApprovalStatus({ status: 'approved', createdAt: hoursAgo(30), decidedAt: hoursAgo(20) }, nowMs),
    'approved',
  );
  assert.equal(
    effectiveApprovalStatus({ status: 'approved', createdAt: hoursAgo(30), decidedAt: hoursAgo(25) }, nowMs),
    'expired',
  );

  const users = [{ username: 'owner' }, { username: 'gone', disabled: true }];
  assert.equal(approverOf(member, users), 'owner');
  assert.equal(canReviewApproval(member, { username: 'owner' }, users), true);
  assert.equal(canReviewApproval(member, { username: 'admin', isAdmin: true }, users), false);
  // 录入人禁用或缺失时交给管理员
  assert.equal(canReviewApproval({ addedBy: 'gone' }, { username: 'admin', isAdmin: true }, users), true);
  assert.equal(canReviewApproval({ addedBy: null }, { username: 'bob' }, users), false);

  const prev = process.env.SWITCH_APPROVAL;
  process.env.SWITCH_APPROVAL = 'false';
  try {
    await loadAppConfig();
    assert.equal(needsSwitchApproval(member, { username: 'bob' }), false);
  } finally {
    if (prev === undefined) delete process.env.SWITCH_APPROVAL;
    else process.env.SWITCH_APPROVAL = prev;
    await loadAppConfig();
  }
});

test('使用审批落库：重复申请复用，非录入人不能批，批准后用一次即作废；指定使用人可读写', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-approval-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 't.sqlite');
  try {
    await loadAppConfig();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    const store = await import('../src/store.js');
    await store.initStore();
    const { initUsers, createUser } = await import('../src/users.js');
    await initUsers();
    await createUser({ username: 'owner', password: 'owner-pass1' });
    await createUser({ username: 'bob', password: 'bob-pass1' });
    const jwt =
      'eyJhbGciOiJub25lIn0.' +
      Buffer.from(JSON.stringify({ sub: 'auth0|user_approval' })).toString('base64url') +
      '.x';
    const added = await store.addMember({
      displayName: '审批测',
      sessionToken: buildCookieValue('user_approval', jwt),
      addedBy: 'owner',
    });

    await store.setMemberAssignedUsers(added.id, ['bob']);
    assert.deepEqual((await store.getMemberInternal(added.id)).assignedUsers, ['bob']);
    assert.deepEqual((await store.listMembers()).find((m) => m.id === added.id).assignedUsers, ['bob']);
    await store.setMemberAssignedUsers(added.id, []);
    assert.deepEqual((await store.getMemberInternal(added.id)).assignedUsers, []);

    const approval = await import('../src/switch-approval.js');
    const first = await approval.requestSwitchApproval(added.id, 'bob');
    assert.equal(first.created, true);
    const again = await approval.requestSwitchApproval(added.id, 'bob');
    assert.equal(again.created, false);
    assert.equal(again.row.id, first.row.id);

    const ownerView = await approval.listApprovalsFor({ username: 'owner' });
    assert.deepEqual(ownerView.toReview.map((r) => r.id), [first.row.id]);
    assert.equal((await approval.listApprovalsFor({ username: 'admin', isAdmin: true })).toReview.length, 0);
    assert.equal((await approval.listApprovalsFor({ username: 'bob' })).mine[0].status, 'pending');

    await assert.rejects(
      () => approval.decideSwitchApproval(first.row.id, { approve: true, reviewer: { username: 'bob' } }),
      /只有账号录入人可以审批/,
    );
    assert.equal(await approval.findUsableApproval(added.id, 'bob'), null);
    await approval.decideSwitchApproval(first.row.id, { approve: true, reviewer: { username: 'owner' } });
    const usable = await approval.findUsableApproval(added.id, 'bob');
    assert.equal(usable?.id, first.row.id);
    await assert.rejects(
      () => approval.decideSwitchApproval(first.row.id, { approve: false, reviewer: { username: 'owner' } }),
      /已处理/,
    );

    await approval.markApprovalUsed(usable.id);
    assert.equal(await approval.findUsableApproval(added.id, 'bob'), null);
    assert.equal((await approval.requestSwitchApproval(added.id, 'bob')).created, true);
  } finally {
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    if (prevDriver === undefined) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await loadAppConfig();
    await rm(dir, { recursive: true, force: true });
  }
});

test('归档：只探测订阅，Free/票据失效恢复订阅才回池，重新添加也恢复', async () => {
  const {
    isPaidSubscription,
    shouldProbeSubscriptionOnly,
    shouldReviveArchived,
    shouldSkipUsageRefresh,
  } = await import('../src/member-archive.js');
  assert.equal(isPaidSubscription({ membershipType: 'pro', planName: 'Pro' }), true);
  assert.equal(isPaidSubscription({ membershipType: 'free', planName: 'Free' }), false);
  assert.equal(shouldProbeSubscriptionOnly({ archived: true, planName: 'Pro' }), true);
  assert.equal(shouldProbeSubscriptionOnly({ planName: 'Free' }), true);
  assert.equal(shouldProbeSubscriptionOnly({ planName: 'Pro' }), false);
  assert.equal(
    shouldSkipUsageRefresh({ lastError: '会话鉴权失效：用量摘要返回未认证', planName: 'Pro' }),
    true,
  );
  assert.equal(
    shouldSkipUsageRefresh({ archived: true, lastError: '会话鉴权失效：用量摘要返回未认证' }),
    false,
  );
  assert.equal(
    shouldReviveArchived(
      { archived: true, lastError: '会话鉴权失效', planName: 'Pro' },
      { membershipType: 'pro', planName: 'Pro' },
    ),
    true,
  );
  assert.equal(
    shouldReviveArchived(
      { archived: true, planName: 'Free', membershipType: 'free' },
      { membershipType: 'pro', planName: 'Pro' },
    ),
    true,
  );
  assert.equal(
    shouldReviveArchived(
      { archived: true, planName: 'Pro', membershipType: 'pro' },
      { membershipType: 'pro', planName: 'Pro' },
    ),
    false,
  );

  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-archive-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 't.sqlite');
  try {
    await loadAppConfig();
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    const store = await import('../src/store.js');
    await store.initStore();
    const jwt =
      'eyJhbGciOiJub25lIn0.' +
      Buffer.from(JSON.stringify({ sub: 'auth0|user_archive' })).toString('base64url') +
      '.x';
    const token = buildCookieValue('user_archive', jwt);
    const added = await store.addMember({
      displayName: '归档测',
      sessionToken: token,
      addedBy: 'admin',
    });
    const archived = await store.setMemberArchived(added.id, true);
    assert.equal(archived.archived, true);
    await store.savePlanProbe(added.id, { planName: 'Free', membershipType: 'free' });
    const probed = await store.getMemberInternal(added.id);
    assert.equal(probed.planName, 'Free');
    assert.equal(probed.membershipType, 'free');
    assert.equal(probed.archived, true);
    const restored = await store.addMember({
      displayName: '重新录入',
      sessionToken: token,
    });
    assert.equal(restored.id, added.id);
    assert.equal(restored.archived, false);
    assert.equal((await store.listMembers()).length, 1);
  } finally {
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    if (prevDriver === undefined) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await loadAppConfig();
    await rm(dir, { recursive: true, force: true });
  }
});

test('Hook 触发：只接受已知事件并截断字段', async () => {
  const { normalizeHookFire } = await import('../src/report-log.js');
  assert.equal(normalizeHookFire({ event: 'beforeSubmit' }), null);
  assert.deepEqual(
    normalizeHookFire({
      event: 'stop',
      hostname: 'PC-A',
      pluginVersion: '0.2.65',
      grokVersion: '3.36',
      email: 'a@x.com',
      tokenTotal: 15,
    }),
    {
      event: 'stop',
      hostname: 'PC-A',
      pluginVersion: '0.2.65',
      grokVersion: '3.36',
      email: 'a@x.com',
      tokenTotal: 15,
    },
  );
  assert.equal(normalizeHookFire({ event: 'sessionEnd' }).tokenTotal, 0);
  assert.equal(normalizeHookFire({ event: 'subagentStop', tokenTotal: -3 }).tokenTotal, 0);
  assert.equal(normalizeHookFire({ event: 'postToolUseFailure', tokens: 8 }).tokenTotal, 8);
  assert.equal(normalizeHookFire({ event: 'sessionStart', hostname: 'x'.repeat(200) }).hostname.length, 120);
});

test('Hook 触发 token：没有计数按 0，有则取输入加输出', async () => {
  const { hookFireTokenTotal } = await import('../extension/cursor-plugin/hooks/ctu-hook-report.mjs');
  assert.equal(hookFireTokenTotal({ status: 'aborted' }), 0);
  assert.equal(hookFireTokenTotal({ input_tokens: 12, output_tokens: 3 }), 15);
});

test('会话结束和工具中断只记触发日志，普通工具失败不记', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync, copyFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const http = await import('node:http');
  const { spawn } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');

  const home = mkdtempSync(path.join(tmpdir(), 'ctu-fire-only-'));
  const hooks = path.join(home, '.cursor', 'ctu-presence', 'hooks');
  const ext = path.join(home, '.cursor', 'extensions', 'poiig.cursor-team-usage-reporter-0.2.69');
  mkdirSync(hooks, { recursive: true });
  mkdirSync(ext, { recursive: true });
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'extension');
  copyFileSync(path.join(root, 'cursor-plugin', 'hooks', 'ctu-hook-report.mjs'), path.join(hooks, 'ctu-hook-report.mjs'));
  for (const name of ['presence-skip.mjs', 'ctu-file-log.mjs', 'presence-user-hooks.mjs', 'presence-hooks-config.mjs']) {
    copyFileSync(path.join(root, name), path.join(home, '.cursor', 'ctu-presence', name));
  }

  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      seen.push({ url: req.url, body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  writeFileSync(
    path.join(ext, 'build-info.json'),
    JSON.stringify({
      version: '0.2.69',
      apiBaseUrl: `http://127.0.0.1:${port}`,
      accessKey: 'k',
      operatorUsername: 'alice',
      operatorProof: 'p',
    }),
  );

  const runHook = async (payload) => {
    const child = spawn(process.execPath, [path.join(hooks, 'ctu-hook-report.mjs')], {
      env: { ...process.env, HOME: home, USERPROFILE: home, CTU_HOOK_SKIP_UPDATE: '1' },
      stdio: ['pipe', 'ignore', 'pipe'],
    });
    child.stdin.end(JSON.stringify(payload));
    const code = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });
    assert.equal(code, 0);
  };

  try {
    await runHook({ hook_event_name: 'postToolUseFailure', is_interrupt: false, user_email: 'alice@x.com' });
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(seen.filter((row) => row.url === '/api/agent/hook-fire').length, 0);

    await runHook({ hook_event_name: 'sessionEnd', user_email: 'alice@x.com' });
    await runHook({
      hook_event_name: 'postToolUseFailure',
      is_interrupt: true,
      input_tokens: 4,
      output_tokens: 1,
      user_email: 'alice@x.com',
    });
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && seen.filter((row) => row.url === '/api/agent/hook-fire').length < 2) {
      await new Promise((r) => setTimeout(r, 50));
    }
    const fires = seen.filter((row) => row.url === '/api/agent/hook-fire').map((row) => row.body);
    assert.equal(fires.some((row) => row.event === 'sessionEnd' && row.tokenTotal === 0), true);
    assert.equal(fires.some((row) => row.event === 'postToolUseFailure' && row.tokenTotal === 5), true);
    assert.equal(seen.some((row) => row.url === '/api/agent/report'), false);
  } finally {
    server.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('个人用量：stop 事件拆出缓存 token、去重并按模型汇总', async () => {
  const { turnUsageFromHook } = await import('../extension/cursor-plugin/hooks/ctu-hook-report.mjs');
  const { normalizeTurnUsage, summarizeTurnUsage, todayUsageByUser } = await import('../src/turn-usage.js');
  const { createSideDataApi } = await import('../src/store-side-data.js');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const now = Date.parse('2026-12-29T02:00:00.000Z');

  assert.equal(turnUsageFromHook({ status: 'aborted' }, now), null);
  const turn = turnUsageFromHook(
    { generation_id: 'g1', model: 'unknown', model_id: 'default', input_tokens: 32021, output_tokens: 526, cache_read_tokens: 6912 },
    now,
  );
  assert.equal(turn.model, 'default');
  const stale = { ...turn, turnId: 'old', at: new Date(now - 25 * 3600e3).toISOString() };
  const bad = { ...turn, turnId: 'bad', inputTokens: -1 };
  const [row, ...rest] = normalizeTurnUsage('alice', 'PC', [turn, stale, bad], now);
  assert.equal(rest.length, 0);
  assert.equal(row.model, 'auto');
  assert.equal(row.inputTokens, 25109);

  const other = normalizeTurnUsage('alice', 'PC', [{ ...turn, turnId: 'g2', model: 'grok-4.7', inputTokens: 10, cacheReadTokens: 0 }], now)[0];
  const summary = summarizeTurnUsage([other, row]);
  assert.equal(summary.totalTokens, 32547 + 536);
  assert.equal(summary.models[0].model, 'auto');

  const noon = new Date(2026, 11, 29, 12).getTime();
  const rec = (username, totalTokens, offsetH) => ({ username, totalTokens, at: new Date(noon - offsetH * 3600e3).toISOString() });
  const users = todayUsageByUser([rec('a', 10, 1), rec('b', 50, 2), rec('a', 5, 3), rec('c', 99, 13)], noon);
  assert.deepEqual(users.map((u) => [u.username, u.tokens, u.turns]), [['b', 50, 1], ['a', 15, 2]]);
  assert.equal(users[1].lastAt, rec('a', 0, 1).at);

  const dir = await mkdtemp(path.join(tmpdir(), 'ctu-turn-'));
  try {
    const store = createSideDataApi({ kind: 'file', dataDir: dir });
    const saved = { ...row, memberId: 'm1' };
    await store.insertTurnUsage([saved, saved, { ...other, tsMs: now - 25 * 3600e3 }], now - 24 * 3600e3);
    await store.insertTurnUsage([saved], now - 24 * 3600e3);
    assert.deepEqual(await store.listTurnUsage('alice', now - 24 * 3600e3), [saved]);
    assert.deepEqual(await store.listTurnUsageForMember('m1', now - 24 * 3600e3), [saved]);
    assert.deepEqual(await store.listTurnUsageRange(now, now + 1), [saved]);
    assert.deepEqual(await store.listTurnUsageRange(now - 1, now), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('stop Hook 本机落盘后由一个后台进程补发触发日志和用量', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readdirSync, copyFileSync } =
    await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const http = await import('node:http');
  const { spawn } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');

  const home = mkdtempSync(path.join(tmpdir(), 'ctu-stop-hook-'));
  const hooks = path.join(home, '.cursor', 'ctu-presence', 'hooks');
  const ext = path.join(home, '.cursor', 'extensions', 'poiig.cursor-team-usage-reporter-0.2.67');
  mkdirSync(hooks, { recursive: true });
  mkdirSync(ext, { recursive: true });
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'extension');
  copyFileSync(path.join(root, 'cursor-plugin', 'hooks', 'ctu-hook-report.mjs'), path.join(hooks, 'ctu-hook-report.mjs'));
  for (const name of ['presence-skip.mjs', 'ctu-file-log.mjs', 'presence-user-hooks.mjs', 'presence-hooks-config.mjs']) {
    copyFileSync(path.join(root, name), path.join(home, '.cursor', 'ctu-presence', name));
  }

  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      seen.push({ url: req.url, body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  writeFileSync(
    path.join(ext, 'build-info.json'),
    JSON.stringify({
      version: '0.2.67',
      apiBaseUrl: `http://127.0.0.1:${port}`,
      accessKey: 'k',
      operatorUsername: 'alice',
      operatorProof: 'p',
    }),
  );

  try {
    const child = spawn(process.execPath, [path.join(hooks, 'ctu-hook-report.mjs')], {
      env: { ...process.env, HOME: home, USERPROFILE: home, CTU_HOOK_SKIP_UPDATE: '1' },
      stdio: ['pipe', 'ignore', 'pipe'],
    });
    child.stdin.end(
      JSON.stringify({
        hook_event_name: 'stop',
        generation_id: 'g-stop-1',
        model: 'default',
        input_tokens: 12,
        output_tokens: 3,
        user_email: 'alice@x.com',
      }),
    );
    const code = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });
    assert.equal(code, 0);
    const pendingDir = path.join(home, '.cursor', 'ctu-presence', 'turn-usage');
    const pendingLeft = () =>
      existsSync(pendingDir) ? readdirSync(pendingDir).filter((n) => n.endsWith('.json')) : [];
    const deadline = Date.now() + 8000;
    // 服务端先记下请求再回 200，补发进程要等响应后才删本机文件
    while (
      Date.now() < deadline &&
      (seen.length < 2 || pendingLeft().length)
    ) {
      await new Promise((r) => setTimeout(r, 50));
    }
    const fire = seen.find((row) => row.url === '/api/agent/hook-fire' && row.body.event === 'stop');
    assert.equal(Boolean(fire), true);
    assert.equal(fire?.body.tokenTotal, 15);
    const usage = seen.find((row) => row.url === '/api/agent/turn-usage');
    assert.equal(usage?.body.turns?.[0]?.turnId, 'g-stop-1');
    assert.equal(usage?.body.turns?.[0]?.email, 'alice@x.com');
    assert.deepEqual(pendingLeft(), []);
  } finally {
    server.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('sessionStart 后台按登录票上报，缓存邮箱补上缺失的 hook 邮箱', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync, copyFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const http = await import('node:http');
  const { spawn } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const { DatabaseSync } = await import('node:sqlite');

  const home = mkdtempSync(path.join(tmpdir(), 'ctu-session-hook-'));
  const hooks = path.join(home, '.cursor', 'ctu-presence', 'hooks');
  const ext = path.join(home, '.cursor', 'extensions', 'poiig.cursor-team-usage-reporter-0.2.67');
  const dbDir =
    process.platform === 'darwin'
      ? path.join(home, 'Library', 'Application Support', 'Cursor', 'User', 'globalStorage')
      : process.platform === 'win32'
        ? path.join(home, 'AppData', 'Roaming', 'Cursor', 'User', 'globalStorage')
        : path.join(home, '.config', 'Cursor', 'User', 'globalStorage');
  mkdirSync(hooks, { recursive: true });
  mkdirSync(ext, { recursive: true });
  mkdirSync(dbDir, { recursive: true });
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'extension');
  copyFileSync(path.join(root, 'cursor-plugin', 'hooks', 'ctu-hook-report.mjs'), path.join(hooks, 'ctu-hook-report.mjs'));
  for (const name of ['presence-skip.mjs', 'ctu-file-log.mjs', 'presence-user-hooks.mjs', 'presence-hooks-config.mjs']) {
    copyFileSync(path.join(root, name), path.join(home, '.cursor', 'ctu-presence', name));
  }
  const db = new DatabaseSync(path.join(dbDir, 'state.vscdb'));
  db.exec('CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT)');
  const payload = Buffer.from(JSON.stringify({ sub: 'auth0|user_session', exp: Math.floor(Date.now() / 1000) + 3600 })).toString(
    'base64url',
  );
  db.prepare('INSERT INTO ItemTable (key, value) VALUES (?, ?)').run(
    'cursorAuth/accessToken',
    `eyJhbGciOiJub25lIn0.${payload}.x`,
  );
  db.prepare('INSERT INTO ItemTable (key, value) VALUES (?, ?)').run('cursorAuth/cachedEmail', 'session@x.com');
  db.prepare('INSERT INTO ItemTable (key, value) VALUES (?, ?)').run('cursorAuth/stripeMembershipAuthId', 'auth0|user_session');
  db.close();

  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      seen.push({ url: req.url, body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true,"member":{"id":"m-session"}}');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  writeFileSync(
    path.join(ext, 'build-info.json'),
    JSON.stringify({
      version: '0.2.67',
      apiBaseUrl: `http://127.0.0.1:${port}`,
      accessKey: 'k',
      operatorUsername: 'alice',
      operatorProof: 'p',
    }),
  );

  try {
    const child = spawn(process.execPath, [path.join(hooks, 'ctu-hook-report.mjs')], {
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        APPDATA: path.join(home, 'AppData', 'Roaming'),
        CTU_HOOK_SKIP_UPDATE: '1',
      },
      stdio: ['pipe', 'ignore', 'pipe'],
    });
    child.stdin.end(JSON.stringify({ hook_event_name: 'sessionStart', session_id: 's1' }));
    const code = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });
    assert.equal(code, 0);
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && seen.filter((row) => row.url === '/api/agent/report' || row.url === '/api/agent/hook-fire').length < 2) {
      await new Promise((r) => setTimeout(r, 50));
    }
    const report = seen.find((row) => row.url === '/api/agent/report');
    const fire = seen.find((row) => row.url === '/api/agent/hook-fire');
    assert.equal(report?.body.userId, 'user_session');
    assert.equal(report?.body.email, 'session@x.com');
    assert.equal(fire?.body.event, 'sessionStart');
    assert.equal(fire?.body.email, 'session@x.com');
  } finally {
    server.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('Hook 升级后不沿用旧扩展目录的 build-info 缓存', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, copyFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const http = await import('node:http');
  const { spawn } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');

  const home = mkdtempSync(path.join(tmpdir(), 'ctu-build-info-cache-'));
  const hooks = path.join(home, '.cursor', 'ctu-presence', 'hooks');
  const oldExt = path.join(home, '.cursor', 'extensions', 'poiig.cursor-team-usage-reporter-0.2.66');
  const newExt = path.join(home, '.cursor', 'extensions', 'poiig.cursor-team-usage-reporter-0.2.68');
  mkdirSync(hooks, { recursive: true });
  mkdirSync(oldExt, { recursive: true });
  mkdirSync(newExt, { recursive: true });
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'extension');
  copyFileSync(path.join(root, 'cursor-plugin', 'hooks', 'ctu-hook-report.mjs'), path.join(hooks, 'ctu-hook-report.mjs'));
  for (const name of ['presence-skip.mjs', 'ctu-file-log.mjs', 'presence-user-hooks.mjs', 'presence-hooks-config.mjs']) {
    copyFileSync(path.join(root, name), path.join(home, '.cursor', 'ctu-presence', name));
  }

  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      seen.push({ url: req.url, body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const info = (version) =>
    JSON.stringify({
      version,
      apiBaseUrl: `http://127.0.0.1:${port}`,
      accessKey: 'k',
      operatorUsername: 'alice',
      operatorProof: 'p',
    });
  writeFileSync(path.join(oldExt, 'build-info.json'), info('0.2.66'));
  writeFileSync(path.join(newExt, 'build-info.json'), info('0.2.68'));
  writeFileSync(path.join(home, '.cursor', 'ctu-presence', 'build-info.json'), info('0.2.68'));
  writeFileSync(path.join(home, '.cursor', 'ctu-presence', 'build-info.path'), `${path.join(oldExt, 'build-info.json')}\n`);

  try {
    const child = spawn(process.execPath, [path.join(hooks, 'ctu-hook-report.mjs')], {
      env: { ...process.env, HOME: home, USERPROFILE: home, CTU_HOOK_FIRE: 'stop', CTU_HOOK_SKIP_UPDATE: '1' },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    const code = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });
    assert.equal(code, 0);
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && !seen.some((row) => row.url === '/api/agent/hook-fire')) {
      await new Promise((r) => setTimeout(r, 50));
    }
    const fire = seen.find((row) => row.url === '/api/agent/hook-fire');
    assert.equal(fire?.body.pluginVersion, '0.2.68');
    const cachedPath = readFileSync(path.join(home, '.cursor', 'ctu-presence', 'build-info.path'), 'utf8').trim();
    assert.notEqual(cachedPath, path.join(oldExt, 'build-info.json'));
    assert.equal(JSON.parse(readFileSync(cachedPath, 'utf8')).version, '0.2.68');
  } finally {
    server.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('日志分页：按页取应用日志，Hook 检查筛选后仍能计总数', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');
  const { buildAppLogRow } = await import('../src/store-side-data.js');
  const dir = await mkdtemp(pathMod.join(tmpdir(), 'ctu-log-page-'));
  const prevDriver = process.env.STORE_DRIVER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.STORE_DRIVER = 'sqlite';
  process.env.SQLITE_PATH = pathMod.join(dir, 't.sqlite');
  try {
    await loadAppConfig();
    const store = await import('../src/store-sqlite.js');
    await store.close().catch(() => {});
    await store.init();
    const rows = [
      ['Hook触发', { 事件: 'stop' }, '2026-12-30T01:00:00.000Z'],
      ['Hook触发', { 事件: 'sessionStart' }, '2026-12-30T01:01:00.000Z'],
      ['Hook校验', { 结果: '通过', 使用人: 'a' }, '2026-12-30T01:02:00.000Z'],
      ['Hook校验', { 结果: '失败', 使用人: 'b' }, '2026-12-30T01:03:00.000Z'],
      ['Hook校验', { 步骤: '拒绝', 原因: 'proof' }, '2026-12-30T01:04:00.000Z'],
      ['插件升级', { 结果: '成功' }, '2026-12-30T01:05:00.000Z'],
    ];
    for (const [action, fields, createdAt] of rows) {
      const row = buildAppLogRow(action, fields, `[${createdAt}] [${action}]`);
      row.createdAt = createdAt;
      await store.insertAppLog(row);
    }
    assert.equal(await store.countAppLogs(['Hook触发']), 2);
    const page1 = await store.listAppLogs(1, ['Hook触发'], 0);
    const page2 = await store.listAppLogs(1, ['Hook触发'], 1);
    assert.equal(page1.length, 1);
    assert.equal(page2.length, 1);
    assert.equal(page1[0].fields['事件'], 'sessionStart');
    assert.equal(page2[0].fields['事件'], 'stop');
    assert.equal(await store.countAppLogs(['Hook触发'], '', { event: 'stop' }), 1);
    const onlyStop = await store.listAppLogs(10, ['Hook触发'], 0, '', { event: 'stop' });
    assert.equal(onlyStop.length, 1);
    assert.equal(onlyStop[0].fields['事件'], 'stop');
    assert.equal(await store.countAppLogs(['Hook校验'], 'ok'), 1);
    assert.equal(await store.countAppLogs(['Hook校验'], 'fail'), 2);
    const byUser = await store.listAppLogs(10, ['Hook校验'], 0, '', { users: ['a'] });
    assert.equal(byUser.length, 1);
    assert.equal(byUser[0].fields['使用人'], 'a');
    const failed = await store.listAppLogs(10, ['Hook校验'], 0, 'fail');
    assert.equal(failed.length, 2);
    assert.equal(failed[0].fields['步骤'], '拒绝');

    await store.insertSwitchLog({
      id: 's1',
      createdAt: '2026-12-30T02:00:00.000Z',
      operatorUsername: 'alice',
      memberId: 'm1',
      usageTotalPercent: 10,
      status: 'success',
    });
    await store.insertSwitchLog({
      id: 's2',
      createdAt: '2026-12-30T03:00:00.000Z',
      operatorUsername: 'bob',
      memberId: 'm1',
      usageTotalPercent: 18,
      status: 'success',
    });
    assert.equal(await store.countSwitchLogs(), 2);
    const older = await store.listSwitchLogs({ limit: 1, offset: 1 });
    assert.equal(older[0].id, 's1');
    assert.equal(await store.countSwitchLogs({ q: 'alice' }), 1);
    const aliceSwitch = await store.listSwitchLogs({ limit: 10, search: { q: 'alice' } });
    assert.equal(aliceSwitch.length, 1);
    assert.equal(aliceSwitch[0].id, 's1');
    const next = await store.findNextSwitchLog('m1', '2026-12-30T02:00:00.000Z');
    assert.equal(next?.id, 's2');
    assert.equal(next?.usageTotalPercent, 18);
  } finally {
    const sqlite = await import('../src/store-sqlite.js');
    await sqlite.close().catch(() => {});
    if (prevDriver === undefined) delete process.env.STORE_DRIVER;
    else process.env.STORE_DRIVER = prevDriver;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    await loadAppConfig();
    await rm(dir, { recursive: true, force: true });
  }
});

test('分页跳页：页码收进 1 到总页数', async () => {
  const { clampPagerPage } = await import('../public/shared.js');
  assert.equal(clampPagerPage('3', 150, 1), 3);
  assert.equal(clampPagerPage('0', 150, 4), 1);
  assert.equal(clampPagerPage('999', 150, 4), 150);
  assert.equal(clampPagerPage('', 150, 4), 4);
  assert.equal(clampPagerPage('x', 150, 4), 4);
});
