/**
 * 多账号列表：紧凑卡片、隐私模式、导出；详情跳转独立页面。
 */

import {
  accountIdentity,
  accountToastTitle,
  assigneeDeniedReason,
  busySeatTicketReason,
  combineUseBlockReasons,
  noSeatTicketReason,
  api,
  computeUsagePace,
  isOkAccountFlags,
  createToast,
  daysUntil,
  deltaVsYesterday,
  downloadText,
  escapeHtml,
  fieldForProgressLabel,
  formatAgo,
  formatDateTime,
  formatDeltaVsYesterday,
  formatPlanLabel,
  formatMemberSeatAdvice,
  formatSeatTicketCatalog,
  formatSpendPart,
  formatTokens,
  isFreePlan,
  isSyntheticBillingWindow,
  paidSubscriptionCycle,
  isSessionRejected,
  isTokenExpiringSoon,
  needsReauth,
  loadSettings,
  money,
  TOKEN_EXPIRY_WARN_DAYS,
  todayUsagePercent,
  usageAccountHtml,
  formatOperatorLabel,
  switchStatusClass,
  switchStatusLabel,
  planBadgeClass,
  planTierRank,
  renderBarChart,
  renderHorizontalBars,
  renderLineChart,
  resolveSpendRow,
  saveSettings,
  setBusy,
  renderPager,
  ACCOUNTS_HASH_KEY,
  downloadUserRules,
  fetchUserRules,
  renderMarkdown,
  userRulesMarkdown,
} from './shared.js';
import { featureTourOpen, maybeStartFeatureTour, resetFeatureTours } from './guide.js';

const els = {
  summary: document.getElementById('summary'),
  list: document.getElementById('memberList'),
  empty: document.getElementById('emptyState'),
  dialog: document.getElementById('memberDialog'),
  forcePasswordDialog: document.getElementById('forcePasswordDialog'),
  changePasswordDialog: document.getElementById('changePasswordDialog'),
  changeCurrentPassword: document.getElementById('changeCurrentPassword'),
  changeNewPassword: document.getElementById('changeNewPassword'),
  changeNewPassword2: document.getElementById('changeNewPassword2'),
  changePasswordError: document.getElementById('changePasswordError'),
  btnUserMenu: document.getElementById('btnUserMenu'),
  userMenu: document.getElementById('userMenu'),
  userAvatar: document.getElementById('userAvatar'),
  btnChangePassword: document.getElementById('btnChangePassword'),
  btnChangePasswordClose: document.getElementById('btnChangePasswordClose'),
  btnChangePasswordCancel: document.getElementById('btnChangePasswordCancel'),
  btnSavePassword: document.getElementById('btnSavePassword'),
  forcePluginGateDialog: document.getElementById('forcePluginGateDialog'),
  forcePluginGateLede: document.getElementById('forcePluginGateLede'),
  forcePluginGateReasons: document.getElementById('forcePluginGateReasons'),
  forcePluginGateAccount: document.getElementById('forcePluginGateAccount'),
  forcePluginGateError: document.getElementById('forcePluginGateError'),
  forcePluginGateStatus: document.getElementById('forcePluginGateStatus'),
  btnForcePluginGate: document.getElementById('btnForcePluginGate'),
  btnForcePluginGateManual: document.getElementById('btnForcePluginGateManual'),
  onboardingDialog: document.getElementById('onboardingDialog'),
  onboardingKicker: document.getElementById('onboardingKicker'),
  onboardingTitle: document.getElementById('onboardingTitle'),
  onboardingCount: document.getElementById('onboardingCount'),
  onboardingProgress: document.getElementById('onboardingProgress'),
  onboardingContent: document.getElementById('onboardingContent'),
  displayName: document.getElementById('fieldDisplayName'),
  skipExpiring: document.getElementById('fieldSkipExpiring'),
  skipExpiringRow: document.getElementById('memberSkipExpiringRow'),
  oauthLoginHint: document.getElementById('oauthLoginHint'),
  dialogTitle: document.getElementById('dialogTitle'),
  toast: document.getElementById('toast'),
  searchInput: document.getElementById('searchInput'),
  sortBy: document.getElementById('sortBy'),
  privacyMode: document.getElementById('privacyMode'),
  currentUsername: document.getElementById('currentUsername'),
  forceNewPassword: document.getElementById('forceNewPassword'),
  forceNewPassword2: document.getElementById('forceNewPassword2'),
  forcePasswordError: document.getElementById('forcePasswordError'),
  tabAccounts: document.getElementById('tabAccounts'),
  approvalPanel: document.getElementById('approvalPanel'),
  assigneeDialog: document.getElementById('assigneeDialog'),
  assigneeDialogTitle: document.getElementById('assigneeDialogTitle'),
  assigneeDialogBody: document.getElementById('assigneeDialogBody'),
  btnAssigneeDialogClose: document.getElementById('btnAssigneeDialogClose'),
  btnAssigneeDialogCancel: document.getElementById('btnAssigneeDialogCancel'),
  btnAssigneeDialogSave: document.getElementById('btnAssigneeDialogSave'),
  tabCalendar: document.getElementById('tabCalendar'),
  tabReports: document.getElementById('tabReports'),
  tabLogs: document.getElementById('tabLogs'),
  tabUsers: document.getElementById('tabUsers'),
  calGrid: document.getElementById('calGrid'),
  calTitle: document.getElementById('calTitle'),
  calHint: document.getElementById('calHint'),
  calShowStart: document.getElementById('calShowStart'),
  calShowEnd: document.getElementById('calShowEnd'),
  btnCalPrev: document.getElementById('btnCalPrev'),
  btnCalNext: document.getElementById('btnCalNext'),
  btnCalToday: document.getElementById('btnCalToday'),
  tabHelp: document.getElementById('tabHelp'),
  btnAdd: document.getElementById('btnAdd'),
  btnEmptyAdd: document.getElementById('btnEmptyAdd'),
  btnRefreshAll: document.getElementById('btnRefreshAll'),
  btnRestoreLocal: document.getElementById('btnRestoreLocal'),
  btnSwitchRecommended: document.getElementById('btnSwitchRecommended'),
  btnExport: document.getElementById('btnExport'),
  btnNotifyTest: document.getElementById('btnNotifyTest'),
  btnForceChangePassword: document.getElementById('btnForceChangePassword'),
  btnGuidePrev: document.getElementById('btnGuidePrev'),
  btnGuideNext: document.getElementById('btnGuideNext'),
  btnSkipGuide: document.getElementById('btnSkipGuide'),
  btnRestartGuide: document.getElementById('btnRestartGuide'),
  btnLogout: document.getElementById('btnLogout'),
  btnHelp: document.getElementById('btnHelp'),
  btnSaveMember: document.getElementById('btnSaveMember'),
  btnSaveDisplayNameOnly: document.getElementById('btnSaveDisplayNameOnly'),
  btnDialogClose: document.getElementById('btnDialogClose'),
  btnDialogCancel: document.getElementById('btnDialogCancel'),
  slotDialog: document.getElementById('slotDialog'),
  slotDialogTitle: document.getElementById('slotDialogTitle'),
  slotDialogHint: document.getElementById('slotDialogHint'),
  slotDialogBody: document.getElementById('slotDialogBody'),
  btnSlotDialogClose: document.getElementById('btnSlotDialogClose'),
  btnSlotDialogDismiss: document.getElementById('btnSlotDialogDismiss'),
  btnSlotDialogAdd: document.getElementById('btnSlotDialogAdd'),
  btnSlotDialogBack: document.getElementById('btnSlotDialogBack'),
  oauthResultDialog: document.getElementById('oauthResultDialog'),
  oauthResultTitle: document.getElementById('oauthResultTitle'),
  oauthResultBody: document.getElementById('oauthResultBody'),
  btnOauthResultClose: document.getElementById('btnOauthResultClose'),
  btnOauthResultDismiss: document.getElementById('btnOauthResultDismiss'),
  btnOauthResultDetail: document.getElementById('btnOauthResultDetail'),
  todayRankDialog: document.getElementById('todayRankDialog'),
  todayRankBody: document.getElementById('todayRankBody'),
  btnTodayRankClose: document.getElementById('btnTodayRankClose'),
  btnTodayRankCancel: document.getElementById('btnTodayRankCancel'),
  rulesDialog: document.getElementById('rulesDialog'),
  rulesTitle: document.getElementById('rulesTitle'),
  rulesBody: document.getElementById('rulesBody'),
  btnRulesDownload: document.getElementById('btnRulesDownload'),
  btnRulesClose: document.getElementById('btnRulesClose'),
  btnRulesCancel: document.getElementById('btnRulesCancel'),
  settingsDialog: document.getElementById('settingsDialog'),
  settingsEnvText: document.getElementById('settingsEnvText'),
  settingsHint: document.getElementById('settingsHint'),
  settingsError: document.getElementById('settingsError'),
  btnSettings: document.getElementById('btnSettings'),
  btnSettingsSave: document.getElementById('btnSettingsSave'),
  btnSettingsClose: document.getElementById('btnSettingsClose'),
  btnSettingsCancel: document.getElementById('btnSettingsCancel'),
  switchLogBody: document.getElementById('switchLogBody'),
  reportLogBody: document.getElementById('reportLogBody'),
  hookFireLogBody: document.getElementById('hookFireLogBody'),
  hookCheckLogBody: document.getElementById('hookCheckLogBody'),
  hookCheckFilter: document.getElementById('hookCheckFilter'),
  hookFireFilter: document.getElementById('hookFireFilter'),
  logsSearch: document.getElementById('logsSearch'),
  upgradeLogBody: document.getElementById('upgradeLogBody'),
  loginLogBody: document.getElementById('loginLogBody'),
  refreshLogBody: document.getElementById('refreshLogBody'),
  accountLogBody: document.getElementById('accountLogBody'),
  opsLogBody: document.getElementById('opsLogBody'),
  logsPager: document.getElementById('logsPager'),
  btnRefreshLogs: document.getElementById('btnRefreshLogs'),
  btnRefreshReports: document.getElementById('btnRefreshReports'),
  chartTeamUsage: document.getElementById('chartTeamUsage'),
  chartSwitchDaily: document.getElementById('chartSwitchDaily'),
  chartAccountUsageMonthly: document.getElementById('chartAccountUsageMonthly'),
  chartAccountUsageWeekly: document.getElementById('chartAccountUsageWeekly'),
  chartSwitchByUser: document.getElementById('chartSwitchByUser'),
  reportKpis: document.getElementById('reportKpis'),
  subscriptionReportNote: document.getElementById('subscriptionReportNote'),
  subscriptionReportTable: document.getElementById('subscriptionReportTable'),
  chartTeamTokens: document.getElementById('chartTeamTokens'),
  chartTeamSpend: document.getElementById('chartTeamSpend'),
  chartTeamRequests: document.getElementById('chartTeamRequests'),
  chartAccountPaceMonthly: document.getElementById('chartAccountPaceMonthly'),
  chartAccountPaceWeekly: document.getElementById('chartAccountPaceWeekly'),
  chartAccountTokensMonthly: document.getElementById('chartAccountTokensMonthly'),
  chartAccountTokensWeekly: document.getElementById('chartAccountTokensWeekly'),
  chartTodayModels: document.getElementById('chartTodayModels'),
  presenceReportNote: document.getElementById('presenceReportNote'),
  presenceReportKpis: document.getElementById('presenceReportKpis'),
  presenceDailyTable: document.getElementById('presenceDailyTable'),
  chartPresenceDailyIde: document.getElementById('chartPresenceDailyIde'),
  chartPresenceDailyHook: document.getElementById('chartPresenceDailyHook'),
  chartPresenceHourIde: document.getElementById('chartPresenceHourIde'),
  chartPresenceHourHook: document.getElementById('chartPresenceHourHook'),
  presenceHourTable: document.getElementById('presenceHourTable'),
  presenceUserTable: document.getElementById('presenceUserTable'),
  presenceHostTable: document.getElementById('presenceHostTable'),
  presenceAnomalyTable: document.getElementById('presenceAnomalyTable'),
  presenceAnomalyCard: document.getElementById('presenceAnomalyCard'),
  prevCycleReportNote: document.getElementById('prevCycleReportNote'),
  prevCycleReportKpis: document.getElementById('prevCycleReportKpis'),
  prevCycleCohorts: document.getElementById('prevCycleCohorts'),
  prevCycleDrillFilters: document.getElementById('prevCycleDrillFilters'),
  chartPrevWeeklyTokens: document.getElementById('chartPrevWeeklyTokens'),
  chartPrevMonthlyTokens: document.getElementById('chartPrevMonthlyTokens'),
  chartPrevCycleModels: document.getElementById('chartPrevCycleModels'),
  prevCycleAccountTable: document.getElementById('prevCycleAccountTable'),
  btnPreloadPrevCycle: document.getElementById('btnPreloadPrevCycle'),
  statusFilter: document.getElementById('statusFilter'),
  userTableBody: document.getElementById('userTableBody'),
  userCount: document.getElementById('userCount'),
  userDialog: document.getElementById('userDialog'),
  userDialogTitle: document.getElementById('userDialogTitle'),
  fieldUsername: document.getElementById('fieldUsername'),
  fieldUserPassword: document.getElementById('fieldUserPassword'),
  fieldUserRole: document.getElementById('fieldUserRole'),
  btnAddUser: document.getElementById('btnAddUser'),
  btnInstallExtension: document.getElementById('btnInstallExtension'),
  installCommandDialog: document.getElementById('installCommandDialog'),
  installCommandTitle: document.getElementById('installCommandTitle'),
  installCommandHint: document.getElementById('installCommandHint'),
  installCommandText: document.getElementById('installCommandText'),
  btnCopyInstallCommand: document.getElementById('btnCopyInstallCommand'),
  btnInstallCommandClose: document.getElementById('btnInstallCommandClose'),
  btnInstallCommandCloseBottom: document.getElementById('btnInstallCommandCloseBottom'),
  btnSaveUser: document.getElementById('btnSaveUser'),
  btnUserDialogClose: document.getElementById('btnUserDialogClose'),
  btnUserDialogCancel: document.getElementById('btnUserDialogCancel'),
};

const toast = createToast(els.toast);

/** @type {object[]} */
let membersCache = [];
/** @type {object | null} */
let summaryCache = null;
/** @type {{ id?: string } | null} */
let editing = null;
let refreshingAll = false;
let settings = loadSettings();
let forcePasswordRequired = false;
/** 普通用户插件门禁：版本落后或近期未上报时不可关。 */
let pluginGateRequired = false;
/** @type {{ blocked?: boolean, reasons?: string[], latestVersion?: string|null } | null} */
let pluginGateState = null;
/** @type {{ email?: string|null, userId?: string|null, available?: boolean } | null} */
let currentCursorBridgeInfo = null;
let pluginGatePollTimer = null;
/** 自动更新已失败并提示过手动安装，避免轮询把提示冲掉。 */
let pluginGateManualPrompted = false;
/** @type {{ username: string, role: string, guideCompleted: boolean, guideSeen: string[] } | null} */
let currentUser = null;
/** @type {object[]} */
let switchLogsCache = [];
/** @type {object[]} */
let usersCache = [];
/** @type {'switches' | 'reports' | 'hookFires' | 'hookChecks' | 'upgrades' | 'refreshes' | 'accounts' | 'logins' | 'ops'} */
let activeLogKind = 'switches';
/** 日志页每页条数，避免一次拉几百上千条。 */
const LOGS_PAGE_SIZE = 20;
let logsPage = 1;
/** @type {'all' | 'ok' | 'fail'} */
let hookCheckResultFilter = 'all';
/** @type {'all' | 'stop' | 'sessionStart' | 'workspaceOpen' | 'sessionEnd' | 'subagentStop' | 'postToolUseFailure'} */
let hookFireEventFilter = 'all';
const HOOK_FIRE_FILTERS = new Set([
  'stop',
  'sessionStart',
  'workspaceOpen',
  'sessionEnd',
  'subagentStop',
  'postToolUseFailure',
]);
let logsSearchTimer = 0;
/** @type {object[]} */
let hookCheckLogsCache = [];
let recommendedSwitchId = null;
let currentCursorMemberId = null;
let currentCursorChecked = false;
let extensionMeta = null;
let localExtensionInfo = null;
let extensionInstallMode = 'install';
let onboardingStep = 0;
/** @type {'all' | 'ok' | 'speeding' | 'expiring' | 'error'} */
let accountStatusFilter = 'all';

/** 额度重置日临期阈值：剩余天数 ≤ 此值（含已到期）算「临期」；服务端 env 可改。 */
let EXPIRING_WITHIN_DAYS = 7;
/** 周订（The X / xAI）临期阈值；默认 4，避免整周都算临期。 */
let EXPIRING_WITHIN_DAYS_WEEKLY = 4;

/** 服务端 BLOCK_SPEEDING_SWITCH：开启后非临期的超速账号不可切换。 */
let serverBlockSpeedingSwitch = false;
function isAdmin() {
  return currentUser?.role === 'admin';
}

/** Free 套餐：归入异常，便于从可用池里清出去；报表也不计。 */
function isFreePlanMember(member) {
  return isFreePlan(member);
}

/** 额度已用尽（≥100%）→ 异常；含重置日当天 / 已过重置但尚未刷到新周期。 */
function isQuotaExhaustedInPeriod(member) {
  const used = usedPercent(member);
  return used != null && used >= 100;
}

/** 同步失败、Free，或额满 → 异常（不可切换，也不进临期）。归档号单独展示，不计入异常。 */
function isAbnormalMember(member) {
  if (member?.archived) return false;
  return (
    Boolean(member?.lastError) ||
    isFreePlanMember(member) ||
    isQuotaExhaustedInPeriod(member)
  );
}

/** 周额度账号（The X / xAI）。 */
function isWeeklyMember(member) {
  const snap = member?.lastSnapshot;
  return (
    snap?.plan?.includedUsagePeriod === 'INCLUDED_USAGE_PERIOD_WEEKLY' ||
    snap?.planMeters?.includedUsagePeriod === 'INCLUDED_USAGE_PERIOD_WEEKLY'
  );
}

/** 该账号适用的临期天数：周订用 WEEKLY 阈值。 */
function expiringWithinDaysFor(member) {
  return isWeeklyMember(member) ? EXPIRING_WITHIN_DAYS_WEEKLY : EXPIRING_WITHIN_DAYS;
}

/**
 * 非异常且额度周期在临期阈值内重置（含已到期）→ 临期。
 * 异常优先归异常，不重复计入临期；白名单账号永不判临期。
 */
function isExpiringMember(member) {
  if (!member || member.archived || member.skipExpiring || isAbnormalMember(member)) return false;
  const days = daysUntil(member.lastSnapshot?.window?.resetIso);
  return days != null && days <= expiringWithinDaysFor(member);
}

let maxComputers24h = 0;

/** 服务端 /api/switch-approvals：审批开关、我发起的（每个账号最新一条）与待我审批的。 */
let approvalsCache = { enabled: false, mine: [], toReview: [] };

/** @param {unknown} name */
function isMe(name) {
  const me = String(currentUser?.username || '').toLowerCase();
  return Boolean(me) && String(name || '').toLowerCase() === me;
}

/** 指定了使用人时名单外的人不能用；管理员走 switchBlockReasonForMe，不经这里。 */
function assigneeBlockReason(member) {
  const list = member?.assignedUsers || [];
  return list.length && !list.some(isMe) ? assigneeDeniedReason(member) : '';
}

/**
 * 与服务端 needsSwitchApproval 同口径：录入人本人、管理员、指定使用人免审批。
 * 免审批返回空串；否则 request=需发起，pending=待审批，approved=已批准可用一次。
 */
function approvalStateFor(member) {
  if (!approvalsCache.enabled || isAdmin() || !member) return '';
  if (isMe(member.addedBy) || (member.assignedUsers || []).some(isMe)) return '';
  const status = approvalsCache.mine.find((a) => a.memberId === member.id)?.status;
  return status === 'pending' || status === 'approved' ? status : 'request';
}

function switchBlockReason(member) {
  if (!member) return '账号不存在';
  if (member.archived) return '该账号已归档';
  const idleBlocked = idleTicketBlockReason(member);
  const assigneeBlocked = assigneeBlockReason(member);
  if (idleBlocked || assigneeBlocked) return combineUseBlockReasons(idleBlocked, assigneeBlocked);
  // 与临期/推送同一白名单：入名单即不可用
  if (member.skipExpiring) return '该账号在白名单中，禁止使用';
  if (isFreePlanMember(member)) return 'Free 套餐不可用，请换号';
  if (member.lastError) return '同步异常，请先更新 Token';
  const used = usedPercent(member);
  if (used == null) return '尚无额度数据，请先刷新';
  if (used >= 100) return '额度已用完';
  const alreadyHere = (member.activeUsers || []).some((user) => isMe(user.username));
  if (
    !alreadyHere &&
    member.maxUsers != null &&
    Number(member.activeUserCount || 0) >= Number(member.maxUsers)
  ) {
    return `使用人数已满（${member.activeUserCount}/${member.maxUsers}）`;
  }
  if (member.id === currentCursorMemberId) return '当前正在使用';
  // 临期号即使超速也可使用：重置在即，拦住会浪费剩余额度
  if (
    serverBlockSpeedingSwitch &&
    isSpeedingMember(member) &&
    !isExpiringMember(member)
  ) {
    return '账号超速，暂不可使用';
  }
  return '';
}

/** 可使用票据为 0 时给出提示文案；字段缺失时不拦，交给服务端复核。 */
function idleTicketBlockReason(member) {
  if (member?.switchableTotal == null) return '';
  if (Number(member.switchableIdle) > 0) return '';
  if (Number(member.switchableTotal)) return busySeatTicketReason(member);
  return noSeatTicketReason(member);
}

/**
 * 当前用户能否使用该号。管理员不受白名单 / 额满 / 席位 / 超速等策略限制，
 * 但没有可使用票据时同样不能发。推荐使用仍按普通规则挑。
 */
function switchBlockReasonForMe(member) {
  if (!member) return '账号不存在';
  if (member.archived) return '该账号已归档';
  if (!isAdmin()) return switchBlockReason(member);
  return member.id === currentCursorMemberId ? '当前正在使用' : '';
}

/** 正常 = 非异常、非临期、非超速。 */
function isOkMember(member) {
  if (member?.archived) return false;
  return isOkAccountFlags({
    abnormal: isAbnormalMember(member),
    expiring: isExpiringMember(member),
    speeding: isSpeedingMember(member),
  });
}

/** 超速：工作日节奏预计撑不到期末（与徽章「超速」同口径）；异常不计。 */
function isSpeedingMember(member) {
  if (!member || member.archived || isAbnormalMember(member)) return false;
  return computeUsagePace(member)?.status === 'danger';
}

/** 格式化切换时快照的 Total usage。 */
function formatUsageTotal(pct) {
  if (pct == null || Number.isNaN(Number(pct))) return '—';
  return `${Number(pct).toFixed(1)}%`;
}

/** 按角色显示/隐藏管理入口。 */
function applyRoleUi() {
  const admin = isAdmin();
  document.querySelectorAll('.admin-only').forEach((el) => {
    el.classList.toggle('hidden', !admin);
  });
  if (els.currentUsername) {
    const name = currentUser?.username || '—';
    els.currentUsername.textContent = admin ? `${name} · 管理员` : name;
    if (els.userAvatar) els.userAvatar.textContent = name === '—' ? '—' : name.slice(0, 1);
  }
  syncNotifyFab();
  void loadExtensionInstallState();
}

/**
 * 企微测推送只在账号页 + 临期筛选时以右侧悬浮出现。
 * @param {string} [view]
 */
function syncNotifyFab(view) {
  if (!els.btnNotifyTest) return;
  const onAccounts =
    view == null
      ? !els.tabAccounts?.classList.contains('hidden')
      : view === 'accounts';
  const show =
    isAdmin() && onAccounts && (accountStatusFilter === 'expiring' || accountStatusFilter === 'token');
  els.btnNotifyTest.classList.toggle('hidden', !show);
}

function usedPercent(member) {
  const snap = member.lastSnapshot;
  if (!snap) return null;
  const v =
    snap.meters?.primaryPercent ??
    snap.meters?.totalPercentUsed ??
    snap.meters?.quotaPercent ??
    snap.meters?.spendPercent;
  return v == null ? null : Number(v);
}

function remainingPercent(member) {
  const used = usedPercent(member);
  if (used == null) return null;
  return Math.max(0, Math.round((100 - used) * 10) / 10);
}

function resetMs(member) {
  const iso = member.lastSnapshot?.window?.resetIso;
  if (!iso) return Number.POSITIVE_INFINITY;
  const t = new Date(iso).getTime();
  return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t;
}

/** 与服务端 recommendSwitchMember 同口径：按消耗速度下剩余可撑量，所剩无几的不推荐。 */
const RECOMMEND_MIN_REMAINING_PERCENT = 5;

function recommendSwitchScoreLocal(member) {
  const used = usedPercent(member);
  if (used == null) return null;
  const remaining = Math.max(0, Math.round((100 - used) * 10) / 10);
  if (remaining < RECOMMEND_MIN_REMAINING_PERCENT) return null;
  const pace = computeUsagePace(member);
  let runway = remaining;
  if (pace) {
    if (pace.daysAffordable != null && Number.isFinite(pace.daysAffordable)) {
      runway = pace.daysAffordable;
    } else if ((pace.dailyPercent || 0) <= 0) {
      runway = remaining * 100;
    }
  }
  const paceRank = pace?.status === 'ok' ? 2 : pace?.status === 'warn' ? 1 : pace ? 0 : 1;
  return { runway, remaining, paceRank };
}

function recommendedMemberFromList() {
  return (
    [...membersCache]
      .filter((member) => !switchBlockReason(member) && !idleTicketBlockReason(member))
      .map((member) => ({ member, score: recommendSwitchScoreLocal(member) }))
      .filter((row) => row.score)
      .sort((a, b) => {
        if (a.score.runway !== b.score.runway) return b.score.runway - a.score.runway;
        if (a.score.remaining !== b.score.remaining) return b.score.remaining - a.score.remaining;
        if (a.score.paceRank !== b.score.paceRank) return b.score.paceRank - a.score.paceRank;
        return 0;
      })[0]?.member || null
  );
}

/** 今日 tokens，无数据视为 0，便于排行。 */
function todayTokensOf(member) {
  return Number(member.lastSnapshot?.spend?.today?.tokens) || 0;
}

function todayRequestsOf(member) {
  return Number(member.lastSnapshot?.spend?.today?.requests) || 0;
}

function todayDollarsOf(member) {
  return Number(member.lastSnapshot?.spend?.today?.dollars) || 0;
}

function memberStatus(member) {
  // 异常优先（含仍有旧快照），避免卡片仍显示「充足 / 临期」
  if (isAbnormalMember(member)) return 'error';
  if (!member.lastSnapshot) return 'pending';
  const pace = computeUsagePace(member);
  if (pace) return pace.status;
  // 无周期窗口时退回绝对用量阈值
  if ((usedPercent(member) ?? 0) >= 80) return 'warn';
  return 'ok';
}

function statusBadgeHtml(member) {
  if (member?.archived) {
    return '<span class="badge muted" title="已归档，不计入账号总数；仅探测订阅，恢复订阅或重新添加后会回到名册">归档</span>';
  }
  const status = memberStatus(member);
  if (status === 'error') {
    const tip = member.lastError
      ? member.lastError
      : isFreePlanMember(member)
        ? 'Free 套餐，请更换可用账号'
        : isQuotaExhaustedInPeriod(member)
          ? '额度已用完'
          : '';
    return `<span class="badge danger" title="${escapeHtml(tip)}">异常</span>`;
  }
  const expiring =
    isExpiringMember(member)
      ? (() => {
          const days = daysUntil(member.lastSnapshot?.window?.resetIso);
          const tip =
            days === 0
              ? '额度周期今日重置或已到重置日'
              : `额度周期 ${days} 天内重置`;
          return `<span class="badge warn" title="${escapeHtml(tip)}">临期</span>`;
        })()
      : '';
  if (status === 'pending') return `${expiring}<span class="badge muted">待同步</span>`;
  const pace = computeUsagePace(member);
  if (status === 'danger') {
    // 超速用黄，与异常红区分
    return `${expiring}<span class="badge speeding" title="${escapeHtml(pace?.summary || '')}">${escapeHtml(pace?.label || '超速')}</span>`;
  }
  if (status === 'warn') {
    return `${expiring}<span class="badge warn" title="${escapeHtml(pace?.summary || '')}">${escapeHtml(pace?.label || '偏快')}</span>`;
  }
  return `${expiring}<span class="badge ok" title="${escapeHtml(pace?.summary || '')}">${escapeHtml(pace?.label || '充足')}</span>`;
}

/** 今日排行只用使用速度，不带临期。 */
function paceOnlyBadgeHtml(member) {
  if (isAbnormalMember(member)) {
    const tip = member.lastError
      ? member.lastError
      : isFreePlanMember(member)
        ? 'Free 套餐，请更换可用账号'
        : isQuotaExhaustedInPeriod(member)
          ? '额度已用完'
          : '';
    return `<span class="badge danger" title="${escapeHtml(tip)}">异常</span>`;
  }
  if (!member.lastSnapshot) return `<span class="badge muted">待同步</span>`;
  const pace = computeUsagePace(member);
  if (!pace) {
    const used = usedPercent(member) ?? 0;
    if (used >= 80) return `<span class="badge warn">偏快</span>`;
    return `<span class="badge ok">充足</span>`;
  }
  const cls =
    pace.status === 'danger' ? 'speeding' : pace.status === 'warn' ? 'warn' : 'ok';
  return `<span class="badge ${cls}" title="${escapeHtml(pace.summary || '')}">${escapeHtml(pace.label)}</span>`;
}

function fillClass(pct) {
  if (pct == null) return '';
  if (pct >= 95) return 'danger';
  if (pct >= 80) return 'warn';
  return '';
}

function chipClassForRemaining(remain) {
  if (remain == null) return 'neutral';
  if (remain <= 5) return 'danger';
  if (remain <= 20) return 'warn';
  return '';
}

function chipClassForDays(days) {
  if (days == null) return 'neutral';
  // ≤5 天红；低于 10 天（6–9）黄
  if (days <= 5) return 'danger';
  if (days < 10) return 'warn';
  return 'neutral';
}

/** 紧凑色块：剩余额度 / 到期天数+有效期 / 额度更新时间等。 */
function metaChips(member) {
  const remain = remainingPercent(member);
  const resetIso = member.lastSnapshot?.window?.resetIso;
  const resetText = formatDateTime(resetIso);
  const resetDays = daysUntil(resetIso);
  const syncedText = formatDateTime(member.lastSyncedAt);
  const remainChip =
    remain == null
      ? ''
      : `<span class="chip ${chipClassForRemaining(remain)}" title="剩余额度 ${remain.toFixed(1)}%">${remain.toFixed(0)}%</span>`;
  // 天数放在有效期（额度重置日）之前，便于扫一眼还剩多久
  const resetChip =
    resetText == null
      ? ''
      : `<span class="chip ${chipClassForDays(resetDays)}" title="${
          isWeeklyMember(member) ? '周额度重置时间，临期按此判断' : '额度有效期 / 重置时间'
        }">${
          resetDays != null ? `${resetDays}天 · ` : ''
        }${escapeHtml(resetText)}</span>`;
  const tokenChip = isSessionRejected(member)
    ? '<span class="chip danger" title="Grok Build 已吊销该会话，请点「更新票据」重新 OAuth 登录">Token 已过期</span>'
    : '';
  const skipExpiringChip = member.skipExpiring
    ? '<span class="chip neutral" title="不参与临期筛选、企微推送与席位第二档；禁止使用">白名单</span>'
    : '';
  const slotTotal = Number(member.switchableTotal);
  const slotIdle = Number(member.switchableIdle);
  const slotDead = Number(member.switchableDead) || 0;
  const slotChip = Number.isFinite(slotTotal)
    ? `<button type="button" class="chip ${slotIdle > 0 ? 'ok' : 'warn'}" data-action="slots" title="查看各路占用与有效期">可使用 ${slotIdle}/${slotTotal}${
        slotDead ? ` · 待补 ${slotDead}` : ''
      }</button>`
    : '';
  const computers24h = Number(member.computers24h || 0);
  const computerCls =
    maxComputers24h && computers24h > maxComputers24h
      ? 'danger'
      : maxComputers24h && computers24h >= maxComputers24h
        ? 'warn'
        : 'neutral';
  const computerHosts =
    Array.isArray(member.computerHosts24h) && member.computerHosts24h.length
      ? `：${member.computerHosts24h.join('、')}`
      : '';
  const computerChip =
    member.computers24h != null
      ? `<button type="button" class="chip ${computerCls}" data-action="devices" title="${escapeHtml(
          `查看近 24 小时使用设备（含 Grok Bot）${maxComputers24h ? `，上限 ${maxComputers24h} 台` : ''}${computerHosts}`,
        )}">24h设备 ${maxComputers24h ? `${computers24h}/${maxComputers24h}` : computers24h}</button>`
      : '';
  const syncedAgo = formatAgo(member.lastSyncedAt);
  const syncedChip =
    syncedAgo == null
      ? '<span class="chip neutral">额度尚未更新</span>'
      : `<span class="chip neutral" title="自动调用 API 获取额度的时间：${escapeHtml(syncedText)}">刷新于 ${escapeHtml(syncedAgo)}</span>`;
  const addedByChip = member.addedByLabel
    ? `<span class="chip neutral" title="录入这个账号的人">录入人 ${escapeHtml(member.addedByLabel)}</span>`
    : '';
  return `${remainChip}${resetChip}${tokenChip}${slotChip}${computerChip}${addedByChip}${skipExpiringChip}${syncedChip}`;
}

/** 列表名下的付费账期：只写日期，完整时刻放 title，避免 chip 行被撑换行。 */
function paidCycleLine(member) {
  const paid = paidSubscriptionCycle(member);
  const start = formatDateTime(paid?.startIso);
  const end = formatDateTime(paid?.endIso);
  if (!start || !end) return '';
  return `<span class="account-sub" title="付费订阅账期 ${escapeHtml(start)} → ${escapeHtml(end)}">账期 ${escapeHtml(start.slice(0, 10))} → ${escapeHtml(end.slice(0, 10))}</span>`;
}

function slotStatusLabel(status) {
  if (status === 'occupied') return '占用';
  if (status === 'reserved') return '切换中';
  if (status === 'dead') return '待补票';
  return '空闲';
}

function slotOccupantLabel(member, session) {
  const host = String(session.occupiedHostname || '').trim();
  const username = String(session.occupiedUsername || '').trim();
  if (!host && !username) return '—';
  const user = (member?.activeUsers || []).find(
    (u) => host && String(u.hostname || '').toLowerCase() === host.toLowerCase(),
  );
  const name = String(user?.label || username || '').trim();
  const label = name && host && name !== host ? `${name} · ${host}` : name || host || '—';
  // 空闲票留下上次使用人，只作回席对照，不能显示成还在占用
  if (session.status === 'idle' && label !== '—') return `上次 ${label}`;
  return label;
}

/** @type {string | null} */
let slotDialogMemberId = null;
let slotDialogAdding = false;

function setSlotDialogAdding(adding) {
  slotDialogAdding = Boolean(adding);
  els.btnSlotDialogAdd?.classList.toggle('hidden', slotDialogAdding);
  els.btnSlotDialogBack?.classList.toggle('hidden', !slotDialogAdding);
  if (els.btnSlotDialogAdd) {
    els.btnSlotDialogAdd.textContent = '添加票据';
    els.btnSlotDialogAdd.classList.toggle('primary', !slotDialogAdding);
  }
}

/** 回收票据、设置使用人仅账号录入人与管理员可操作；服务端同样校验。 */
function canManageMember(member) {
  return isAdmin() || isMe(member?.addedBy);
}

function renderSlotDialogTable(member) {
  const consoleExp = formatDateTime(member.tokenExpiresAt) || '未知';
  const consoleExpired =
    member.tokenExpiresAt && Date.parse(member.tokenExpiresAt) <= Date.now();
  if (els.slotDialogHint) {
    const advice = memberSeatAdviceText(member);
    els.slotDialogHint.textContent = advice
      ? `票据以短 key 展示，完整 Token 不下发。控制台路只给看板拉用量。回收会注销该会话。${advice}`
      : '票据以短 key 展示，完整 Token 不下发。控制台路只给看板拉用量。回收会注销该会话。';
  }
  const seats = Array.isArray(member.sessions) ? member.sessions : [];
  const rows = [
    {
      key: member.consoleTokenKey || '—',
      role: '控制台',
      status: consoleExpired ? '已过期' : '看板占用',
      occupant: '看板',
      exp: consoleExp,
      expired: consoleExpired,
    },
    ...seats.map((session) => {
      const exp = formatDateTime(session.tokenExpiresAt) || '未知';
      const expired =
        Boolean(session.tokenExpiresAt) &&
        (session.status === 'dead' || Date.parse(session.tokenExpiresAt) <= Date.now());
      const note = session.lastError ? ` · ${session.lastError}` : '';
      const reserved = session.status === 'reserved';
      return {
        id: session.id || '',
        key: session.tokenKey || '—',
        role: '可使用',
        status: `${slotStatusLabel(session.status)}${note}`,
        occupant: slotOccupantLabel(member, session),
        exp,
        expired,
        recycle: Boolean(session.id) && canManageMember(member),
        reserved,
      };
    }),
  ];
  if (!els.slotDialogBody) return;
  els.slotDialogBody.innerHTML = `<table class="slot-table">
      <thead><tr><th>票据</th><th>用途</th><th>状态</th><th>占用</th><th>有效期</th><th>操作</th></tr></thead>
      <tbody>
        ${rows
          .map(
            (row) => `<tr>
              <td><code class="slot-key">${escapeHtml(row.key)}</code></td>
              <td>${escapeHtml(row.role)}</td>
              <td>${escapeHtml(row.status)}</td>
              <td>${escapeHtml(row.occupant)}</td>
              <td>${row.expired ? '已过期 · ' : ''}${escapeHtml(row.exp)}</td>
              <td>${
                row.recycle
                  ? `<button type="button" class="btn sm slot-recycle" data-action="recycle-seat" data-session-id="${escapeHtml(row.id)}" ${
                      row.reserved ? 'disabled title="切换中，请稍后再回收"' : 'title="注销该会话并从号池删掉这路票据"'
                    }>回收</button>`
                  : '—'
              }</td>
            </tr>`,
          )
          .join('')}
      </tbody>
    </table>${
      seats.length
        ? ''
        : '<p class="muted slot-empty">还没有可使用票据。点「添加票据」后，用当前账号完成一次登录即可。</p>'
    }`;
}

function openSlotDialog(member) {
  if (!els.slotDialog || !member) return;
  slotDialogMemberId = member.id || null;
  const title = member.displayName || member.email || '账号';
  if (els.slotDialogTitle) els.slotDialogTitle.textContent = `${title} · 票据`;
  setSlotDialogAdding(false);
  renderSlotDialogTable(member);
  els.slotDialog.showModal();
}

function showSlotAddConfirm(member) {
  if (!member) return;
  setSlotDialogAdding(true);
  if (els.slotDialogHint) {
    els.slotDialogHint.textContent =
      '将打开 Grok Build 登录页。请确认登录的是当前账号；票据校验通过后新增一路可使用票据。';
  }
  if (els.slotDialogBody) {
    const name = member.displayName || member.email || '当前账号';
    els.slotDialogBody.innerHTML = `<p class="slot-add-confirm">为 <strong>${escapeHtml(name)}</strong> 添加一路可使用票据。请勿登录其他 Grok Build 账号。</p>`;
  }
  if (els.btnSlotDialogAdd) {
    els.btnSlotDialogAdd.classList.remove('hidden');
    els.btnSlotDialogAdd.textContent = '打开登录页';
    els.btnSlotDialogAdd.classList.add('primary');
  }
}

function personDetailHref(username) {
  const name = String(username || '').trim();
  return name ? `/user.html?u=${encodeURIComponent(name)}` : '';
}

function renderActiveUserSlots(member) {
  const max = Number(member.maxUsers);
  if (!Number.isFinite(max) || max <= 0) return '';
  // 席位上限仍用于满员判断；展示以实际上报为准，可超过上限（如 4/3）
  const users = Array.isArray(member.activeUsers) ? member.activeUsers : [];
  const slotCount = Math.max(max, users.length);
  const admin = isAdmin();
  const slots = Array.from({ length: slotCount }, (_, index) => {
    const user = users[index];
    if (!user) {
      return '<div class="user-slot user-slot--empty"><span class="user-avatar">+</span><span class="user-slot-name">空闲</span></div>';
    }
    const label = String(user.label || user.hostname || '未知');
    const initial = Array.from(label.trim())[0] || '?';
    const hostNote =
      user.hostname && user.hostname !== label ? ` · ${user.hostname}` : '';
    const userHref = personDetailHref(user.username);
    const titleParts = [`${label}${hostNote}`];
    if (userHref) titleParts.push('点击查看人员详情');
    if (admin) titleParts.push('× 移出席位（不回收授权）');
    const removeBtn =
      admin && user.hostname
        ? `<button type="button" class="user-slot-remove" data-action="remove-user" data-hostname="${escapeHtml(user.hostname)}" title="移出席位（仅看板，不回收 Grok Build 授权）">×</button>`
        : '';
    const nameInner = `<span class="user-avatar">${escapeHtml(initial.toUpperCase())}</span><span class="user-slot-name">${escapeHtml(label)}</span>`;
    const body = userHref
      ? `<a class="user-slot-link" href="${userHref}" data-action="open-user">${nameInner}</a>`
      : `<div class="user-slot-link user-slot-link--static">${nameInner}</div>`;
    return `<div class="user-slot${admin ? ' user-slot--removable' : ''}${users.length > max ? ' user-slot--over' : ''}" title="${escapeHtml(titleParts.join(' · '))}">
      ${body}
      ${removeBtn}
    </div>`;
  }).join('');
  const countCls = users.length > max ? ' account-users-count--over' : '';
  return `<div class="account-users ${member.capacityFull ? 'account-users--full' : ''}">
    <div class="account-users-head">
      <strong>使用人</strong>
      <span class="${countCls.trim()}">${users.length}/${max}</span>
    </div>
    <div class="user-slots" style="--user-slot-count:${slotCount}">${slots}</div>
  </div>`;
}

/**
 * @param {object} line
 * @param {Array<{ date: string, total?: number | null, auto?: number | null, api?: number | null }> | null | undefined} history
 */
function renderProgressLine(line, history) {
  const used = Number(line.used) || 0;
  const limit = Number(line.limit) || 100;
  const pct = limit > 0 ? Math.min(100, (used / limit) * 100) : 0;
  let valueText;
  if (line.format === 'percent') {
    const field = fieldForProgressLabel(line.label);
    const delta = field ? deltaVsYesterday(history, field, used) : null;
    const deltaText = formatDeltaVsYesterday(delta);
    const deltaCls =
      delta == null ? '' : delta > 0 ? 'pct-delta up' : delta < 0 ? 'pct-delta down' : 'pct-delta';
    valueText = deltaText
      ? `${used.toFixed(1)}% <span class="${deltaCls}" title="较昨日累计">${escapeHtml(deltaText)}</span>`
      : `${used.toFixed(1)}%`;
  } else if (line.format === 'dollars') valueText = `$${used.toFixed(2)} / $${limit.toFixed(2)}`;
  else valueText = `${used}/${limit}${line.suffix ? ` ${line.suffix}` : ''}`;

  return `
    <div class="panel-line">
      <div class="panel-line-head">
        <span class="panel-line-label">${escapeHtml(line.label)}</span>
        <span class="panel-line-value">${valueText}</span>
      </div>
      <div class="panel-track"><div class="panel-fill ${fillClass(pct)}" style="width:${pct}%"></div></div>
    </div>
  `;
}

function renderValuesLine(line) {
  const text =
    line.text ||
    (line.dollars != null && Number.isFinite(Number(line.dollars))
      ? `$${Number(line.dollars).toFixed(2)}`
      : '');
  return `
    <div class="panel-line panel-line--values">
      <div class="panel-line-head">
        <span class="panel-line-label">${escapeHtml(line.label)}</span>
        <span class="panel-line-value">${escapeHtml(text)}</span>
      </div>
    </div>
  `;
}

function renderSpendRow(line) {
  const cell = (label, part) => {
    const text = formatSpendPart(part);
    return `
    <div class="spend-cell">
      <span class="k">${label}</span>
      <span class="v" title="${escapeHtml(text)}">${escapeHtml(text)}</span>
    </div>
  `;
  };
  // 账单行可点进详情日用量%图；阻止冒泡由列表委托处理。
  return `
    <div class="spend-row spend-row--link" data-action="bill" title="查看每日用量百分比图表">
      ${cell('Today', line.today)}
      ${cell('Yesterday', line.yesterday)}
      ${cell(line.last30Label || 'Last 30 Days', line.last30)}
      ${cell(line.cycleLabel || '当前周期', line.cycle)}
    </div>
  `;
}

function splitLines(lines, { includeGrok = true } = {}) {
  const progress = [];
  const values = [];
  let spend = null;
  for (const line of lines || []) {
    if (line.type === 'spend-row') spend = line;
    else if (line.type === 'progress') {
      if (!includeGrok && line.label === 'Grok Bot usage') continue;
      progress.push(line);
    } else if (line.type === 'values') {
      values.push(line);
    }
  }
  return { progress, values, spend };
}

function renderAccountRow(member) {
  const snap = member.lastSnapshot;
  const planRaw = snap?.plan?.planName || snap?.plan?.membershipType || 'unknown';
  const plan = formatPlanLabel(planRaw);
  const planClass = planBadgeClass(planRaw);
  const statusBadge = statusBadgeHtml(member);

  const idn = accountIdentity(member, settings.privacyMode);
  const policyBlocked = switchBlockReason(member) || idleTicketBlockReason(member);
  const blocked = switchBlockReasonForMe(member);
  const idleBlocked = idleTicketBlockReason(member);
  const approval = approvalStateFor(member);
  const approver = member.addedByLabel || '管理员';
  const isRecommended = member.id === recommendedSwitchId && !policyBlocked;
  const disabledBtn = (label, title) =>
    `<button type="button" class="btn sm" disabled title="${escapeHtml(title)}">${escapeHtml(label)}</button>`;
  let useBtn;
  if (blocked === '当前正在使用') useBtn = disabledBtn(blocked, blocked);
  else if (idleBlocked || blocked) {
    // 名单外的人 approval 仍是 request，不能先露出「申请使用」
    useBtn = `<button type="button" class="btn sm primary" data-action="switch" title="${escapeHtml(
      blocked || idleBlocked,
    )}">使用</button>`;
  } else if (approval === 'pending') useBtn = disabledBtn('待审批', `已向 ${approver} 发起申请，等待审批`);
  else if (approval === 'request') {
    useBtn = `<button type="button" class="btn sm" data-action="switch" title="${escapeHtml(
      `使用该账号需 ${approver} 审批，批准后 24 小时内可用一次`,
    )}">申请使用</button>`;
  } else {
    const title =
      approval === 'approved'
        ? '已获批准，24 小时内可使用一次'
        : policyBlocked
          ? `管理员不受限：${policyBlocked}`
          : '使用此账号登录本机 Grok Build';
    useBtn = `<button type="button" class="btn sm primary" data-action="switch" title="${escapeHtml(title)}">${isRecommended ? '推荐使用' : '使用'}</button>`;
  }
  const isCurrent = member.id === currentCursorMemberId;
  const err = member.lastError
    ? `<div class="error-box">${escapeHtml(member.lastError)}</div>`
    : '';

  const { progress, values, spend: panelSpend } = splitLines(snap?.panelLines, {
    includeGrok: false,
  });
  const spend = resolveSpendRow(snap, panelSpend);
  const history = member.usagePercentHistory;
  const meterHtml = [
    ...progress.map((line) => renderProgressLine(line, history)),
    ...values.map((line) => renderValuesLine(line)),
  ].join('');
  const meters = meterHtml
    ? `<div class="panel-lines">${meterHtml}</div>`
    : `<p class="muted" style="margin-top:10px">尚无面板数据</p>`;
  const spendHtml = spend ? renderSpendRow(spend) : '';

  const stateClass = member.archived
    ? ' account--archived'
    : isAbnormalMember(member)
      ? ' account--error'
      : isExpiringMember(member)
        ? ' account--expiring'
        : '';
  return `
    <article class="account${stateClass}" data-id="${member.id}">
      <div class="account-top">
        <div class="account-id">
          <div class="account-title">
            <span class="account-name">${escapeHtml(idn.title)}</span>
            ${idn.subtitle ? `<span class="account-sub">${escapeHtml(idn.subtitle)}</span>` : ''}
            ${paidCycleLine(member)}
          </div>
          <div class="badges">
            <span class="badge plan ${planClass}">${escapeHtml(plan)}</span>
            ${isCurrent ? '<span class="badge ok">当前 Grok Build</span>' : ''}
            ${isRecommended ? '<span class="badge warn">推荐</span>' : ''}
            ${statusBadge}
            ${metaChips(member)}
          </div>
        </div>
        <div class="account-actions">
          ${
            !member.archived && needsReauth(member)
              ? '<button type="button" class="btn sm warn" data-action="reauth" title="登录票据已过期、即将过期或已被 Grok Build 吊销，打开浏览器重新 OAuth 登录并刷新">更新票据</button>'
              : ''
          }
          ${
            member.archived
              ? ''
              : '<button type="button" class="btn sm" data-action="add-seat" title="为该账号添加一路可使用票据">添加票据</button>'
          }
          ${
            canManageMember(member)
              ? '<button type="button" class="btn sm" data-action="assign" title="指定使用人：名单内免审批，名单外不能使用（管理员除外）">设置使用人</button>'
              : ''
          }
          ${member.archived ? '' : useBtn}
          <button type="button" class="btn icon" data-action="rules" title="查看用户规则" aria-label="查看用户规则"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg></button>
          ${
            isAdmin()
              ? '<button type="button" class="btn icon" data-action="refresh" title="刷新">↻</button>'
              : ''
          }
          ${
            isAdmin()
              ? `<button type="button" class="btn icon" data-action="edit" title="更新账号">✎</button>
          <button type="button" class="btn sm admin-only" data-action="archive">${member.archived ? '取消归档' : '归档'}</button>
          <button type="button" class="btn sm danger" data-action="delete">删除</button>`
              : ''
          }
        </div>
      </div>
      ${err}
      ${renderActiveUserSlots(member)}
      ${meters}
      ${spendHtml}
    </article>
  `;
}

function renderSummary(summary) {
  const s = summary || {
    memberCount: 0,
    todayBilledDollars: 0,
    todayRequests: 0,
    todayTokens: 0,
    syncedOk: 0,
    syncedError: 0,
  };
  const okCount = membersCache.filter(isOkMember).length;
  const speedingCount = membersCache.filter(isSpeedingMember).length;
  const expiringCount = membersCache.filter(isExpiringMember).length;
  const badCount = membersCache.filter(isAbnormalMember).length;
  const tokenCount = membersCache.filter((m) => !m.archived && needsReauth(m)).length;
  const archivedCount = membersCache.filter((m) => m.archived).length;
  els.summary.innerHTML = `
    <button type="button" class="stat stat-click" id="btnFilterAll" title="查看全部账号">
      <p class="label">账号</p>
      <p class="value">${s.memberCount}</p>
      <p class="note">${money(s.todayBilledDollars)} 今日</p>
    </button>
    <button type="button" class="stat stat-click" id="btnFilterArchived" title="查看已归档账号">
      <p class="label">归档</p>
      <p class="value archived">${archivedCount}</p>
      <p class="note">不计入总数</p>
    </button>
    <button type="button" class="stat stat-click" id="btnTodayUsage" title="查看今日用量排行（按 tokens）">
      <p class="label">今日用量</p>
      <p class="value">${s.todayRequests ?? 0}<span class="unit">次</span></p>
      <p class="note">${formatTokens(s.todayTokens)} tokens</p>
    </button>
    <button type="button" class="stat stat-click" id="btnFilterOk" title="只看正常账号">
      <p class="label">正常</p>
      <p class="value">${okCount}</p>
    </button>
    <button type="button" class="stat stat-click" id="btnFilterSpeeding" title="只看按工作日节奏预计撑不到期末的账号">
      <p class="label">超速</p>
      <p class="value ${speedingCount > 0 ? 'speeding' : ''}">${speedingCount}</p>
      <p class="note">节奏撑不到期末</p>
    </button>
    <button type="button" class="stat stat-click" id="btnFilterExpiring" title="只看十天内额度周期重置的账号">
      <p class="label">临期</p>
      <p class="value ${expiringCount > 0 ? 'warn' : ''}">${expiringCount}</p>
      <p class="note">月订 ≤${EXPIRING_WITHIN_DAYS} 天 · 周订 ≤${EXPIRING_WITHIN_DAYS_WEEKLY} 天</p>
    </button>
    <button type="button" class="stat stat-click stat-error" id="btnFilterError" title="只看异常账号（同步失败、Free 或额满）">
      <p class="label">异常</p>
      <p class="value ${badCount > 0 ? 'danger' : ''}">${badCount}</p>
      <p class="note">Token / Free / 额满</p>
    </button>
    <button type="button" class="stat stat-click" id="btnFilterToken" title="只看登录票据 ${TOKEN_EXPIRY_WARN_DAYS} 天内过期或已过期的账号">
      <p class="label">票据</p>
      <p class="value ${tokenCount > 0 ? 'danger' : ''}">${tokenCount}</p>
      <p class="note">≤${TOKEN_EXPIRY_WARN_DAYS} 天过期 · 需重登</p>
    </button>
  `;
  document.getElementById('btnFilterAll')?.addEventListener('click', () => setAccountStatusFilter('all'));
  document.getElementById('btnFilterArchived')?.addEventListener('click', () => setAccountStatusFilter('archived'));
  document.getElementById('btnTodayUsage')?.addEventListener('click', openTodayRank);
  document.getElementById('btnFilterOk')?.addEventListener('click', () => setAccountStatusFilter('ok'));
  document
    .getElementById('btnFilterSpeeding')
    ?.addEventListener('click', () => setAccountStatusFilter('speeding'));
  document
    .getElementById('btnFilterExpiring')
    ?.addEventListener('click', () => setAccountStatusFilter('expiring'));
  document.getElementById('btnFilterError')?.addEventListener('click', () => setAccountStatusFilter('error'));
  document.getElementById('btnFilterToken')?.addEventListener('click', () => setAccountStatusFilter('token'));
}

/** 今日排行维度。历史某日的快照没有按模型拆分，只能按人。 */
let todayRankMode = 'people';
/** @type {string | null} */
let todayRankDate = null;
/** 按模型下钻时记下模型名；空表示还在模型列表。 */
let todayRankModel = '';

/** 打开今日用量排行：按 tokens 倒序，展示用户名。 */
function openTodayRank() {
  openDayRank(null);
}

/**
 * 打开某日用量排行；date 为空表示今日（取 spend.today），否则取 spend.daily 里该日数据，
 * 供报表页点击每日柱子复用同一个弹窗。
 * @param {string | null} date YYYY-MM-DD
 */
function openDayRank(date) {
  todayRankDate = date || null;
  todayRankModel = '';
  renderDayRank();
  els.todayRankDialog?.showModal();
}

/** 按人 / 按模型共用同一个表；整体页改画汇总，不重新打开弹窗。 */
function renderDayRank() {
  const mode = todayRankDate ? 'people' : todayRankMode;
  const drilled = mode === 'model' && Boolean(todayRankModel);
  const overall = mode === 'overall';
  const tabs = document.getElementById('todayRankMode');
  if (tabs) tabs.hidden = Boolean(todayRankDate);
  tabs?.querySelectorAll('[data-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === mode);
  });
  document.getElementById('btnTodayRankBack')?.classList.toggle('hidden', !drilled);
  document.getElementById('todayRankTableWrap')?.classList.toggle('hidden', overall);
  document.getElementById('todayUsageOverview')?.classList.toggle('hidden', !overall);
  const table = document.getElementById('todayRankTable');
  if (table) table.dataset.rank = drilled ? 'accounts' : mode === 'model' || mode === 'users' ? mode : 'people';
  if (overall) void renderTodayOverview();
  else if (mode === 'users') void renderUserRank();
  else if (drilled) void renderModelAccountRank(todayRankModel);
  else if (mode === 'model') void renderModelRank();
  else renderPeopleRank(todayRankDate);
}

/** 丢掉过期的整体页请求，避免切走页签后旧数据盖上来。 */
let todayOverviewSeq = 0;

/** 今日 0 点到 24 点的全团队落库用量；未到的小时不画。 */
async function renderTodayOverview() {
  const seq = ++todayOverviewSeq;
  const titleEl = document.getElementById('todayRankTitle');
  const hintEl = document.getElementById('todayRankHint');
  const box = document.getElementById('todayUsageOverview');
  if (titleEl) titleEl.textContent = '今日用量';
  if (hintEl) hintEl.textContent = '统计今日 00:00 至 24:00 的落库用量，截至当前时刻；不含 Free 和已归档账号。';
  if (!box) return;
  box.innerHTML = `<p class="muted">加载中…</p>`;
  try {
    const data = await api('/api/usage/today');
    if (seq !== todayOverviewSeq || todayRankMode !== 'overall' || todayRankDate) return;
    const tokens = Number(data.tokens) || 0;
    const requests = Number(data.requests) || 0;
    const peak = data.peakHour;
    const topShare = Math.round((Number(data.topModelShare) || 0) * 100);
    const cacheShare = Math.round((Number(data.cacheReadShare) || 0) * 100);
    const bits = [];
    if (peak) bits.push(`峰值 ${peak.label}，${formatTokens(peak.tokens) || '0'} tokens`);
    if (data.topModel) bits.push(`主力 ${data.topModel} 占 ${topShare}%`);
    if (tokens > 0) {
      bits.push(
        `输入 ${formatTokens(data.inputTokens) || '0'} · 输出 ${formatTokens(data.outputTokens) || '0'} · 缓存读 ${formatTokens(data.cacheReadTokens) || '0'}（${cacheShare}%）`,
      );
    }
    const analysis = tokens ? `${bits.join('；')}。` : '今日暂无落库用量。';
    const cell = (label, value) => `
      <div class="spend-cell">
        <span class="k">${escapeHtml(label)}</span>
        <span class="v" title="${escapeHtml(value)}">${escapeHtml(value)}</span>
      </div>`;
    box.innerHTML = `
      <div class="spend-row">
        ${cell('今日 tokens', formatTokens(tokens) || '0')}
        ${cell('调用次数', String(requests))}
        ${cell('花费', money(data.dollars || 0))}
        ${cell('有用量账号', String(Number(data.accounts) || 0))}
      </div>
      <p class="muted today-usage-analysis">${escapeHtml(analysis)}</p>
      <div id="chartTodayOverview" class="chart-box"></div>
    `;
    const chart = document.getElementById('chartTodayOverview');
    const hourly = Array.isArray(data.hourly) ? data.hourly : [];
    if (!tokens) {
      if (chart) chart.innerHTML = `<div class="chart-empty">暂无数据</div>`;
      return;
    }
    renderBarChart(
      chart,
      hourly.map((h) => ({ label: h.label, value: Number(h.tokens) || 0 })),
      '#38bdf8',
      (v) => (v <= 0 ? '0' : formatTokens(v)),
    );
  } catch (e) {
    if (seq !== todayOverviewSeq) return;
    box.innerHTML = `<p class="muted">加载失败：${escapeHtml(e?.message || String(e))}</p>`;
  }
}

/**
 * 按账号列出当日用量。历史日只有 daily 合计，没有模型拆分。
 * @param {string | null} date
 */
function renderPeopleRank(date) {
  const usageOf = (m) => {
    if (!date) return { tokens: todayTokensOf(m), requests: todayRequestsOf(m), dollars: todayDollarsOf(m) };
    const row = (m.lastSnapshot?.spend?.daily || []).find((d) => d?.date === date);
    return {
      tokens: Number(row?.tokens) || 0,
      requests: Number(row?.requests) || 0,
      dollars: Number(row?.dollars) || 0,
    };
  };
  const dayText = date || '今日';
  const titleEl = document.getElementById('todayRankTitle');
  const hintEl = document.getElementById('todayRankHint');
  const head = document.querySelector('#todayRankTable thead tr');
  if (titleEl) titleEl.textContent = `${dayText}用量排行`;
  if (hintEl) hintEl.textContent = `按${dayText} tokens 从高到低，并列出调用次数；点击行可进入账号详情。`;
  if (head) {
    head.innerHTML = `<th>#</th><th>账号</th><th class="num">${date ? '当日 tokens' : '今日 tokens'}</th><th class="num">调用次数</th><th class="num">今日%</th><th>状态</th><th class="num">花费</th>`;
  }
  const ranked = membersCache
    .filter((m) => !m.archived && !isFreePlanMember(m))
    .map((m) => ({ m, u: usageOf(m) }))
    .sort((a, b) => b.u.tokens - a.u.tokens);
  if (!els.todayRankBody) return;
  if (!ranked.length) {
    els.todayRankBody.innerHTML = `<tr><td colspan="7" class="muted">暂无账号</td></tr>`;
  } else {
    els.todayRankBody.innerHTML = ranked
      .map(({ m, u }, i) => {
        const idn = accountIdentity(m, settings.privacyMode);
        const { tokens, requests, dollars } = u;
        const used = usedPercent(m);
        const todayPct = date
          ? null
          : todayUsagePercent(m.usagePercentHistory, 'total', used);
        const pctText = todayPct == null ? '—' : `${Number(todayPct).toFixed(1)}%`;
        return `
          <tr class="rank-row" data-id="${escapeHtml(m.id)}" title="打开详情">
            <td class="rank-num">${i + 1}</td>
            <td title="${escapeHtml(idn.subtitle ? `${idn.title} ${idn.subtitle}` : idn.title)}">
              <span class="rank-name">${escapeHtml(idn.title)}</span>
              ${idn.subtitle ? `<span class="rank-sub">${escapeHtml(idn.subtitle)}</span>` : ''}
            </td>
            <td class="num">${escapeHtml(formatTokens(tokens))}</td>
            <td class="num">${Number(requests) || 0}</td>
            <td class="num">${escapeHtml(pctText)}</td>
            <td>${paceOnlyBadgeHtml(m)}</td>
            <td class="num">${money(dollars)}</td>
          </tr>
        `;
      })
      .join('');
  }
}

const USER_USAGE_HEAD = `<tr><th>#</th><th>使用人</th><th class="num">Tokens</th><th class="num">占比</th><th class="num">轮次</th><th>账号用量</th></tr>`;

/** 报表和今日用量共用的按人排行，附带每人用在了哪些账号上。 */
function userUsageRowsHtml(report) {
  if (!report.users.length) return `<tr><td colspan="6" class="muted">当天暂无人员用量</td></tr>`;
  return report.users
    .map((row, i) => {
      const pct = report.totalTokens ? ((row.tokens / report.totalTokens) * 100).toFixed(1) : '0.0';
      const many = row.accounts.length > 1;
      const accounts = row.accounts
        .map((a) => {
          const share = many && row.tokens ? ` <span class="muted">${((a.tokens / row.tokens) * 100).toFixed(1)}%</span>` : '';
          return `<div class="user-usage-account"><span>${usageAccountHtml(a, settings.privacyMode)}</span><span class="muted">${escapeHtml(formatTokens(a.tokens))}${share}</span></div>`;
        })
        .join('');
      return `<tr>
        <td class="rank-num">${i + 1}</td>
        <td><a class="rank-name" href="/user.html?u=${encodeURIComponent(row.username)}">${escapeHtml(row.operatorLabel)}</a></td>
        <td class="num">${escapeHtml(formatTokens(row.tokens))}</td>
        <td class="num">${pct}%</td>
        <td class="num">${row.turns}</td>
        <td>${accounts}</td>
      </tr>`;
    })
    .join('');
}

/** 今日各使用人的用量，来自插件 Hook 上报。 */
async function renderUserRank() {
  document.getElementById('todayRankTitle').textContent = '今日用量排行';
  document.getElementById('todayRankHint').textContent =
    '按今日各使用人的 tokens 从高到低，由插件 Hook 上报，含号池外账号；子代理用量可能未计入。一人用了多个账号时，账号用量分行显示各账号的 Tokens 和占本人用量的比例。';
  document.querySelector('#todayRankTable thead').innerHTML = USER_USAGE_HEAD;
  els.todayRankBody.innerHTML = `<tr><td colspan="6" class="muted">加载中…</td></tr>`;
  const stale = () => todayRankMode !== 'users' || todayRankDate;
  try {
    const report = await api('/api/reports/user-usage');
    if (!stale()) els.todayRankBody.innerHTML = userUsageRowsHtml(report);
  } catch (e) {
    if (!stale()) els.todayRankBody.innerHTML = `<tr><td colspan="6" class="muted">加载失败：${escapeHtml(e?.message || String(e))}</td></tr>`;
  }
}

/** 按模型列出今日用量：读落库 usage_events 的今日窗，不依赖快照 todayModels。 */
async function renderModelRank() {
  const titleEl = document.getElementById('todayRankTitle');
  const hintEl = document.getElementById('todayRankHint');
  const head = document.querySelector('#todayRankTable thead tr');
  if (titleEl) titleEl.textContent = '今日用量排行';
  if (hintEl) hintEl.textContent = '按今日 tokens 从高到低，并列出调用次数；点击模型可看各账号用量。';
  if (head) head.innerHTML = `<th>#</th><th>模型</th><th class="num">今日 tokens</th><th class="num">调用次数</th><th class="num">占比</th><th class="num">账号数</th>`;
  if (!els.todayRankBody) return;
  els.todayRankBody.innerHTML = `<tr><td colspan="6" class="muted">加载中…</td></tr>`;
  try {
    const data = await api('/api/usage/today-models');
    const ranked = Array.isArray(data.models) ? data.models : [];
    const total = ranked.reduce((sum, row) => sum + (Number(row.tokens) || 0), 0);
    if (!ranked.length) {
      els.todayRankBody.innerHTML = `<tr><td colspan="6" class="muted">今日暂无模型用量</td></tr>`;
      return;
    }
    els.todayRankBody.innerHTML = ranked
      .map((row, i) => {
        const tokens = Number(row.tokens) || 0;
        const pct = total ? ((tokens / total) * 100).toFixed(1) : '0.0';
        return `
        <tr class="rank-row" data-model="${escapeHtml(row.model)}" title="查看各账号用量">
          <td class="rank-num">${i + 1}</td>
          <td title="${escapeHtml(row.model)}"><span class="rank-name">${escapeHtml(row.model)}</span></td>
          <td class="num">${escapeHtml(formatTokens(tokens))}</td>
          <td class="num">${Number(row.requests) || 0}</td>
          <td class="num">${pct}%</td>
          <td class="num">${row.accounts}</td>
        </tr>
      `;
      })
      .join('');
  } catch (e) {
    els.todayRankBody.innerHTML = `<tr><td colspan="6" class="muted">加载失败：${escapeHtml(e?.message || String(e))}</td></tr>`;
  }
}

/** 下钻后的账号排名：只比较这个模型的当日 tokens（落库事件）。 */
async function renderModelAccountRank(model) {
  const titleEl = document.getElementById('todayRankTitle');
  const hintEl = document.getElementById('todayRankHint');
  const head = document.querySelector('#todayRankTable thead tr');
  if (titleEl) titleEl.textContent = model;
  if (hintEl) hintEl.textContent = '按该模型今日 tokens 从高到低，并列出调用次数；点击行可进入账号详情。';
  if (head) head.innerHTML = `<th>#</th><th>用户名</th><th class="num">今日 tokens</th><th class="num">调用次数</th><th class="num">占该模型</th>`;
  if (!els.todayRankBody) return;
  els.todayRankBody.innerHTML = `<tr><td colspan="5" class="muted">加载中…</td></tr>`;
  try {
    const data = await api(`/api/usage/today-models?model=${encodeURIComponent(model)}`);
    const ranked = Array.isArray(data.accounts) ? data.accounts : [];
    const total = ranked.reduce((sum, row) => sum + (Number(row.tokens) || 0), 0);
    if (!ranked.length) {
      els.todayRankBody.innerHTML = `<tr><td colspan="5" class="muted">暂无账号用量</td></tr>`;
      return;
    }
    els.todayRankBody.innerHTML = ranked
      .map(({ member, tokens, requests }, i) => {
        const idn = accountIdentity(member, settings.privacyMode);
        const pct = total ? ((tokens / total) * 100).toFixed(1) : '0.0';
        return `
        <tr class="rank-row" data-id="${escapeHtml(member.id)}" title="打开详情">
          <td class="rank-num">${i + 1}</td>
          <td title="${escapeHtml(idn.subtitle ? `${idn.title} ${idn.subtitle}` : idn.title)}">
            <span class="rank-name">${escapeHtml(idn.title)}</span>
            ${idn.subtitle ? `<span class="rank-sub">${escapeHtml(idn.subtitle)}</span>` : ''}
          </td>
          <td class="num">${escapeHtml(formatTokens(tokens))}</td>
          <td class="num">${Number(requests) || 0}</td>
          <td class="num">${pct}%</td>
        </tr>
      `;
      })
      .join('');
  } catch (e) {
    els.todayRankBody.innerHTML = `<tr><td colspan="5" class="muted">加载失败：${escapeHtml(e?.message || String(e))}</td></tr>`;
  }
}

function filteredMembers() {
  const q = (els.searchInput.value || '').trim().toLowerCase();
  const sort = els.sortBy?.value || 'reset';
  const list = membersCache.filter((m) => {
    if (accountStatusFilter === 'ok' && !isOkMember(m)) return false;
    if (accountStatusFilter === 'speeding' && !isSpeedingMember(m)) return false;
    if (accountStatusFilter === 'expiring' && !isExpiringMember(m)) return false;
    if (accountStatusFilter === 'error' && !isAbnormalMember(m)) return false;
    if (accountStatusFilter === 'token' && (m.archived || !needsReauth(m))) return false;
    if (accountStatusFilter === 'archived' && !m.archived) return false;
    if (accountStatusFilter === 'all' && m.archived) return false;
    if (!q) return true;
    return `${m.displayName} ${m.email || ''} ${m.userId || ''}`.toLowerCase().includes(q);
  });
  list.sort((a, b) => {
    if (accountStatusFilter === 'token') {
      return Date.parse(a.tokenExpiresAt || '') - Date.parse(b.tokenExpiresAt || '');
    }
    // 超速筛选：优先按预计期末用量从高到低，一眼看到最猛的
    if (accountStatusFilter === 'speeding' && sort === 'reset') {
      const ap = computeUsagePace(a)?.projectedEndPercent ?? 0;
      const bp = computeUsagePace(b)?.projectedEndPercent ?? 0;
      return bp - ap;
    }
    if (sort === 'todayTokens') return todayTokensOf(b) - todayTokensOf(a);
    if (sort === 'remaining') {
      const ar = remainingPercent(a);
      const br = remainingPercent(b);
      if (ar == null && br == null) return 0;
      if (ar == null) return 1;
      if (br == null) return -1;
      if (accountStatusFilter === 'expiring') return br - ar;
      return ar - br;
    }
    if (sort === 'used') {
      const au = usedPercent(a);
      const bu = usedPercent(b);
      if (au == null && bu == null) return 0;
      if (au == null) return 1;
      if (bu == null) return -1;
      return bu - au;
    }
    if (sort === 'reset') return resetMs(a) - resetMs(b);
    return String(a.displayName || a.email || '').localeCompare(
      String(b.displayName || b.email || ''),
      'zh',
    );
  });
  list.sort((a, b) => Number(Boolean(a.archived)) - Number(Boolean(b.archived)));
  return list;
}

/** 日历当前展示的月份（本地时区）。 */
const calendarMonth = { y: new Date().getFullYear(), m: new Date().getMonth() };

/** 本地日期键 YYYY-MM-DD；日历按本地日分桶，避免 UTC 零点附近的重置日错到前一天。 */
function localDayKey(d) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 日历画付费账期起止；周订额度窗留给临期，不进这张订阅日历。 */
function calendarCycle(member) {
  const paid = paidSubscriptionCycle(member);
  if (paid) return { startIso: paid.startIso, resetIso: paid.endIso, synthetic: false };
  // 周订额度窗不是账期，缺账期时宁可空着
  if (isWeeklyMember(member)) return { startIso: null, resetIso: null, synthetic: true };
  const win = member.lastSnapshot?.window;
  return {
    startIso: win?.startIso,
    resetIso: win?.resetIso,
    synthetic: isSyntheticBillingWindow(win),
  };
}

/** 订阅到期日历：把每个账号的账期起止挂到对应日期格里。 */
function renderCalendar() {
  if (!els.calGrid) return;
  const { y, m } = calendarMonth;
  const byDay = new Map();
  let unknown = 0;
  const addEvent = (iso, member, kind) => {
    const key = localDayKey(new Date(iso));
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push({ member, kind });
  };
  const showStart = els.calShowStart?.checked !== false;
  const showEnd = els.calShowEnd?.checked !== false;
  for (const member of membersCache) {
    if (member.archived || isFreePlanMember(member)) continue;
    const cycle = calendarCycle(member);
    const endMs = Date.parse(cycle.resetIso || '');
    if (Number.isFinite(endMs)) {
      if (showEnd) addEvent(cycle.resetIso, member, 'end');
    } else unknown += 1;
    // 到期后不一定立刻续订，所以开始日单独成点；估窗的起点不可靠，不画
    const startMs = Date.parse(cycle.startIso || '');
    if (showStart && Number.isFinite(startMs) && !cycle.synthetic) {
      addEvent(cycle.startIso, member, 'start');
    }
  }
  const first = new Date(y, m, 1);
  const lead = (first.getDay() + 6) % 7; // 周一为一周起点
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  const todayKey = localDayKey(new Date());
  const weekdays = ['一', '二', '三', '四', '五', '六', '日']
    .map((w) => `<div class="cal-wd">${w}</div>`)
    .join('');
  const cells = [];
  for (let i = 0; i < lead; i += 1) cells.push('<div class="cal-cell cal-cell--pad"></div>');
  let endCount = 0;
  let startCount = 0;
  for (let day = 1; day <= daysInMonth; day += 1) {
    const key = localDayKey(new Date(y, m, day));
    const items = [...(byDay.get(key) || [])].sort((a, b) =>
      a.kind === b.kind ? 0 : a.kind === 'end' ? -1 : 1,
    );
    const chips = items
      .map(({ member, kind }) => {
        if (kind === 'end') endCount += 1;
        else startCount += 1;
        const idn = accountIdentity(member, settings.privacyMode);
        const cycle = calendarCycle(member);
        const days = daysUntil(cycle.resetIso);
        const snap = member.lastSnapshot;
        const planRaw = snap?.plan?.planName || snap?.plan?.membershipType || 'unknown';
        const plan = formatPlanLabel(planRaw);
        const kindLabel = kind === 'end' ? '结束' : '开始';
        const cls =
          kind === 'start'
            ? ' cal-item--start'
            : ` cal-item--end${
                days == null || days > 7 ? '' : days <= 3 ? ' cal-item--hot' : ' cal-item--soon'
              }`;
        const when = kind === 'end' ? cycle.resetIso : cycle.startIso;
        return `<a class="cal-item${cls}" href="/detail.html?id=${encodeURIComponent(member.id)}" title="${escapeHtml(
          `${idn.title} · ${plan} · 账期${kindLabel} ${formatDateTime(when)}`,
        )}"><span class="cal-kind">${kindLabel}</span><span class="badge plan ${planBadgeClass(planRaw)}">${escapeHtml(plan)}</span>${escapeHtml(idn.title)}</a>`;
      })
      .join('');
    const cls = `cal-cell${key === todayKey ? ' cal-cell--today' : ''}${key < todayKey ? ' cal-cell--past' : ''}`;
    cells.push(
      `<div class="${cls}"><div class="cal-day">${day}${
        items.length ? `<span class="cal-count">${items.length}</span>` : ''
      }</div>${chips}</div>`,
    );
  }
  els.calTitle.textContent = `${y} 年 ${m + 1} 月`;
  els.calHint.textContent = `本月 ${endCount} 个结束、${startCount} 个开始（仅付费账期）；绿 = 开始，其余 = 结束；结束红 = 3 天内，橙 = 7 天内${
    unknown ? `；另有 ${unknown} 个付费账号暂无账期` : ''
  }。`;
  els.calGrid.innerHTML = weekdays + cells.join('');
}

/** @param {number} delta 月份偏移；0 回到本月 */
function shiftCalendarMonth(delta) {
  if (delta === 0) {
    const now = new Date();
    calendarMonth.y = now.getFullYear();
    calendarMonth.m = now.getMonth();
  } else {
    const d = new Date(calendarMonth.y, calendarMonth.m + delta, 1);
    calendarMonth.y = d.getFullYear();
    calendarMonth.m = d.getMonth();
  }
  renderCalendar();
}

/** 同步筛选 Tab 的激活态与计数。 */
function syncStatusFilterUi() {
  const all = membersCache.filter((m) => !m.archived).length;
  const bad = membersCache.filter(isAbnormalMember).length;
  const expiring = membersCache.filter(isExpiringMember).length;
  const speeding = membersCache.filter(isSpeedingMember).length;
  const ok = membersCache.filter(isOkMember).length;
  const token = membersCache.filter((m) => !m.archived && needsReauth(m)).length;
  const archived = membersCache.filter((m) => m.archived).length;
  els.statusFilter?.querySelectorAll('.filter-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.status === accountStatusFilter);
  });
  els.statusFilter?.querySelectorAll('[data-count]').forEach((el) => {
    const key = el.getAttribute('data-count');
    const n =
      key === 'ok'
        ? ok
        : key === 'speeding'
          ? speeding
          : key === 'expiring'
            ? expiring
            : key === 'error'
              ? bad
              : key === 'token'
                ? token
                : key === 'archived'
                  ? archived
                  : all;
    el.textContent = String(n);
  });
}

/** @param {'all' | 'ok' | 'speeding' | 'expiring' | 'error' | 'token' | 'archived'} next */
function setAccountStatusFilter(next) {
  navigate('accounts', next === 'all' ? '' : next, accountRouteParams());
}

/*
 * 地址路由：每个页面 / 筛选都有自己的 URL，刷新、后退、分享链接都能回到原处。
 * #/accounts[/ok|speeding|expiring|error|token][?sort=&q=] · #/reports[/presence|prev] · #/logs/<kind> · #/users · #/help
 */
const ACCOUNT_FILTERS = new Set(['ok', 'speeding', 'expiring', 'error', 'token', 'archived']);
const LOG_KINDS = new Set(['switches', 'reports', 'hookFires', 'hookChecks', 'upgrades', 'refreshes', 'accounts', 'logins', 'ops']);
const REPORT_KINDS = new Set(['overview', 'users', 'presence', 'prev']);
/** @type {'overview' | 'users' | 'presence' | 'prev'} */
let activeReportKind = 'overview';

function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, query = ''] = raw.split('?');
  const [view = 'accounts', sub = ''] = path.split('/').filter(Boolean);
  return { view, sub, params: new URLSearchParams(query) };
}

/** @param {string} view @param {string} [sub] @param {URLSearchParams} [params] */
function routeHash(view, sub = '', params) {
  const qs = params && String(params) ? `?${params}` : '';
  return `#/${view}${sub ? `/${sub}` : ''}${qs}`;
}

/** 账号页的排序与搜索也进 URL（默认值不写）。 */
function accountRouteParams() {
  const params = new URLSearchParams();
  const sort = els.sortBy?.value || 'reset';
  if (sort !== 'reset') params.set('sort', sort);
  const q = (els.searchInput?.value || '').trim();
  if (q) params.set('q', q);
  return params;
}

/**
 * @param {string} view
 * @param {string} [sub]
 * @param {URLSearchParams} [params]
 * @param {{ replace?: boolean }} [opts] replace=true 不新增历史（排序 / 搜索）
 */
function navigate(view, sub = '', params, { replace = false } = {}) {
  const hash = routeHash(view, sub, params);
  if (replace || hash === location.hash) {
    history.replaceState(null, '', hash);
    applyRoute();
  } else {
    location.hash = hash;
  }
}

function applyRoute() {
  if (!currentUser) return;
  const { view, sub, params } = parseRoute();
  if (view === 'logs') setLogKind(LOG_KINDS.has(sub) ? sub : 'switches');
  if (view === 'reports') setReportKind(REPORT_KINDS.has(sub) ? sub : 'overview', { silent: true });
  if (view === 'accounts') {
    accountStatusFilter = ACCOUNT_FILTERS.has(sub) ? sub : 'all';
    if (els.sortBy) {
      els.sortBy.value = params.get('sort') || 'reset';
      if (!els.sortBy.value) els.sortBy.value = 'reset';
    }
    const q = params.get('q') || '';
    if (els.searchInput && els.searchInput.value.trim() !== q) els.searchInput.value = q;
  }
  const shown = showView(view);
  // 无权限或未知页面：地址纠正为实际显示的页面
  if (shown !== view) history.replaceState(null, '', routeHash(shown));
  else if (view === 'logs' && sub !== activeLogKind) {
    history.replaceState(null, '', routeHash('logs', activeLogKind));
  } else if (view === 'reports' && sub !== activeReportKind && !(sub === '' && activeReportKind === 'overview')) {
    history.replaceState(
      null,
      '',
      routeHash('reports', activeReportKind === 'overview' ? '' : activeReportKind),
    );
  }
  if (shown === 'accounts') {
    // 详情页「返回账号列表」据此直达，不靠 history.back（详情内切页签会叠加多条历史）
    sessionStorage.setItem(ACCOUNTS_HASH_KEY, location.hash);
    renderList();
  }
  maybeStartCurrentFeatureTour();
}

/** 装插件引导、改密和门禁没结束前不抢功能页引导。 */
function featureTourBlocked() {
  return (
    !currentUser ||
    !currentUser.guideCompleted ||
    forcePasswordRequired ||
    pluginGateRequired ||
    Boolean(els.onboardingDialog?.open) ||
    Boolean(els.forcePasswordDialog?.open) ||
    Boolean(els.forcePluginGateDialog?.open) ||
    featureTourOpen()
  );
}

function maybeStartCurrentFeatureTour() {
  if (featureTourBlocked()) return;
  const { view } = parseRoute();
  void maybeStartFeatureTour({
    feature: view,
    seen: currentUser.guideSeen,
    isAdmin: isAdmin(),
    onSeen: (feature) => {
      if (currentUser && !currentUser.guideSeen.includes(feature)) currentUser.guideSeen.push(feature);
    },
  });
}

window.addEventListener('hashchange', applyRoute);

function renderList() {
  renderSummary(summaryCache);
  syncStatusFilterUi();
  const list = filteredMembers();
  els.empty.classList.toggle('hidden', membersCache.length > 0);
  if (!membersCache.length) {
    els.list.innerHTML = '';
    return;
  }
  // 「全部」时按正常 / 超速 / 临期 / 异常分区，临期夹在中间便于扫
  if (accountStatusFilter === 'all') {
    const ok = list.filter(isOkMember);
    // 超速且不临期的单独成区，避免被 isOkMember 排除后从「全部」里消失
    const speeding = list.filter((m) => isSpeedingMember(m) && !isExpiringMember(m));
    const expiring = list.filter(isExpiringMember);
    const bad = list.filter(isAbnormalMember);
    const parts = [];
    if (ok.length) {
      parts.push(
        `<div class="account-section"><h3 class="account-section-title">正常 <span class="muted">${ok.length}</span></h3>${ok
          .map(renderAccountRow)
          .join('')}</div>`,
      );
    }
    if (speeding.length) {
      parts.push(
        `<div class="account-section account-section--speeding"><h3 class="account-section-title">超速 <span class="muted">${speeding.length}</span></h3>${speeding
          .map(renderAccountRow)
          .join('')}</div>`,
      );
    }
    if (expiring.length) {
      parts.push(
        `<div class="account-section account-section--expiring"><h3 class="account-section-title">临期 <span class="muted">${expiring.length}</span></h3>${expiring
          .map(renderAccountRow)
          .join('')}</div>`,
      );
    }
    if (bad.length) {
      parts.push(
        `<div class="account-section account-section--error"><h3 class="account-section-title">异常 <span class="muted">${bad.length}</span></h3>${bad
          .map(renderAccountRow)
          .join('')}</div>`,
      );
    }
    els.list.innerHTML = parts.length
      ? parts.join('')
      : `<p class="muted filter-empty">无匹配账号</p>`;
    return;
  }
  els.list.innerHTML = list.length
    ? list.map(renderAccountRow).join('')
    : `<p class="muted filter-empty">当前筛选下无账号</p>`;
}

function showView(view) {
  const allowed = new Set(['accounts', 'calendar', 'logs', 'help']);
  if (isAdmin()) {
    allowed.add('users');
    allowed.add('reports');
  }
  const next = allowed.has(view) ? view : 'accounts';
  els.tabAccounts?.classList.toggle('hidden', next !== 'accounts');
  els.tabCalendar?.classList.toggle('hidden', next !== 'calendar');
  els.tabReports?.classList.toggle('hidden', next !== 'reports');
  els.tabLogs?.classList.toggle('hidden', next !== 'logs');
  els.tabUsers?.classList.toggle('hidden', next !== 'users');
  els.tabHelp?.classList.toggle('hidden', next !== 'help');
  // 仅账号列表需要顶部汇总条。
  if (els.summary) els.summary.classList.toggle('hidden', next !== 'accounts');
  document.querySelectorAll('.nav-item').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === next);
  });
  syncNotifyFab(next);
  if (next === 'calendar') {
    if (membersLoaded) renderCalendar();
    else void load().catch((e) => toast(e.message || String(e)));
  }
  if (next === 'accounts' && !membersLoaded) void load().catch((e) => toast(e.message || String(e)));
  if (next === 'logs') void loadLogs();
  if (next === 'reports' && isAdmin()) void loadActiveReport();
  if (next === 'users' && isAdmin()) void loadUsers();
  return next;
}

/**
 * 报表子页：当前概览 / 人员用量 / 上报 / 上个周期。
 * @param {'overview' | 'users' | 'presence' | 'prev'} kind
 * @param {{ silent?: boolean }} [opts] silent=true 只切 UI，不改 hash（由 applyRoute 调用）
 */
function setReportKind(kind, opts = {}) {
  const next = isAdmin() && REPORT_KINDS.has(kind) ? kind : 'overview';
  activeReportKind = next;
  document.querySelectorAll('.reports-nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.report === next);
  });
  document.querySelectorAll('[data-report-pane]').forEach((pane) => {
    pane.classList.toggle('hidden', pane.getAttribute('data-report-pane') !== next);
  });
  els.btnPreloadPrevCycle?.classList.toggle('hidden', next !== 'prev');
  if (!opts.silent) {
    navigate('reports', next === 'overview' ? '' : next);
  }
}

/** 按当前报表子页加载数据。 */
function loadActiveReport() {
  if (activeReportKind === 'users') return loadUserUsageReport();
  if (activeReportKind === 'prev') return loadPreviousCycleReportPage();
  if (activeReportKind === 'presence') return loadPresenceReportPage();
  return loadReports();
}

/** @param {'switches' | 'reports' | 'hookFires' | 'hookChecks' | 'upgrades' | 'refreshes' | 'accounts' | 'logins' | 'ops'} kind */
function setLogKind(kind) {
  const next =
    kind !== 'switches' && LOG_KINDS.has(kind)
      ? isAdmin()
        ? kind
        : 'switches'
      : 'switches';
  if (next !== activeLogKind) logsPage = 1;
  activeLogKind = next;
  document.querySelectorAll('.logs-nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.log === next);
  });
  document.querySelectorAll('[data-log-pane]').forEach((pane) => {
    pane.classList.toggle('hidden', pane.getAttribute('data-log-pane') !== next);
  });
}

/** 账号列表是否已经拉过；启动若落在其它页，先不挡那一页。 */
let membersLoaded = false;
/** @type {Promise<void> | null} */
let membersLoadInflight = null;

async function load() {
  if (membersLoadInflight) return membersLoadInflight;
  membersLoadInflight = (async () => {
    const [data] = await Promise.all([api('/api/members'), fetchApprovals()]);
    membersCache = data.members || [];
    summaryCache = data.summary || {};
    recommendedSwitchId = data.recommendedSwitchId || null;
    if (data.seatLimits) seatLimitsCache = data.seatLimits;
    maxComputers24h = Number(data.maxComputers24h) || 0;
    membersLoaded = true;
    renderList();
    renderApprovalPanel();
    if (!els.tabCalendar?.classList.contains('hidden')) renderCalendar();
    if (!currentCursorChecked) await detectCurrentCursorAccount();
  })().finally(() => {
    membersLoadInflight = null;
  });
  return membersLoadInflight;
}

async function refreshAll(silent = false) {
  if (refreshingAll) return;
  refreshingAll = true;
  setBusy(els.btnRefreshAll, true, '更新中…');
  try {
    await api('/api/refresh-all', { method: 'POST', body: '{}' });
    await load();
    toast(silent ? '已自动更新' : '全部账号已更新');
  } catch (e) {
    toast(e.message || String(e));
  } finally {
    refreshingAll = false;
    setBusy(els.btnRefreshAll, false);
  }
}

function applySettingsToForm() {
  if (els.privacyMode) els.privacyMode.checked = Boolean(settings.privacyMode);
}

/** 默认密码登录后的不可关闭改密弹窗。 */
function openForcePasswordDialog() {
  if (!els.forcePasswordDialog) return;
  if (els.forceNewPassword) els.forceNewPassword.value = '';
  if (els.forceNewPassword2) els.forceNewPassword2.value = '';
  els.forcePasswordError?.classList.add('hidden');
  if (!els.forcePasswordDialog.open) els.forcePasswordDialog.showModal();
  els.forceNewPassword?.focus();
}

/**
 * 让引导内容与用户实际可见权限对齐，避免普通用户看到不能操作的管理员入口。
 */
function onboardingSteps() {
  const steps = [
    {
      kicker: '第 1 步 · 安装插件',
      title: '安装 Reporter 插件',
      text: '点击看板右上角「安装插件」。本机 Grok Build 已打开时会直接安装；否则会打开备用命令窗口，点击复制后在 PowerShell 或 macOS 终端粘贴执行即可。',
      note: '插件会绑定当前看板用户，用于上报本机 Grok Build 的登录状态和使用人信息。',
      image: '/media/onboarding/install-command.png',
      imageAlt: '看板提示复制 PowerShell 安装命令',
      action: 'install',
    },
    {
      kicker: '第 2 步 · 打开 IDE',
      title: '在 Grok Build 切换到 IDE 模式',
      text: '打开 Grok Build 后，点击右上角模式切换位置并选择 IDE 模式。保持 IDE 打开，Reporter 插件才会定时上报当前登录账号。',
      note: 'Agent Review 等模式不等同于 IDE 模式；需要在 Grok Build 的 IDE 窗口中运行插件。',
      image: '/media/onboarding/cursor-ide-mode.png',
      imageAlt: 'Grok Build 右上角模式切换入口',
    },
    {
      kicker: '第 3 步 · 确认上报',
      title: '回到看板确认当前账号',
      text: '插件启动后会自动上报。账号列表会显示当前 Grok Build 账号及使用人；若尚未显示，请确认 Grok Build 已登录且插件已安装。',
    },
    {
      kicker: '第 4 步 · 开始使用',
      title: '切换账号与查看帮助',
      text: isAdmin()
        ? '可用「添加账号」OAuth 登录入池；「推荐使用」会选当前最适合切入的账号。管理员还可查看报表和管理用户。'
        : '可用「添加账号」OAuth 登录入池；「推荐使用」会选当前最适合切入的账号。首次使用会记下本机账号，之后可「恢复本机账号」。',
      warning: '恢复本机账号会用 cursor:// 拉起 IDE；切换在桥不可用时同样拉起。请在 Grok Build 弹窗里确认，并先装好 Reporter 插件。',
      note: '以后可在「说明」页面点击「重新打开引导」，随时回看这些步骤。',
    },
  ];
  return steps;
}

/**
 * 每次切换步骤都重绘静态引导内容，确保按钮文案和进度不会与角色状态脱节。
 */
function renderOnboarding() {
  const steps = onboardingSteps();
  onboardingStep = Math.max(0, Math.min(onboardingStep, steps.length - 1));
  const step = steps[onboardingStep];
  if (!step || !els.onboardingContent) return;
  els.onboardingKicker.textContent = step.kicker;
  els.onboardingTitle.textContent = step.title;
  els.onboardingCount.textContent = `${onboardingStep + 1} / ${steps.length}`;
  els.onboardingProgress.style.setProperty('--guide-steps', String(steps.length));
  els.onboardingProgress.innerHTML = steps
    .map((_, index) => `<span class="${index <= onboardingStep ? 'active' : ''}"></span>`)
    .join('');
  els.onboardingContent.innerHTML = `
    <p class="onboarding-copy">${step.text}</p>
    ${step.action ? '<button type="button" class="btn primary" data-guide-action="install">立即安装插件</button>' : ''}
    ${step.warning ? `<p class="onboarding-note onboarding-note-danger">${step.warning}</p>` : ''}
    ${step.note ? `<p class="onboarding-note">${step.note}</p>` : ''}
    ${step.image ? `<img class="onboarding-image" src="${step.image}" alt="${step.imageAlt}" />` : ''}
  `;
  els.btnGuidePrev.disabled = onboardingStep === 0;
  els.btnGuideNext.textContent = onboardingStep === steps.length - 1 ? '完成引导' : '下一步';
}

/**
 * 重新打开只复看步骤；首次打开才依赖服务端状态决定是否展示。
 */
function openOnboarding() {
  if (!els.onboardingDialog) return;
  onboardingStep = 0;
  renderOnboarding();
  if (!els.onboardingDialog.open) els.onboardingDialog.showModal();
}

/**
 * 写入当前用户的完成状态，避免跨浏览器或跨设备重复展示首次引导。
 */
async function finishOnboarding() {
  try {
    if (!currentUser?.guideCompleted) {
      const data = await api('/api/auth/complete-guide', { method: 'POST', body: '{}' });
      currentUser.guideCompleted = Boolean(data.user?.guideCompleted);
    }
    els.onboardingDialog?.close();
    maybeStartCurrentFeatureTour();
  } catch (e) {
    toast(e.message || String(e));
  }
}

/**
 * 强制改密、插件门禁优先于功能引导，避免多个弹窗争夺焦点。
 */
function maybeStartOnboarding() {
  if (
    !currentUser ||
    currentUser.guideCompleted ||
    forcePasswordRequired ||
    pluginGateRequired ||
    els.forcePasswordDialog?.open ||
    els.forcePluginGateDialog?.open ||
    els.onboardingDialog?.open
  ) {
    return;
  }
  requestAnimationFrame(() => openOnboarding());
}

/** @param {string[]} reasons */
function pluginGateReasonLabels(reasons) {
  const map = {
    missing: '尚未安装 Reporter 插件，或看板未收到过你的上报',
    outdated: '插件版本过旧，须更新到最新版',
    stale: '近期没有有效上报/心跳（请保持 Grok Build IDE 打开）',
  };
  return (reasons || []).map((r) => map[r] || r);
}

/**
 * 渲染不可关闭的插件门禁；改密未完成时不抢焦点。
 */
function openForcePluginGateDialog() {
  if (!els.forcePluginGateDialog || isAdmin()) return;
  if (forcePasswordRequired || els.forcePasswordDialog?.open) return;
  const reasons = pluginGateState?.reasons || [];
  const latest = pluginGateState?.latestVersion || '';
  if (els.forcePluginGateReasons) {
    els.forcePluginGateReasons.innerHTML = pluginGateReasonLabels(reasons)
      .map((text) => `<li>${escapeHtml(text)}</li>`)
      .join('');
  }
  if (els.forcePluginGateLede) {
    els.forcePluginGateLede.textContent = latest
      ? `须安装最新 Reporter（v${latest}），并在 IDE 中完成一次有效上报后才能继续使用看板。`
      : '须安装最新 Reporter 插件，并在 IDE 中完成一次有效上报后才能继续使用看板。';
  }
  if (els.forcePluginGateAccount) {
    if (currentCursorBridgeInfo?.available === false) {
      els.forcePluginGateAccount.textContent =
        '未能识别当前 Grok Build 账号。请确认已在 Grok Build 登录，并切到 IDE 模式。';
    } else if (currentCursorBridgeInfo?.email || currentCursorBridgeInfo?.userId) {
      const account = currentCursorBridgeInfo.email || currentCursorBridgeInfo.userId;
      const member = membersCache.find(
        (m) =>
          (currentCursorBridgeInfo.userId &&
            String(m.userId || '') === String(currentCursorBridgeInfo.userId)) ||
          (currentCursorBridgeInfo.email &&
            String(m.email || '').toLowerCase() ===
              String(currentCursorBridgeInfo.email).toLowerCase()),
      );
      const person = member?.displayName || '名册中未匹配到人员';
      els.forcePluginGateAccount.textContent = `当前 Grok Build 账号：${account} · 对应人员：${person}`;
    } else {
      els.forcePluginGateAccount.textContent =
        '本机桥未连通时无法预览当前账号；点确认后会拉起 Grok Build 并尝试上报。';
    }
  }
  // 轮询会反复进来；已打开时保留自动失败后的手动安装提示。
  if (!els.forcePluginGateDialog.open) {
    pluginGateManualPrompted = false;
    els.forcePluginGateError?.classList.add('hidden');
    if (els.forcePluginGateStatus) els.forcePluginGateStatus.textContent = '';
    els.forcePluginGateDialog.showModal();
  }
}

function closeForcePluginGateDialog() {
  pluginGateRequired = false;
  pluginGateManualPrompted = false;
  if (pluginGatePollTimer) {
    clearInterval(pluginGatePollTimer);
    pluginGatePollTimer = null;
  }
  closeInstallCommandDialog();
  if (els.forcePluginGateDialog?.open) els.forcePluginGateDialog.close();
}

/**
 * 门禁轮询到上报成功为止。手动安装提示出现后不再改写状态文案。
 */
function startPluginGatePoll() {
  if (pluginGatePollTimer) clearInterval(pluginGatePollTimer);
  let tries = 0;
  pluginGatePollTimer = setInterval(() => {
    tries += 1;
    void refreshPluginGateFromMe()
      .then((blocked) => {
        if (!blocked) {
          toast('插件已就绪，上报正常');
          maybeStartOnboarding();
          maybeStartCurrentFeatureTour();
          return;
        }
        if (
          !pluginGateManualPrompted &&
          els.forcePluginGateStatus &&
          tries % 2 === 0
        ) {
          els.forcePluginGateStatus.textContent = `仍在等待有效上报…（已检查 ${tries} 次）请保持 Grok Build IDE 打开`;
        }
        if (tries >= 40) {
          clearInterval(pluginGatePollTimer);
          pluginGatePollTimer = null;
          void promptManualPluginInstall('等待上报超时');
        }
      })
      .catch((e) => {
        if (els.forcePluginGateError) {
          els.forcePluginGateError.textContent = e.message || String(e);
          els.forcePluginGateError.classList.remove('hidden');
        }
      });
  }, 3000);
}

/**
 * 向本机桥提交看板刚签发的安装包。旧插件不认这个地址时返回 false，改走终端命令。
 * @param {number} port
 * @param {string} vsixUrl
 */
async function installVsixViaLocalBridge(port, vsixUrl) {
  const res = await fetch(`http://127.0.0.1:${port}/install-extension`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ vsixUrl }),
    signal: AbortSignal.timeout(120_000),
  });
  const body = await res.json().catch(() => ({}));
  return Boolean(res.ok && body.ok !== false);
}

/**
 * 门禁里直接重装：安装令牌不依赖旧插件签名，装上后覆盖本地旧包。
 * 本机桥不可用或旧插件装不上时，给出可替换本地插件的安装命令。
 * @param {string} reason
 */
async function promptManualPluginInstall(reason) {
  pluginGateManualPrompted = true;
  const detail = String(reason || '').trim();
  const autoFailed = Boolean(detail) && detail !== '请改用手动安装' && detail !== '安装插件';
  if (els.forcePluginGateError) {
    els.forcePluginGateError.textContent = autoFailed
      ? `自动更新失败（${detail}）。请点“安装插件”重装，完成后保持 Grok Build 打开。`
      : '请安装插件。安装命令会先卸掉本地旧插件，再装上当前账号的新包。';
    els.forcePluginGateError.classList.remove('hidden');
  }
  if (els.forcePluginGateStatus) {
    els.forcePluginGateStatus.textContent = '正在准备安装包…';
  }
  try {
    let link = await api('/api/extension/install-link', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    const port = await findLocalBridgePort();
    if (port != null && link.vsixUrl) {
      try {
        if (await installVsixViaLocalBridge(port, link.vsixUrl)) {
          if (els.forcePluginGateStatus) {
            els.forcePluginGateStatus.textContent =
              '插件已提交安装，Grok Build 将重载。上报成功后本窗会自动关闭。';
          }
          startPluginGatePoll();
          return;
        }
      } catch {
        /* 旧插件或桥失败时改用终端命令 */
      }
      link = await api('/api/extension/install-link', {
        method: 'POST',
        body: JSON.stringify({}),
      });
    }
    const isMac = /Macintosh|Mac OS X/i.test(navigator.userAgent);
    const command = isMac ? link.macOneLiner : link.windowsOneLiner;
    if (els.forcePluginGateStatus) {
      els.forcePluginGateStatus.textContent =
        '请复制安装命令，在本机终端执行。命令会替换本地插件，然后请重载 Grok Build 窗口。';
    }
    openInstallCommandDialog(
      command,
      isMac,
      '安装',
      '请点击“复制命令”，在本机终端执行。命令会先卸掉本地旧插件再安装，完成后重载 Grok Build 窗口。',
    );
  } catch (e) {
    if (els.forcePluginGateError) {
      const prefix = autoFailed ? `自动更新失败（${detail}）。` : '';
      els.forcePluginGateError.textContent = `${prefix}安装命令没拿到：${e.message || e}`;
      els.forcePluginGateError.classList.remove('hidden');
    }
  }
  startPluginGatePoll();
}

/**
 * 拉取 /api/auth/me 的门禁字段；普通用户 blocked 时保持弹窗。
 * @returns {Promise<boolean>} 是否仍被挡住
 */
async function refreshPluginGateFromMe() {
  const me = await api('/api/auth/me');
  pluginGateState = me.pluginGate || null;
  if (me.latestPluginVersion) {
    extensionMeta = { ...(extensionMeta || {}), version: me.latestPluginVersion };
  }
  if (isAdmin()) {
    pluginGateRequired = false;
    return false;
  }
  const blocked = Boolean(pluginGateState?.blocked);
  pluginGateRequired = blocked;
  if (!blocked) {
    closeForcePluginGateDialog();
    return false;
  }
  openForcePluginGateDialog();
  return true;
}

/**
 * 确认后：桥可通则装插件+强制上报，否则 cursor:// ensure 拉起 IDE；再轮询直到过关。
 */
async function runPluginGateEnsure() {
  if (!els.btnForcePluginGate) return;
  pluginGateManualPrompted = false;
  els.forcePluginGateError?.classList.add('hidden');
  if (els.forcePluginGateStatus) {
    els.forcePluginGateStatus.textContent = '正在拉起 Grok Build / 更新插件…';
  }
  setBusy(els.btnForcePluginGate, true, '处理中…');
  try {
    await loadExtensionInstallState();
    const needsInstall =
      extensionInstallMode === 'install' ||
      extensionInstallMode === 'update' ||
      (pluginGateState?.reasons || []).includes('missing') ||
      (pluginGateState?.reasons || []).includes('outdated');
    const port = await findLocalBridgePort();
    let usedBridge = false;
    if (port != null) {
      if (needsInstall) {
        const link = await api('/api/extension/install-link', {
          method: 'POST',
          body: JSON.stringify({}),
        });
        if (!(await installVsixViaLocalBridge(port, link.vsixUrl))) {
          throw new Error('本机安装插件失败');
        }
        usedBridge = true;
        if (els.forcePluginGateStatus) {
          els.forcePluginGateStatus.textContent =
            '插件已提交安装，Grok Build 可能即将重载；随后将继续等待上报…';
        }
      }
      try {
        const reportRes = await fetch(`http://127.0.0.1:${port}/report-now`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
          signal: AbortSignal.timeout(30_000),
        });
        if (reportRes.ok) usedBridge = true;
      } catch {
        /* 重载窗口时桥可能短暂不可用 */
      }
    }
    if (!usedBridge) {
      openCursorProtocol(
        'cursor://poiig.cursor-team-usage-reporter/switch?action=ensure',
      );
      if (els.forcePluginGateStatus) {
        els.forcePluginGateStatus.textContent =
          '已用协议拉起 Grok Build。请确认切到 IDE 模式；更新/上报完成后本窗会自动关闭。';
      }
    }
    startPluginGatePoll();
  } catch (e) {
    await promptManualPluginInstall(e.message || String(e));
  } finally {
    setBusy(els.btnForcePluginGate, false);
  }
}

/** 标题旁展示运行中的 git commit 和容器构建时间；悬停可看完整哈希。 */
function renderAppRelease(version, releasedAt) {
  const el = document.getElementById('appRelease');
  if (!el) return;
  const short = version ? version.slice(0, 7) : '';
  const when = formatDateTime(releasedAt);
  const parts = [];
  if (short) parts.push(short);
  if (when) parts.push(when);
  el.textContent = parts.join(' · ');
  el.title = version || '';
}

/** 启动时检查登录身份与是否须强制改密。 */
async function ensurePasswordPolicy() {
  try {
    const me = await api('/api/auth/me');
    currentUser = {
      username: me.username || '—',
      role: me.role || 'user',
      guideCompleted: Boolean(me.guideCompleted),
      guideSeen: Array.isArray(me.guideSeen) ? me.guideSeen : [],
    };
    const passwordUser = document.getElementById('changePasswordUser');
    if (passwordUser) passwordUser.value = me.username || '';
    const days = Number(me.expiringWithinDays);
    if (Number.isFinite(days) && days >= 0) EXPIRING_WITHIN_DAYS = Math.floor(days);
    const weeklyDays = Number(me.expiringWithinDaysWeekly);
    if (Number.isFinite(weeklyDays) && weeklyDays >= 0) {
      EXPIRING_WITHIN_DAYS_WEEKLY = Math.floor(weeklyDays);
    }
    serverBlockSpeedingSwitch = Boolean(me.blockSpeedingSwitch);
    pluginGateState = me.pluginGate || null;
    if (me.latestPluginVersion) {
      extensionMeta = { ...(extensionMeta || {}), version: me.latestPluginVersion };
    }
    renderAppRelease(me.appVersion, me.appReleasedAt);
    applyRoleUi();
    // 按地址恢复页面；面板显隐只走 showView，避免 admin-only 把用户管理挂在账号列表下方
    applyRoute();
    forcePasswordRequired = Boolean(me.mustChangePassword);
    if (forcePasswordRequired || sessionStorage.getItem('ctu_force_password') === '1') {
      openForcePasswordDialog();
    } else if (!isAdmin() && pluginGateState?.blocked) {
      pluginGateRequired = true;
      openForcePluginGateDialog();
    }
  } catch {
    /* 未登录时由 api 跳转登录页 */
  }
}

/**
 * 切换后新增用量：只有切换时快照这一个读数，所以拿同账号下一条切换日志的快照作终点，
 * 没有更晚的记录就用账号当前用量；差值为负说明中间额度周期重置了。
 * @param {any} log
 * @param {any[]} logs 按时间倒序
 * @param {number} index
 */
function switchUsageGainCell(log, logs, index) {
  const start = log.usageTotalPercent;
  if (log.status !== 'success' || start == null) return '<span class="muted">—</span>';
  let end = null;
  let endLabel = '至今';
  // 分页后本页看不到更新的切换，接口会带上下一次切入
  if (Object.prototype.hasOwnProperty.call(log, 'nextSwitch')) {
    const next = log.nextSwitch;
    if (next && next.usageTotalPercent != null) {
      end = Number(next.usageTotalPercent);
      endLabel = `至 ${formatDateTime(next.createdAt)} 再次切入`;
    }
  } else {
    for (let i = index - 1; i >= 0; i--) {
      if (logs[i].memberId === log.memberId && logs[i].usageTotalPercent != null) {
        end = Number(logs[i].usageTotalPercent);
        endLabel = `至 ${formatDateTime(logs[i].createdAt)} 再次切入`;
        break;
      }
    }
  }
  if (end == null) {
    const m = membersCache.find((x) => x.id === log.memberId);
    end =
      m?.lastSnapshot?.meters?.totalPercentUsed ?? m?.lastSnapshot?.meters?.primaryPercent ?? m?.totalPercentUsed ?? null;
  }
  if (end == null) return '<span class="muted">—</span>';
  const gain = Math.round((Number(end) - Number(start)) * 10) / 10;
  const tip = `${formatUsageTotal(start)} → ${formatUsageTotal(end)}（${endLabel}）`;
  if (gain < 0) return `<span class="usage-gain reset" title="${escapeHtml(tip)}">周期已重置</span>`;
  // 单次切换涨 10% 以上算用得多，标橙
  const level = gain === 0 ? 'zero' : gain >= 10 ? 'high' : 'up';
  return `<span class="usage-gain ${level}" title="${escapeHtml(tip)}">+${gain.toFixed(1)}%</span>`;
}

function renderSwitchLogRows(logs) {
  if (!els.switchLogBody) return;
  if (!logs.length) {
    els.switchLogBody.innerHTML = `<tr><td colspan="9" class="muted">暂无切换记录</td></tr>`;
    return;
  }
  els.switchLogBody.innerHTML = logs
    .map((log, index) => {
      const account =
        log.memberDisplayName || log.memberEmail || log.memberUserId || log.memberId || '—';
      const when = formatDateTime(log.createdAt) || log.createdAt || '—';
      return `
          <tr>
            <td>${escapeHtml(when)}</td>
            <td>${escapeHtml(
              log.operatorLabel ||
                formatOperatorLabel(log.operatorUsername, log.operatorAlias),
            )}</td>
            <td>
              <span class="rank-name">${escapeHtml(account)}</span>
              ${
                log.memberEmail && log.memberEmail !== account
                  ? `<span class="rank-sub">${escapeHtml(log.memberEmail)}</span>`
                  : ''
              }
            </td>
            <td class="rank-metric">${escapeHtml(formatUsageTotal(log.usageTotalPercent))}</td>
            <td class="rank-metric">${switchUsageGainCell(log, logs, index)}</td>
            <td>${escapeHtml(log.hostname || '—')}</td>
            <td>${escapeHtml(log.clientIp || '—')}</td>
            <td><span class="badge ${switchStatusClass(log.status)}">${escapeHtml(
              switchStatusLabel(log.status),
            )}</span></td>
            <td class="muted">${escapeHtml(log.error || '—')}</td>
          </tr>
        `;
    })
    .join('');
}

/** 拒绝和失败都算没过，方便日志页只看问题。 */
function hookCheckPassed(log) {
  const f = log?.fields || {};
  if (String(f['步骤'] || '') === '拒绝') return false;
  return String(f['结果'] || '') === '通过';
}

/** 按当前成功/失败筛选画出 Hook 检查表。 */
function renderHookCheckLogs() {
  if (!els.hookCheckLogBody) return;
  els.hookCheckFilter?.querySelectorAll('.filter-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.result === hookCheckResultFilter);
  });
  const logs = hookCheckLogsCache.filter((log) => {
    if (hookCheckResultFilter === 'ok') return hookCheckPassed(log);
    if (hookCheckResultFilter === 'fail') return !hookCheckPassed(log);
    return true;
  });
  els.hookCheckLogBody.innerHTML = logs.length
    ? logs
        .map((log) => {
          const f = log.fields || {};
          const rejected = String(f['步骤'] || '') === '拒绝';
          const ok = hookCheckPassed(log);
          const conclusion = rejected
            ? '拒绝'
            : hookVerifyLabel(f['原因']) || f['结果'] || '—';
          const detail = rejected
            ? f['原因'] || '—'
            : [f['事件'], f['详情']].filter(Boolean).join(' · ') || '—';
          return `<tr>
            <td>${escapeHtml(formatDateTime(log.createdAt) || log.createdAt || '—')}</td>
            <td>${escapeHtml(log.operatorLabel || f['使用人'] || '—')}</td>
            <td>${escapeHtml(f['主机名'] || '—')}</td>
            <td>${escapeHtml(f['来源'] || '每日检查')}</td>
            <td><span class="badge ${ok ? 'ok' : 'danger'}">${escapeHtml(conclusion)}</span></td>
            <td class="muted">${escapeHtml(detail)}</td>
            <td>${escapeHtml(f['插件版本'] || '—')}</td>
            <td>${escapeHtml(f['Grok版本'] || '—')}</td>
          </tr>`;
        })
        .join('')
    : `<tr><td colspan="8" class="muted">${
        hookCheckLogsCache.length ? '当前筛选下无记录' : '暂无 Hook 检查记录'
      }</td></tr>`;
}

/** Hook 自检原因码转成日志/报表上的短句。 */
function hookVerifyLabel(reason) {
  const labels = {
    script_ok: 'Hook 正常',
    hooks_unregistered: 'Hook 未挂上',
    files_missing: 'Hook 脚本缺失',
    hooks_json: 'hooks.json 无法解析',
    no_token: '脚本读不到登录态',
    token_locked: '脚本解不开 Token',
    token_expired: '本机票已过期',
    no_db: '没有 state.vscdb',
    no_build_info: '找不到插件配置',
    node_too_old: 'Hook 用的 Node 过旧',
    http_fail: '脚本连不上看板',
    timeout: '脚本超时',
    no_result: '脚本没有结论',
    script_error: '脚本报错',
    no_userid: '脚本读不到账号',
  };
  const key = String(reason || '').trim();
  return key ? labels[key] || key : '';
}

/** 当前日志页请求参数。 */
function logsPageQuery(extra = '') {
  const params = new URLSearchParams();
  params.set('page', String(logsPage));
  params.set('pageSize', String(LOGS_PAGE_SIZE));
  const q = (els.logsSearch?.value || '').trim();
  if (q) params.set('q', q);
  if (extra) {
    for (const [key, value] of new URLSearchParams(extra)) params.set(key, value);
  }
  return params.toString();
}

/**
 * 画出日志分页条；总页变少时退回最后一页再拉一次。
 * @param {number} total
 */
function paintLogsPager(total) {
  const n = Math.max(0, Number(total) || 0);
  const pages = Math.max(1, Math.ceil(n / LOGS_PAGE_SIZE) || 1);
  if (logsPage > pages) {
    logsPage = pages;
    void loadLogs();
    return;
  }
  renderPager(els.logsPager, {
    page: logsPage,
    pageSize: LOGS_PAGE_SIZE,
    total: n,
    onPage: (page) => {
      logsPage = page;
      void loadLogs();
    },
  });
}

/** 日志页：只拉当前侧栏这一类。第一次打开若等齐全部接口，空表会卡住半秒以上。 */
let logsLoadSeq = 0;

async function loadLogs() {
  setLogKind(activeLogKind);
  const kind = activeLogKind;
  const seq = ++logsLoadSeq;
  try {
    if (kind === 'switches' || !isAdmin()) {
      // 「切换后新增」最新一段要用账号当前用量，直接打开日志页时账号列表可能还没加载
      const membersTask = membersCache.length ? null : api('/api/members').catch(() => null);
      const switchData = await api(`/api/switch-logs?${logsPageQuery()}`);
      const mem = await membersTask;
      if (seq !== logsLoadSeq) return;
      if (mem?.members) membersCache = mem.members;
      switchLogsCache = switchData.logs || [];
      renderSwitchLogRows(switchLogsCache);
      paintLogsPager(switchData.total);
      return;
    }

    if (kind === 'reports' && els.reportLogBody) {
      const data = await api(`/api/report-logs?${logsPageQuery()}`);
      const logs = data?.logs || [];
      if (seq !== logsLoadSeq) return;
      els.reportLogBody.innerHTML = logs.length
        ? logs
            .map(
              (log) => `
          <tr>
            <td>${escapeHtml(formatDateTime(log.createdAt) || log.createdAt || '—')}</td>
            <td>${escapeHtml(
              log.operatorLabel || log.operatorUsername || log.hostRemark || '旧版插件',
            )}</td>
            <td>${escapeHtml(log.memberDisplayName || log.memberEmail || '—')}</td>
            <td>${escapeHtml(
              [log.hostname, log.hostRemark].filter(Boolean).join(' / ') || '—',
            )}</td>
            <td>${escapeHtml(
              [log.pluginVersion, log.pluginBuild].filter(Boolean).join(' · ') || '旧版',
            )}</td>
            <td>${escapeHtml(log.grokVersion || '—')}</td>
            <td><span class="badge ${log.ok ? 'ok' : 'danger'}">${
              log.ok ? '成功' : '失败'
            }</span>${log.error ? ` <span class="muted">${escapeHtml(log.error)}</span>` : ''}${
              !log.ok && log.errorLogs
                ? `<details class="muted"><summary>错误日志</summary><pre>${escapeHtml(log.errorLogs)}</pre></details>`
                : ''
            }</td>
          </tr>`,
            )
            .join('')
        : '<tr><td colspan="7" class="muted">暂无自动上报记录</td></tr>';
      paintLogsPager(data.total);
      return;
    }

    if (kind === 'hookFires' && els.hookFireLogBody) {
      els.hookFireFilter?.querySelectorAll('.filter-tab').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.event === hookFireEventFilter);
      });
      const extra = hookFireEventFilter === 'all' ? '' : `event=${hookFireEventFilter}`;
      const data = await api(`/api/hook-fire-logs?${logsPageQuery(extra)}`);
      const logs = data?.logs || [];
      if (seq !== logsLoadSeq) return;
      const eventLabel = (event) => {
        const key = String(event || '');
        const zh = {
          sessionStart: '会话开始',
          workspaceOpen: '打开工作区',
          stop: '对话结束',
          sessionEnd: '会话结束',
          subagentStop: '子代理结束',
          postToolUseFailure: '工具中断',
          manual: '手动',
        }[key];
        return zh ? `${key}（${zh}）` : key || '—';
      };
      const tokenLabel = (value) => {
        const n = Number(value);
        return n > 0 ? formatTokens(n) : '0';
      };
      els.hookFireLogBody.innerHTML = logs.length
        ? logs
            .map((log) => {
              const f = log.fields || {};
              return `<tr>
            <td>${escapeHtml(formatDateTime(log.createdAt) || log.createdAt || '—')}</td>
            <td>${escapeHtml(log.operatorLabel || f['使用人'] || '—')}</td>
            <td>${escapeHtml(f['主机名'] || '—')}</td>
            <td class="hook-fire-event">${escapeHtml(eventLabel(f['事件']))}</td>
            <td class="num">${escapeHtml(tokenLabel(f['Tokens']))}</td>
            <td>${escapeHtml(f['插件版本'] || '—')}</td>
            <td>${escapeHtml(f['Grok版本'] || '—')}</td>
            <td>${escapeHtml(f['邮箱'] || '—')}</td>
          </tr>`;
            })
            .join('')
        : '<tr><td colspan="8" class="muted">暂无 Hook 触发记录</td></tr>';
      paintLogsPager(data.total);
      return;
    }

    if (kind === 'hookChecks' && els.hookCheckLogBody) {
      const extra = hookCheckResultFilter === 'all' ? '' : `result=${hookCheckResultFilter}`;
      const data = await api(`/api/hook-verify-logs?${logsPageQuery(extra)}`);
      const logs = data?.logs || [];
      if (seq !== logsLoadSeq) return;
      hookCheckLogsCache = logs;
      renderHookCheckLogs();
      paintLogsPager(data.total);
      return;
    }

    if (kind === 'upgrades' && els.upgradeLogBody) {
      const data = await api(`/api/upgrade-logs?${logsPageQuery()}`);
      const logs = data?.logs || [];
      if (seq !== logsLoadSeq) return;
      const sourceLabel = (s) =>
        ({ hook: 'Hook', ide: 'IDE', manual: '手动', gate: '登录门禁' }[String(s || '')] ||
        s ||
        '—');
      els.upgradeLogBody.innerHTML = logs.length
        ? logs
            .map((log) => {
              const f = log.fields || {};
              const ok = String(f['结果'] || '') === '成功';
              const ver =
                [f['旧版本'], f['新版本']].filter(Boolean).join(' → ') || f['新版本'] || '—';
              return `<tr>
            <td>${escapeHtml(formatDateTime(log.createdAt) || log.createdAt || '—')}</td>
            <td>${escapeHtml(log.operatorLabel || f['操作者'] || '—')}</td>
            <td>${escapeHtml(sourceLabel(f['来源']))}</td>
            <td>${escapeHtml(ver)}</td>
            <td>${escapeHtml(f['Grok版本'] || '—')}</td>
            <td>${escapeHtml(f['主机名'] || '—')}</td>
            <td><span class="badge ${ok ? 'ok' : 'danger'}">${escapeHtml(
              f['结果'] || '—',
            )}</span>${
              f['错误'] ? ` <span class="muted">${escapeHtml(f['错误'])}</span>` : ''
            }</td>
          </tr>`;
            })
            .join('')
        : '<tr><td colspan="7" class="muted">暂无插件升级记录</td></tr>';
      paintLogsPager(data.total);
      return;
    }

    if (kind === 'logins' && els.loginLogBody) {
      const data = await api(`/api/login-logs?${logsPageQuery()}`);
      const logs = data?.logs || [];
      if (seq !== logsLoadSeq) return;
      els.loginLogBody.innerHTML = logs.length
        ? logs
            .map(
              (log) => `
          <tr>
            <td>${escapeHtml(formatDateTime(log.createdAt) || log.createdAt || '—')}</td>
            <td>${escapeHtml(log.operatorLabel || log.username || '—')}</td>
            <td><span class="badge ${log.ok ? 'ok' : 'danger'}">${
              log.ok ? '成功' : '失败'
            }</span></td>
            <td>${escapeHtml(log.ip || '—')}</td>
            <td class="muted">${escapeHtml(log.userAgent || '—')}</td>
          </tr>`,
            )
            .join('')
        : '<tr><td colspan="5" class="muted">暂无登录记录</td></tr>';
      paintLogsPager(data.total);
      return;
    }

    if (kind === 'refreshes' && els.refreshLogBody) {
      const data = await api(`/api/refresh-logs?${logsPageQuery()}`);
      const logs = data?.logs || [];
      if (seq !== logsLoadSeq) return;
      els.refreshLogBody.innerHTML = logs.length
        ? logs
            .map((log) => {
              const f = log.fields || {};
              const result =
                f['结果'] ||
                (f['完成'] ? `成功 ${f['成功'] || 0} / 失败 ${f['失败'] || 0}` : '') ||
                f['步骤'] ||
                '开始';
              const resultText = String(result || '');
              let badgeClass = 'muted';
              if (resultText === '成功' || /^成功\s/.test(resultText)) badgeClass = 'ok';
              else if (resultText === '失败' || /失败/.test(resultText)) badgeClass = 'danger';
              else if (/网络抖动/.test(resultText)) badgeClass = 'warn';
              const accountRaw = f['账号'] || f['账号列表'] || '';
              const account = String(accountRaw).split(/\s+id=/)[0].trim() || '—';
              const update =
                f['更新'] ||
                f['步骤'] ||
                [
                  f['拉取记录数'] != null ? `拉取 ${f['拉取记录数']}` : '',
                  f['落库记录数'] != null ? `落库 ${f['落库记录数']}` : '',
                ]
                  .filter(Boolean)
                  .join(' / ') ||
                (f['完成'] ? resultText : resultText === '开始' ? '开始刷新' : '—');
              return `<tr>
              <td>${escapeHtml(formatDateTime(log.createdAt) || log.createdAt || '—')}</td>
              <td>${escapeHtml(log.action || '—')}</td>
              <td>${escapeHtml(account)}</td>
              <td>${escapeHtml(update)}</td>
              <td>${escapeHtml([f['来源'], f['触发']].filter(Boolean).join(' / ') || '—')}</td>
              <td><span class="badge ${badgeClass}">${escapeHtml(resultText)}</span>${
                f['错误'] ? ` <span class="muted">${escapeHtml(f['错误'])}</span>` : ''
              }</td>
            </tr>`;
            })
            .join('')
        : '<tr><td colspan="6" class="muted">暂无刷新记录</td></tr>';
      paintLogsPager(data.total);
      return;
    }

    if (kind === 'accounts' && els.accountLogBody) {
      const data = await api(`/api/account-logs?${logsPageQuery()}`);
      const logs = data?.logs || [];
      if (seq !== logsLoadSeq) return;
      const fmt = (iso) => (iso ? formatDateTime(iso) || iso : '');
      els.accountLogBody.innerHTML = logs.length
        ? logs
            .map((log) => {
              const f = log.fields || {};
              const resultText = String(f['结果'] || f['步骤'] || '—');
              const badgeClass =
                resultText === '成功' ? 'ok' : resultText === '失败' ? 'danger' : 'muted';
              const account = String(f['账号'] || f['显示名'] || '').split(/\s+id=/)[0].trim() || '—';
              const detail =
                [
                  f['步骤'],
                  log.action === '续票'
                    ? [fmt(f['原有效期']), fmt(f['新有效期'])].filter(Boolean).join(' → ')
                    : [f['邮箱'], f['票据有效至'] ? `有效至 ${fmt(f['票据有效至'])}` : '']
                        .filter(Boolean)
                        .join(' · '),
                ]
                  .filter(Boolean)
                  .join(' · ');
              return `<tr>
              <td>${escapeHtml(formatDateTime(log.createdAt) || log.createdAt || '—')}</td>
              <td>${escapeHtml(log.action || '—')}</td>
              <td>${escapeHtml(account)}</td>
              <td>${escapeHtml([detail, f['票型']].filter(Boolean).join(' · ') || '—')}</td>
              <td>${escapeHtml([f['操作者'], f['来源'] || f['触发']].filter(Boolean).join(' / ') || '—')}</td>
              <td><span class="badge ${badgeClass}">${escapeHtml(resultText)}</span>${
                f['错误'] ? ` <span class="muted">${escapeHtml(f['错误'])}</span>` : ''
              }</td>
            </tr>`;
            })
            .join('')
        : '<tr><td colspan="6" class="muted">暂无添加账号 / 续票记录</td></tr>';
      paintLogsPager(data.total);
      return;
    }

    if (kind === 'ops' && els.opsLogBody) {
      const data = await api(`/api/app-logs?${logsPageQuery()}`);
      const logs = data?.logs || [];
      if (seq !== logsLoadSeq) return;
      els.opsLogBody.innerHTML = logs.length
        ? logs
            .map((log) => {
              const f = log.fields || {};
              const detail = String(log.line || '')
                .replace(/^\[[^\]]+\]\s*\[[^\]]+\]\s*/, '')
                .trim();
              return `<tr>
              <td>${escapeHtml(formatDateTime(log.createdAt) || log.createdAt || '—')}</td>
              <td>${escapeHtml(log.action || '—')}</td>
              <td>${escapeHtml(f['步骤'] || '—')}</td>
              <td class="muted">${escapeHtml(detail || '—')}</td>
            </tr>`;
            })
            .join('')
        : '<tr><td colspan="4" class="muted">暂无操作记录</td></tr>';
      paintLogsPager(data.total);
    }
  } catch (e) {
    if (seq !== logsLoadSeq) return;
    toast(e.message || String(e));
  }
}

/** 报表页：图表（用量趋势、切换量），不含明细日志。 */
async function loadReports() {
  if (!isAdmin()) return;
  try {
    const [mem, data, switchData, subReport, todayModelData] = await Promise.all([
      api('/api/members'),
      api('/api/reports/switches?limit=500'),
      api('/api/switch-logs?limit=500'),
      api('/api/reports/subscriptions'),
      api('/api/usage/today-models').catch(() => null),
    ]);
    membersCache = mem.members || [];
    // 概览报表不计 Free（列表缓存仍保留完整名单，供其它页用）
    const reportMembers = membersCache.filter((m) => !isFreePlanMember(m));
    const operators = data.operators || [];
    const recent = switchData.logs || data.recent || [];

    // 团队日均用量：各账号 usagePercentHistory 按日平均
    /** @type {Map<string, { sum: number, n: number }>} */
    const byDate = new Map();
    for (const m of reportMembers) {
      for (const row of m.usagePercentHistory || []) {
        if (row?.total == null || !row.date) continue;
        const cur = byDate.get(row.date) || { sum: 0, n: 0 };
        cur.sum += Number(row.total) || 0;
        cur.n += 1;
        byDate.set(row.date, cur);
      }
    }
    const teamSeries = [...byDate.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(-30)
      .map(([date, v]) => ({
        label: date,
        value: v.n ? Math.round((v.sum / v.n) * 10) / 10 : 0,
      }));
    renderLineChart(els.chartTeamUsage, teamSeries, '#4daafc', (v) => `${v}%`);

    // 近 14 日切换量
    const dayKeys = [];
    const now = new Date();
    for (let i = 13; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      dayKeys.push(key);
    }
    /** @type {Map<string, number>} */
    const switchByDay = new Map(dayKeys.map((k) => [k, 0]));
    for (const log of recent) {
      const day = String(log.createdAt || '').slice(0, 10);
      if (switchByDay.has(day)) switchByDay.set(day, (switchByDay.get(day) || 0) + 1);
    }
    renderBarChart(
      els.chartSwitchDaily,
      dayKeys.map((k) => ({ label: k, value: switchByDay.get(k) || 0 })),
      '#38d6c7',
      (v) => String(Math.round(v)),
    );

    const nameOf = (m) => (m.displayName || m.email || m.id || '—').trim();
    const planBadgeOf = (m) => {
      const raw = m.lastSnapshot?.plan?.planName || m.lastSnapshot?.plan?.membershipType || 'unknown';
      return { text: formatPlanLabel(raw), className: planBadgeClass(raw) };
    };
    const tokensFmt = (v) => (v > 0 ? formatTokens(v) : '0');
    /** 概览横向条：官方档位（Pro+/Super 优先）再按数值 */
    const byTierThenValue = (a, b) => {
      const ra = planTierRank(a.m?.planName || a.m?.lastSnapshot?.plan?.planName, a.m?.membershipType);
      const rb = planTierRank(b.m?.planName || b.m?.lastSnapshot?.plan?.planName, b.m?.membershipType);
      if (ra !== rb) return ra - rb;
      return (Number(b.value) || 0) - (Number(a.value) || 0);
    };

    // 团队每日 tokens / 花费 / 请求：各账号 spend.daily（近 30 日）按日求和
    /** @type {Map<string, { tokens: number, dollars: number, requests: number }>} */
    const teamDaily = new Map();
    for (const m of reportMembers) {
      for (const d of m.lastSnapshot?.spend?.daily || []) {
        if (!d?.date) continue;
        const cur = teamDaily.get(d.date) || { tokens: 0, dollars: 0, requests: 0 };
        cur.tokens += Number(d.tokens) || 0;
        cur.dollars += Number(d.dollars) || 0;
        cur.requests += Number(d.requests) || 0;
        teamDaily.set(d.date, cur);
      }
    }
    const dailyRows = [...teamDaily.entries()].sort((a, b) => a[0].localeCompare(b[0])).slice(-30);
    renderBarChart(
      els.chartTeamTokens,
      dailyRows.map(([date, v]) => ({ label: date, value: v.tokens })),
      '#7c9cff',
      tokensFmt,
    );
    renderBarChart(
      els.chartTeamSpend,
      dailyRows.map(([date, v]) => ({ label: date, value: Math.round(v.dollars * 100) / 100 })),
      '#f0b35a',
      (v) => money(v, v >= 100 ? 0 : 2),
    );
    renderBarChart(
      els.chartTeamRequests,
      dailyRows.map(([date, v]) => ({ label: date, value: v.requests })),
      '#5fd18b',
      (v) => String(Math.round(v)),
    );

    const monthlyMembers = reportMembers.filter((m) => !isWeeklyMember(m));
    const weeklyMembers = reportMembers.filter((m) => isWeeklyMember(m));

    /** @param {typeof reportMembers} list */
    const remainingOf = (list) =>
      list
        .map((m) => ({ m, value: remainingPercent(m) }))
        .filter((r) => r.value != null)
        .sort(byTierThenValue)
        .map(({ m, value }) => ({
          label: nameOf(m),
          badge: planBadgeOf(m),
          value,
          href: `/detail.html?id=${encodeURIComponent(m.id)}`,
          color: value < 20 ? '#f26d6d' : value < 40 ? '#f0b35a' : '#5fd18b',
          tip: `${nameOf(m)} · 剩余 ${value.toFixed(1)}% · 点击进详情`,
        }));
    const remainingMonthly = remainingOf(monthlyMembers);
    const remainingWeekly = remainingOf(weeklyMembers);
    renderHorizontalBars(els.chartAccountUsageMonthly, remainingMonthly, '#5fd18b', (v) => `${v.toFixed(1)}%`, {
      max: 100,
    });
    renderHorizontalBars(els.chartAccountUsageWeekly, remainingWeekly, '#38d6c7', (v) => `${v.toFixed(1)}%`, {
      max: 100,
    });

    /** @param {typeof reportMembers} list */
    const paceOf = (list) =>
      list
        .map((m) => ({ m, pace: computeUsagePace(m) }))
        .filter((r) => r.pace)
        .map(({ m, pace }) => ({ m, value: pace.projectedEndPercent, pace }))
        .sort(byTierThenValue)
        .map(({ m, pace, value }) => ({
          label: nameOf(m),
          badge: planBadgeOf(m),
          value,
          href: `/detail.html?id=${encodeURIComponent(m.id)}`,
          color: value >= 100 ? '#f26d6d' : value >= 90 ? '#f0b35a' : '#8aa2ff',
          tip: `${nameOf(m)} · 已用 ${pace.usedPercent}% · 日均 ${pace.dailyPercent}%/工作日 · 预计期末 ${value}% · 点击进详情`,
        }));
    const paceMonthly = paceOf(monthlyMembers);
    const paceWeekly = paceOf(weeklyMembers);
    const paceRows = [...paceMonthly, ...paceWeekly];
    const remainingRows = [...remainingMonthly, ...remainingWeekly];
    renderHorizontalBars(
      els.chartAccountPaceMonthly,
      paceMonthly,
      '#8aa2ff',
      (v) => `${v.toFixed(1)}%`,
      { max: Math.max(100, ...paceMonthly.map((r) => r.value), 1) },
    );
    renderHorizontalBars(
      els.chartAccountPaceWeekly,
      paceWeekly,
      '#c38bff',
      (v) => `${v.toFixed(1)}%`,
      { max: Math.max(100, ...paceWeekly.map((r) => r.value), 1) },
    );

    /** @param {typeof reportMembers} list */
    const tokensOf = (list) =>
      list
        .map((m) => ({
          m,
          value: (m.lastSnapshot?.spend?.daily || []).reduce((s, d) => s + (Number(d.tokens) || 0), 0),
        }))
        .filter((r) => r.value > 0)
        .sort(byTierThenValue)
        .map(({ m, value }) => ({
          label: nameOf(m),
          badge: planBadgeOf(m),
          value,
          href: `/detail.html?id=${encodeURIComponent(m.id)}`,
          tip: `${nameOf(m)} · ${formatTokens(value)} · 点击进详情`,
        }));
    renderHorizontalBars(els.chartAccountTokensMonthly, tokensOf(monthlyMembers), '#7c9cff', tokensFmt);
    renderHorizontalBars(els.chartAccountTokensWeekly, tokensOf(weeklyMembers), '#38d6c7', tokensFmt);

    // 今日模型分布：点条下钻到该模型各账号用量
    const todayModels = Array.isArray(todayModelData?.models) ? todayModelData.models : [];
    const modelTotal = todayModels.reduce((s, r) => s + (Number(r.tokens) || 0), 0);
    const modelRows = todayModels.map((r) => ({
      label: r.model,
      value: Number(r.tokens) || 0,
      drill: r.model,
      tip: `${r.model} · ${formatTokens(r.tokens)} · ${modelTotal ? ((Number(r.tokens) / modelTotal) * 100).toFixed(1) : 0}% · 点击下钻账号`,
    }));
    renderHorizontalBars(
      els.chartTodayModels,
      todayModelData ? modelRows : [],
      '#c38bff',
      (v) => `${formatTokens(v)} · ${modelTotal ? ((v / modelTotal) * 100).toFixed(1) : 0}%`,
    );

    // 顶部指标
    const sum30 = dailyRows.reduce(
      (s, [, v]) => ({ tokens: s.tokens + v.tokens, dollars: s.dollars + v.dollars, requests: s.requests + v.requests }),
      { tokens: 0, dollars: 0, requests: 0 },
    );
    const avgLeft = remainingRows.length
      ? remainingRows.reduce((s, r) => s + r.value, 0) / remainingRows.length
      : null;
    const overCount = paceRows.filter((r) => r.value >= 100).length;
    const lowCount = remainingRows.filter((r) => r.value < 20).length;
    const switch14 = [...switchByDay.values()].reduce((s, v) => s + v, 0);
    if (els.reportKpis) {
      els.reportKpis.innerHTML = `
        <article class="stat"><p class="label">近 30 日 Tokens</p><p class="value">${escapeHtml(formatTokens(sum30.tokens))}</p><p class="note">日均 ${escapeHtml(formatTokens(dailyRows.length ? sum30.tokens / dailyRows.length : 0))}</p></article>
        <article class="stat"><p class="label">近 30 日花费</p><p class="value">${escapeHtml(money(sum30.dollars, 0))}</p><p class="note">请求 ${sum30.requests} 次</p></article>
        <article class="stat"><p class="label">平均剩余用量</p><p class="value">${avgLeft == null ? '—' : `${avgLeft.toFixed(1)}%`}</p><p class="note">剩余 &lt;20% 的账号 ${lowCount} 个</p></article>
        <article class="stat"><p class="label">预计期末超额</p><p class="value ${overCount ? 'danger' : ''}">${overCount}</p><p class="note">按工作日节奏推算</p></article>
        <article class="stat"><p class="label">近 14 日切换</p><p class="value">${switch14}</p><p class="note">日均 ${(switch14 / 14).toFixed(1)} 次</p></article>
        <article class="stat"><p class="label">活跃使用人</p><p class="value">${Number(subReport?.activeUserCount) || 0}</p><p class="note">${escapeHtml((subReport?.activeUsers || []).slice(0, 6).join('、') || '当前席位无人')}</p></article>
        <article class="stat"><p class="label">当月订阅费用</p><p class="value">${escapeHtml(money(subReport?.monthSubscriptionUsd, 0))}</p><p class="note">付费账号 ${subReport?.pricedAccounts || 0} 个 · 美元</p></article>
      `;
    }
    renderSubscriptionReport(subReport);

    // 按人切换量
    const byUser = operators
      .map((row) => ({
        label: row.operatorLabel || formatOperatorLabel(row.username, row.alias) || row.username,
        value: Number(row.switchCount) || 0,
      }))
      .filter((r) => r.value > 0)
      .slice(0, 12);
    renderHorizontalBars(els.chartSwitchByUser, byUser, '#ffb86b', (v) => String(Math.round(v)));
  } catch (e) {
    toast(e.message || String(e));
  }
}

/**
 * 画出各订阅档的周期均用量和每美元 Tokens。
 * @param {any} report
 */
function renderSubscriptionReport(report) {
  const table = els.subscriptionReportTable;
  if (!table) return;
  const plans = Array.isArray(report?.plans) ? report.plans : [];
  if (els.subscriptionReportNote) {
    const best = report?.bestPlan ? `当前每美元 Tokens 最高的是 ${report.bestPlan}。` : '';
    els.subscriptionReportNote.textContent =
      `活跃使用人按当前席位去重。月费优先用账号快照价签，缺省用公开标价（美元、不含税）。周订用量按 52/12 折合到月，再比每美元 Tokens。${best}`;
  }
  if (!plans.length) {
    table.innerHTML = '<p class="muted">暂无付费订阅</p>';
    return;
  }
  const dash = (v, fmt) => (v == null || !Number.isFinite(Number(v)) ? '—' : fmt(Number(v)));
  table.innerHTML = `<table class="rank-table">
    <thead>
      <tr>
        <th>订阅</th>
        <th class="num">账号</th>
        <th class="num">月费</th>
        <th>周期</th>
        <th class="num">均周期 Tokens</th>
        <th class="num">均周期请求</th>
        <th class="num">均收尾%</th>
        <th class="num">折合月 Tokens</th>
        <th class="num">每美元 Tokens</th>
        <th class="num">活跃使用人</th>
      </tr>
    </thead>
    <tbody>
      ${plans
        .map((p) => {
          const cycle = p.cycleKind === 'weekly' ? '周' : '月';
          return `<tr>
            <td>${escapeHtml(p.plan || '—')}</td>
            <td class="num">${p.accountCount || 0}</td>
            <td class="num">${escapeHtml(dash(p.monthlyUsd, (n) => money(n, 0)))}</td>
            <td>${cycle}</td>
            <td class="num">${escapeHtml(dash(p.avgCycleTokens, (n) => formatTokens(n)))}</td>
            <td class="num">${escapeHtml(dash(p.avgCycleRequests, (n) => String(Math.round(n))))}</td>
            <td class="num">${escapeHtml(dash(p.avgClosePct, (n) => `${n.toFixed(1)}%`))}</td>
            <td class="num">${escapeHtml(dash(p.monthlyTokens, (n) => formatTokens(n)))}</td>
            <td class="num">${escapeHtml(dash(p.tokensPerUsd, (n) => formatTokens(n)))}</td>
            <td class="num">${p.activeUserCount || 0}</td>
          </tr>`;
        })
        .join('')}
    </tbody>
  </table>`;
}

/** 上报报表页专用加载。 */
/** 丢掉过期的请求，快速切换日期时不让旧日期的数据盖上来。 */
let userUsageSeq = 0;

/** 人员用量报表：按选定日期看每个人的排行和账号拆分。 */
async function loadUserUsageReport() {
  if (!isAdmin()) return;
  const seq = ++userUsageSeq;
  const select = document.getElementById('userUsageDate');
  const note = document.getElementById('userUsageNote');
  const body = document.getElementById('userUsageBody');
  document.getElementById('userUsageHead').innerHTML = USER_USAGE_HEAD;
  body.innerHTML = `<tr><td colspan="6" class="muted">加载中…</td></tr>`;
  try {
    const report = await api(`/api/reports/user-usage?date=${encodeURIComponent(select.value)}`);
    if (seq !== userUsageSeq) return;
    const days = [];
    // 用 UTC 逐日回退，避免本地时区换算把日期挪一天
    const min = Date.parse(report.minDate);
    for (let t = Date.parse(report.maxDate); t >= min; t -= 86400000) {
      const day = new Date(t).toISOString().slice(0, 10);
      days.push(`<option value="${day}">${day === report.maxDate ? `${day}（今天）` : day}</option>`);
    }
    select.innerHTML = days.join('');
    select.value = report.date;
    note.textContent = `当日合计 ${formatTokens(report.totalTokens) || '0'} Tokens。一人用了多个账号时分行显示。由插件 Hook 上报，保留近 30 日，含号池外账号；子代理用量可能未计入。`;
    body.innerHTML = userUsageRowsHtml(report);
  } catch (e) {
    if (seq !== userUsageSeq) return;
    body.innerHTML = `<tr><td colspan="6" class="muted">加载失败：${escapeHtml(e?.message || String(e))}</td></tr>`;
  }
}

document.getElementById('userUsageDate')?.addEventListener('change', loadUserUsageReport);

async function loadPresenceReportPage() {
  if (!isAdmin()) return;
  try {
    const report = await api('/api/reports/presence');
    renderPresenceReport(report);
  } catch (e) {
    if (els.presenceReportNote) {
      els.presenceReportNote.textContent = `上报报表加载失败：${e.message || e}`;
    }
    toast(e.message || String(e));
  }
}

/**
 * 上报报表：日次数、时段频率、按人汇总。
 * @param {any} report
 */
function renderPresenceReport(report) {
  if (!report) return;
  const days = Number(report.days) || 7;
  const retained = Number(report.retained) || 0;
  const retainedMax = Number(report.retainedMax) || 0;
  const oldest = report.oldestAt ? formatDateTime(report.oldestAt) : '';
  if (els.presenceReportNote) {
    const cap = retainedMax ? `上报日志只保留最近 ${retainedMax} 条` : '上报日志有保留上限';
    const cut = report.truncated ? '，窗口开头可能已被裁掉' : '';
    els.presenceReportNote.textContent =
      `仅管理员可见。Hook 在打开会话时上报，IDE 约每 10 分钟备份上报。每天第一次 IDE 上报会检查本机 Hook 是否挂上、脚本能否运行。${cap}${cut}` +
      (oldest ? `。当前最早一条 ${oldest}` : '') +
      `。统计近 ${days} 日；当前保留 ${retained} 条。工作日 9–18 点为 0，或一边有上报另一边为 0，标成异常。`;
  }
  const today = report.today || {};
  const yesterday = report.yesterday || {};
  const win = report.window || {};
  const peak =
    report.peakHour == null ? '—' : `${String(report.peakHour).padStart(2, '0')}:00`;
  const anomalyCount = Number(report.anomalyCount) || 0;
  const todayIde = Number(today.ide) || 0;
  const todayHook = Number(today.hook) || 0;
  if (els.presenceReportKpis) {
    els.presenceReportKpis.innerHTML = `
      <article class="stat"><p class="label">今日 IDE</p><p class="value ${todayIde === 0 ? 'danger' : ''}">${todayIde}</p><p class="note">${Number(today.userCount) || 0} 人 · ${Number(today.hostCount) || 0} 台 · 成功率 ${today.okRate == null ? '—' : `${today.okRate}%`}</p></article>
      <article class="stat"><p class="label">今日 Hook</p><p class="value ${todayHook === 0 && todayIde > 0 ? 'danger' : ''}">${todayHook}</p><p class="note">失败 ${Number(today.hookFail) || 0} 次</p></article>
      <article class="stat"><p class="label">异常</p><p class="value ${anomalyCount ? 'danger' : ''}">${anomalyCount}</p><p class="note">Hook 缺失 ${Number(report.hookMissingUsers) || 0} 人 · IDE 缺失 ${Number(report.ideMissingUsers) || 0} 人</p></article>
      <article class="stat"><p class="label">昨日 IDE / Hook</p><p class="value">${Number(yesterday.ide) || 0} / ${Number(yesterday.hook) || 0}</p><p class="note">失败 ${(Number(yesterday.ideFail) || 0) + (Number(yesterday.hookFail) || 0)} 次</p></article>
      <article class="stat"><p class="label">近 ${days} 日 IDE</p><p class="value">${Number(win.ide) || 0}</p><p class="note">日均 ${Number(win.idePerDay) || 0} 次 · 成功率 ${win.okRate == null ? '—' : `${win.okRate}%`}</p></article>
      <article class="stat"><p class="label">近 ${days} 日 Hook</p><p class="value">${Number(win.hook) || 0}</p><p class="note">日均 ${Number(win.hookPerDay) || 0} 次</p></article>
      <article class="stat"><p class="label">高峰时段</p><p class="value">${escapeHtml(peak)}</p><p class="note">近 ${days} 日合计最多</p></article>
    `;
  }

  const anomalies = Array.isArray(report.anomalies) ? report.anomalies : [];
  if (els.presenceAnomalyCard) els.presenceAnomalyCard.classList.toggle('hidden', !anomalies.length);
  if (els.presenceAnomalyTable) {
    els.presenceAnomalyTable.innerHTML = anomalies.length
      ? `<table class="rank-table"><thead><tr>
          <th>范围</th><th>对象</th><th>说明</th>
        </tr></thead><tbody>${anomalies
          .map((row) => {
            const scope = { user: '使用人', day: '日期', hour: '时段' }[row.scope] || row.scope || '—';
            const who =
              row.operatorLabel ||
              row.username ||
              row.date ||
              (row.hour != null ? `${String(row.hour).padStart(2, '0')}:00` : '—');
            return `<tr>
              <td>${escapeHtml(scope)}</td>
              <td>${escapeHtml(who)}</td>
              <td><span class="badge danger">异常</span> ${escapeHtml(row.text || '')}</td>
            </tr>`;
          })
          .join('')}</tbody></table>`
      : '<p class="muted">暂无异常</p>';
  }

  /** @param {number} n @param {boolean} bad */
  const zeroCell = (n, bad) => {
    const v = Number(n) || 0;
    return bad && v === 0 ? `<td class="zero-anomaly">0</td>` : `<td>${v}</td>`;
  };

  /** 每日 IDE 自检结论，挂在状态旁边。 */
  const hookVerifyNote = (verify) => {
    if (!verify?.reason) return '';
    const text = hookVerifyLabel(verify.reason);
    const when = verify.at ? formatDateTime(verify.at) || verify.at : '';
    const title = [text, verify.detail, when].filter(Boolean).join(' · ');
    const cls = verify.ok ? 'ok' : 'danger';
    return ` <span class="badge ${cls}" title="${escapeHtml(title)}">${escapeHtml(text)}</span>`;
  };

  const daily = Array.isArray(report.daily) ? report.daily : [];
  if (els.presenceDailyTable) {
    els.presenceDailyTable.innerHTML = daily.length
      ? `<table class="rank-table"><thead><tr>
          <th>日期</th><th>IDE</th><th>Hook</th><th>合计</th><th>人数</th><th>主机</th><th>成功率</th><th>IDE 失败</th><th>Hook 失败</th>
        </tr></thead><tbody>${daily
          .map((row) => {
            const ide = Number(row.ide) || 0;
            const hook = Number(row.hook) || 0;
            return `<tr>
              <td>${escapeHtml(row.date || '—')}</td>
              ${zeroCell(ide, row.ideZeroAnomaly || row.zeroAnomaly)}
              ${zeroCell(hook, row.hookZeroAnomaly || row.zeroAnomaly)}
              ${zeroCell(ide + hook, row.zeroAnomaly)}
              <td>${Number(row.userCount) || 0}</td>
              <td>${Number(row.hostCount) || 0}</td>
              <td>${row.okRate == null ? '—' : `${row.okRate}%`}</td>
              <td>${Number(row.ideFail) || 0}</td><td>${Number(row.hookFail) || 0}</td>
            </tr>`;
          })
          .join('')}</tbody></table>`
      : '<p class="muted">暂无上报</p>';
  }
  const intFmt = (v) => String(Math.round(v));
  renderBarChart(
    els.chartPresenceDailyIde,
    daily.map((row) => ({ label: row.date, value: Number(row.ide) || 0 })),
    '#7c9cff',
    intFmt,
  );
  renderBarChart(
    els.chartPresenceDailyHook,
    daily.map((row) => ({ label: row.date, value: Number(row.hook) || 0 })),
    '#38d6c7',
    intFmt,
  );

  const hourly = Array.isArray(report.hourly) ? report.hourly : [];
  const todayHourly = Array.isArray(report.todayHourly) ? report.todayHourly : [];
  renderBarChart(
    els.chartPresenceHourIde,
    hourly.map((row) => ({ label: row.label || String(row.hour).padStart(2, '0'), value: Number(row.ide) || 0 })),
    '#7c9cff',
    intFmt,
  );
  renderBarChart(
    els.chartPresenceHourHook,
    hourly.map((row) => ({ label: row.label || String(row.hour).padStart(2, '0'), value: Number(row.hook) || 0 })),
    '#38d6c7',
    intFmt,
  );
  if (els.presenceHourTable) {
    els.presenceHourTable.innerHTML = hourly.length
      ? `<table class="rank-table"><thead><tr>
          <th>时段</th><th>今日 IDE</th><th>今日 Hook</th>
          <th>近 ${days} 日 IDE</th><th>近 ${days} 日 Hook</th>
          <th>IDE 日均</th><th>Hook 日均</th>
        </tr></thead><tbody>${hourly
          .map((row, i) => {
            const todayRow = todayHourly[i] || {};
            const label = `${row.label || String(row.hour).padStart(2, '0')}:00`;
            return `<tr>
              <td>${escapeHtml(label)}</td>
              ${zeroCell(todayRow.ide, todayRow.ideZeroAnomaly)}
              ${zeroCell(todayRow.hook, todayRow.hookZeroAnomaly)}
              <td>${Number(row.ide) || 0}</td><td>${Number(row.hook) || 0}</td>
              <td>${Number(row.idePerDay) || 0}</td><td>${Number(row.hookPerDay) || 0}</td>
            </tr>`;
          })
          .join('')}</tbody></table>`
      : '<p class="muted">暂无上报</p>';
  }

  const users = Array.isArray(report.users) ? report.users : [];
  if (els.presenceUserTable) {
    els.presenceUserTable.innerHTML = users.length
      ? `<table class="rank-table"><thead><tr>
          <th>使用人</th><th>状态</th><th>今日 IDE</th><th>今日 Hook</th>
          <th>近 ${days} 日 IDE</th><th>近 ${days} 日 Hook</th><th>合计</th><th>最近上报</th>
        </tr></thead><tbody>${users
          .map((row) => {
            const windowIde = Number(row.windowIde) || 0;
            const windowHook = Number(row.windowHook) || 0;
            const status = row.anomaly
              ? `<span class="badge danger" title="${escapeHtml(row.anomalyText || '')}">异常</span>`
              : row.online
                ? '<span class="badge ok">在线</span>'
                : '<span class="muted">—</span>';
            return `<tr>
              <td>${escapeHtml(row.operatorLabel || row.username || '—')}</td>
              <td>${status}${hookVerifyNote(row.hookVerify)}</td>
              ${zeroCell(row.todayIde, row.anomaly === 'ide_missing' || row.anomaly === 'online_silent')}
              ${zeroCell(row.todayHook, row.anomaly === 'hook_missing' || row.anomaly === 'online_silent')}
              ${zeroCell(windowIde, row.anomaly === 'window_silent')}
              ${zeroCell(windowHook, row.anomaly === 'window_silent')}
              <td>${windowIde + windowHook}</td>
              <td>${escapeHtml(row.lastAt ? formatDateTime(row.lastAt) || row.lastAt : '—')}</td>
            </tr>`;
          })
          .join('')}</tbody></table>`
      : '<p class="muted">暂无上报</p>';
  }

  const hosts = Array.isArray(report.hosts) ? report.hosts : [];
  if (els.presenceHostTable) {
    els.presenceHostTable.innerHTML = hosts.length
      ? `<table class="rank-table"><thead><tr>
          <th>主机</th><th>使用人</th><th>状态</th><th>今日 IDE</th><th>今日 Hook</th>
          <th>近 ${days} 日 IDE</th><th>近 ${days} 日 Hook</th><th>最近上报</th>
        </tr></thead><tbody>${hosts
          .map((row) => {
            const status = row.anomaly
              ? `<span class="badge danger" title="${escapeHtml(row.anomalyText || '')}">异常</span>`
              : row.online
                ? '<span class="badge ok">在线</span>'
                : '<span class="muted">—</span>';
            return `<tr>
              <td>${escapeHtml(row.hostname || '—')}</td>
              <td>${escapeHtml(row.operatorLabel || row.username || '—')}</td>
              <td>${status}${hookVerifyNote(row.hookVerify)}</td>
              ${zeroCell(row.todayIde, row.anomaly === 'ide_missing' || row.anomaly === 'online_silent')}
              ${zeroCell(row.todayHook, row.anomaly === 'hook_missing' || row.anomaly === 'online_silent')}
              <td>${Number(row.windowIde) || 0}</td>
              <td>${Number(row.windowHook) || 0}</td>
              <td>${escapeHtml(row.lastAt ? formatDateTime(row.lastAt) || row.lastAt : '—')}</td>
            </tr>`;
          })
          .join('')}</tbody></table>`
      : '<p class="muted">暂无上报</p>';
  }
}

/** 上个周期报表页专用加载。 */
async function loadPreviousCycleReportPage() {
  if (!isAdmin()) return;
  try {
    const report = await api('/api/reports/previous-cycle');
    renderPreviousCycleReport(report);
  } catch (e) {
    if (els.prevCycleReportNote) {
      els.prevCycleReportNote.textContent = `上个周期报表加载失败：${e.message || e}`;
    }
    toast(e.message || String(e));
  }
}

/**
 * @param {any} a
 * @param {any} b
 * @param {(row: any) => string} nameOf
 */
function comparePrevCycleAccounts(a, b, nameOf) {
  const kindRank = { weekly: 0, monthly: 1 };
  const ka = kindRank[a.cycleKind] ?? 9;
  const kb = kindRank[b.cycleKind] ?? 9;
  if (ka !== kb) return ka - kb;
  const ra = planTierRank(a.planName, a.membershipType);
  const rb = planTierRank(b.planName, b.membershipType);
  if (ra !== rb) return ra - rb;
  const la = formatPlanLabel(a.planName || a.membershipType || 'unknown');
  const lb = formatPlanLabel(b.planName || b.membershipType || 'unknown');
  if (la !== lb) return la.localeCompare(lb, 'zh');
  const ta = Number(a.totals?.totalTokens) || 0;
  const tb = Number(b.totals?.totalTokens) || 0;
  if (tb !== ta) return tb - ta;
  return nameOf(a).localeCompare(nameOf(b), 'zh');
}

/** @type {any | null} */
let prevCycleReportCache = null;
/** @type {string | null} 分群下钻：pro / pro_plus / xai / other */
let prevCycleDrillCohort = null;

/**
 * 报表：上个周期 KPI / 分群对比 / 柱图下钻 / 账号表。
 * @param {any} report
 */
function renderPreviousCycleReport(report) {
  if (!report) return;
  prevCycleReportCache = report;
  if (els.prevCycleReportNote) {
    const p = report.preload || {};
    els.prevCycleReportNote.textContent = `${report.note || ''} 缓存 ${p.cached || 0}/${p.total || 0}；缺缓存 ${p.missing || 0}；收尾等待中 ${p.settling || 0}。`;
  }

  const fmtBucket = (b) => {
    const t = b?.totals || {};
    return {
      label: b?.label || '',
      cached: Number(b?.cachedCount) || 0,
      total: Number(b?.accountCount) || 0,
      tokens: Number(t.totalTokens) || 0,
      dollars: Number(t.dollars) || 0,
      billedDollars: Number(t.billedDollars) || 0,
      requests: Number(t.requests) || 0,
    };
  };
  const weekly = fmtBucket(report.weekly);
  const monthly = fmtBucket(report.monthly);
  if (els.prevCycleReportKpis) {
    els.prevCycleReportKpis.innerHTML = `
      <article class="stat"><p class="label">周订 · Tokens</p><p class="value">${escapeHtml(formatTokens(weekly.tokens))}</p><p class="note">${weekly.cached}/${weekly.total} 已缓存 · 价值 ${escapeHtml(money(weekly.dollars))} · 按量 ${escapeHtml(money(weekly.billedDollars))}</p></article>
      <article class="stat"><p class="label">月订 · Tokens</p><p class="value">${escapeHtml(formatTokens(monthly.tokens))}</p><p class="note">${monthly.cached}/${monthly.total} 已缓存 · 价值 ${escapeHtml(money(monthly.dollars))} · 按量 ${escapeHtml(money(monthly.billedDollars))}</p></article>
      <article class="stat"><p class="label">周订请求</p><p class="value">${weekly.requests}</p><p class="note">上一周额度窗合计</p></article>
      <article class="stat"><p class="label">月订请求</p><p class="value">${monthly.requests}</p><p class="note">上一自然月账单窗合计</p></article>
      <article class="stat"><p class="label">预加载进度</p><p class="value">${report.preload?.cached ?? 0}<span class="muted">/${report.preload?.total ?? 0}</span></p><p class="note">缺 ${report.preload?.missing ?? 0} · 等待收尾 ${report.preload?.settling ?? 0}</p></article>
    `;
  }

  renderPrevCycleCohorts(report);
  renderPrevCycleChartsAndTable(report);
}

/**
 * Pro / Pro+ / XAI 分群对比卡；点击下钻过滤明细表。
 * @param {any} report
 */
function renderPrevCycleCohorts(report) {
  if (!els.prevCycleCohorts) return;
  const order = ['pro', 'pro_plus', 'xai', 'other'];
  const cohorts = report.cohorts || {};
  els.prevCycleCohorts.innerHTML = order
    .map((id) => {
      const c = cohorts[id];
      if (!c || !c.accountCount) return '';
      const t = c.totals || {};
      const active = prevCycleDrillCohort === id ? ' active' : '';
      const avg =
        c.avgUsagePercent == null ? '—' : `${Number(c.avgUsagePercent).toFixed(1)}%`;
      return `<button type="button" class="prev-cohort-card${active}" data-cohort="${escapeHtml(id)}">
        <span class="prev-cohort-label">${escapeHtml(c.label || id)}</span>
        <span class="prev-cohort-blurb">${escapeHtml(c.blurb || '')}</span>
        <span class="prev-cohort-metrics">
          <span><b>${c.cachedCount || 0}</b>/${c.accountCount || 0} 已缓存</span>
          <span>Tokens <b>${escapeHtml(formatTokens(t.totalTokens || 0))}</b></span>
          <span>价值 <b>${escapeHtml(money(t.dollars))}</b></span>
          <span>按量 <b>${escapeHtml(money(t.billedDollars))}</b></span>
          <span>均收尾用量 <b>${escapeHtml(avg)}</b></span>
        </span>
      </button>`;
    })
    .filter(Boolean)
    .join('');

  els.prevCycleCohorts.querySelectorAll('[data-cohort]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-cohort');
      prevCycleDrillCohort = prevCycleDrillCohort === id ? null : id;
      if (prevCycleReportCache) {
        renderPrevCycleCohorts(prevCycleReportCache);
        renderPrevCycleChartsAndTable(prevCycleReportCache);
      }
    });
  });
}

/**
 * 柱图 + 明细表（受分群下钻过滤）。
 * @param {any} report
 */
function renderPrevCycleChartsAndTable(report) {
  const nameOf = (a) => (a.displayName || a.email || a.id || '—').trim();
  const detailHref = (a) =>
    a.detailHref || `/detail.html?id=${encodeURIComponent(a.id)}`;
  const inDrill = (a) => !prevCycleDrillCohort || a.cohort === prevCycleDrillCohort;

  if (els.prevCycleDrillFilters) {
    if (prevCycleDrillCohort) {
      const label =
        report.cohorts?.[prevCycleDrillCohort]?.label || prevCycleDrillCohort;
      els.prevCycleDrillFilters.hidden = false;
      els.prevCycleDrillFilters.innerHTML = `
        <span class="badge ok">下钻：${escapeHtml(label)}</span>
        <button type="button" class="btn" id="btnClearPrevDrill">清除筛选</button>`;
      els.prevCycleDrillFilters.querySelector('#btnClearPrevDrill')?.addEventListener('click', () => {
        prevCycleDrillCohort = null;
        if (prevCycleReportCache) renderPreviousCycleReport(prevCycleReportCache);
      });
    } else {
      els.prevCycleDrillFilters.hidden = true;
      els.prevCycleDrillFilters.innerHTML = '';
    }
  }

  const filterBucket = (bucket) => {
    if (!bucket) return bucket;
    if (!prevCycleDrillCohort) return bucket;
    const accounts = (bucket.accounts || []).filter(inDrill);
    return { ...bucket, accounts };
  };

  const tokenRows = (bucket) =>
    (bucket?.accounts || [])
      .filter((a) => a.cached && Number(a.totals?.totalTokens) > 0)
      .slice()
      .sort((a, b) => comparePrevCycleAccounts(a, b, nameOf))
      .map((a) => ({
        label: nameOf(a),
        badge: {
          text: formatPlanLabel(a.planName || a.membershipType || 'unknown'),
          className: planBadgeClass(a.planName || a.membershipType || 'unknown'),
        },
        value: Number(a.totals.totalTokens) || 0,
        href: detailHref(a),
        tip: `${nameOf(a)} · ${formatPlanLabel(a.planName || a.membershipType || '')} · 价值 ${money(a.totals?.dollars)} · 按量 ${money(a.totals?.billedDollars)} · 点击进详情`,
      }));

  renderHorizontalBars(
    els.chartPrevWeeklyTokens,
    tokenRows(filterBucket(report.weekly)),
    '#38d6c7',
    (v) => (v > 0 ? formatTokens(v) : '0'),
  );
  renderHorizontalBars(
    els.chartPrevMonthlyTokens,
    tokenRows(filterBucket(report.monthly)),
    '#7c9cff',
    (v) => (v > 0 ? formatTokens(v) : '0'),
  );

  const modelTotal = (report.teamModels || []).reduce((s, r) => s + (Number(r.tokens) || 0), 0);
  renderHorizontalBars(
    els.chartPrevCycleModels,
    (report.teamModels || []).map((r) => ({
      label: r.model,
      value: Number(r.tokens) || 0,
      tip: `${r.model} · ${formatTokens(r.tokens)} · ${money(r.dollars)}`,
    })),
    '#c38bff',
    (v) =>
      `${formatTokens(v)}${modelTotal ? ` · ${((v / modelTotal) * 100).toFixed(1)}%` : ''}`,
  );

  if (els.prevCycleAccountTable) {
    const statusLabel = (s) =>
      s === 'cached' ? '已缓存' : s === 'settling' ? '收尾中' : s === 'no-window' ? '无周期' : '待预加载';
    const statusClass = (s) =>
      s === 'cached' ? 'ok' : s === 'settling' ? 'muted' : s === 'missing' ? 'warn' : 'muted';
    const kindLabel = (k) => (k === 'weekly' ? '周订' : k === 'monthly' ? '月订' : '—');
    const sorted = (report.accounts || [])
      .filter(inDrill)
      .slice()
      .sort((a, b) => comparePrevCycleAccounts(a, b, nameOf));
    /** @type {string[]} */
    const rowHtml = [];
    let lastGroup = '';
    for (const a of sorted) {
      const planLabel = formatPlanLabel(a.planName || a.membershipType || 'unknown');
      const groupKey = `${a.cycleKind || 'na'}::${planLabel}`;
      if (groupKey !== lastGroup) {
        lastGroup = groupKey;
        const kind = kindLabel(a.cycleKind);
        rowHtml.push(
          `<tr class="prev-plan-group"><td colspan="10">${escapeHtml(kind)} · ${escapeHtml(planLabel)}</td></tr>`,
        );
      }
      const fp = a.finalPercents?.total;
      const href = detailHref(a);
      rowHtml.push(`<tr class="prev-account-row" data-href="${escapeHtml(href)}" tabindex="0" role="link">
          <td><a href="${escapeHtml(href)}">${escapeHtml(nameOf(a))}</a></td>
          <td><span class="badge ${planBadgeClass(a.planName || a.membershipType || '')}">${escapeHtml(planLabel)}</span></td>
          <td>${escapeHtml(kindLabel(a.cycleKind))}</td>
          <td><span class="badge ${statusClass(a.status)}">${escapeHtml(statusLabel(a.status))}</span></td>
          <td class="num">${a.cached ? escapeHtml(formatTokens(a.totals?.totalTokens || 0)) : '—'}</td>
          <td class="num">${a.cached ? a.totals?.requests ?? 0 : '—'}</td>
          <td class="num" title="套餐内估值 + 按量">${a.cached ? escapeHtml(money(a.totals?.dollars)) : '—'}</td>
          <td class="num" title="仅 USAGE_BASED 实付">${a.cached ? escapeHtml(money(a.totals?.billedDollars)) : '—'}</td>
          <td class="num">${fp == null ? '—' : `${Number(fp).toFixed(1)}%`}</td>
          <td class="muted">${a.startIso ? escapeHtml(`${formatDateTime(a.startIso) || ''} → ${formatDateTime(a.endIso) || ''}`) : '—'}</td>
        </tr>`);
    }
    els.prevCycleAccountTable.innerHTML = `
      <table class="data-table rank-table">
        <thead>
          <tr>
            <th>账号</th><th>套餐</th><th>周期类型</th><th>缓存</th>
            <th>Tokens</th><th>请求</th><th>用量价值</th><th>按量花费</th><th>收尾用量%</th><th>窗口</th>
          </tr>
        </thead>
        <tbody>${rowHtml.join('') || '<tr><td colspan="10" class="muted">暂无账号</td></tr>'}</tbody>
      </table>`;

    els.prevCycleAccountTable.querySelectorAll('tr.prev-account-row').forEach((tr) => {
      const go = () => {
        const href = tr.getAttribute('data-href');
        if (href) location.href = href;
      };
      tr.addEventListener('click', (ev) => {
        if (ev.target.closest('a')) return;
        go();
      });
      tr.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          go();
        }
      });
    });
  }
}

/**
 * 用户表插件列：在线=心跳；「上报 xx 前」=完整席位上报（与心跳无关）。
 * @param {string | null | undefined} latestVersion 服务端当前插件版本，未知时不做新旧比较
 */
function pluginCell(plugin, latestVersion) {
  if (!plugin?.version) return '<span class="plugin-none">未安装</span>';
  const at = plugin.reportedAt || plugin.installedAt;
  const when = formatDateTime(at);
  const ago = formatAgo(at);
  const how = plugin.state === 'reported' ? '上报' : '安装';
  // online 按心跳窗口；从未心跳也算离线
  const presence =
    plugin.online === true
      ? '<span class="plugin-presence online" title="近期有心跳（约每 2 分钟），与完整上报不是同一回事">在线</span>'
      : '<span class="plugin-presence offline" title="约 5 分钟无心跳">离线</span>';
  const nums = (v) => String(v).split('.').map((n) => Number.parseInt(n, 10) || 0);
  const [a, b] = [nums(plugin.version), nums(latestVersion || '')];
  const outdated =
    Boolean(latestVersion) &&
    (() => {
      for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) < (b[i] || 0);
      }
      return false;
    })();
  const ver = outdated
    ? `<span class="plugin-ver outdated" title="最新 ${escapeHtml(latestVersion)}">v${escapeHtml(plugin.version)} · 待升级</span>`
    : `<span class="plugin-ver${latestVersion ? ' latest' : ''}">v${escapeHtml(plugin.version)}</span>`;
  const ageSec = at ? (Date.now() - new Date(at).getTime()) / 1000 : Infinity;
  // 新鲜度分档：10 分钟内 / 1 小时内 / 1 天内 / 更久
  const fresh = ageSec < 600 ? 'fresh' : ageSec < 3600 ? 'recent' : ageSec < 86400 ? 'stale' : 'dead';
  const timeTip =
    how === '上报'
      ? `完整席位上报于 ${when}（Hook 打开触发 / IDE 备份）`
      : `安装于 ${when}`;
  const time = ago
    ? `<span class="plugin-age ${fresh}" title="${escapeHtml(timeTip)}">${escapeHtml(`${how} ${ago}`)}</span>`
    : '';
  return `<div class="plugin-cell"><div class="plugin-line">${presence}${ver}</div>${time}</div>`;
}

async function loadUsers() {
  if (!els.userTableBody || !isAdmin()) return;
  try {
    const data = await api('/api/users');
    usersCache = data.users || [];
    if (els.userCount) els.userCount.textContent = String(usersCache.length);
    // 用户表可能先于安装状态检查渲染，这里单独取一次最新版本号
    const latestVersion =
      extensionMeta?.version || (await api('/api/extension/meta').catch(() => null))?.version || null;
    els.userTableBody.innerHTML = usersCache
      .map((u) => {
        const created = formatDateTime(u.createdAt) || u.createdAt || '—';
        const roleLabel = u.role === 'admin' ? '管理员' : '普通用户';
        const status = u.pending
          ? '待审批'
          : u.disabled
            ? '已禁用'
            : u.mustChangePassword
              ? '须改密'
              : '正常';
        const canDelete = u.username !== 'admin';
        const activeAccounts = (u.activeAccounts || [])
          .map((row) => {
            const idn = accountIdentity(
              { displayName: row.memberDisplayName, email: row.memberEmail, id: row.memberId },
              settings.privacyMode,
            );
            return [idn.title, idn.subtitle].filter(Boolean).join(' · ') || '未知账号';
          })
          .join('；');
        const actions = u.pending
          ? `<button type="button" class="btn sm primary" data-user-action="approve">同意</button>
              <button type="button" class="btn sm danger" data-user-action="reject">拒绝</button>`
          : `<button type="button" class="btn sm" data-user-action="alias">别名</button>
              <button type="button" class="btn sm" data-user-action="reset">重置密码</button>
              ${
                canDelete
                  ? `<button type="button" class="btn sm" data-user-action="toggle">${
                      u.disabled ? '启用' : '禁用'
                    }</button>
              <button type="button" class="btn sm danger" data-user-action="delete">删除</button>`
                  : ''
              }`;
        const userHref = personDetailHref(u.username);
        return `
          <tr data-username="${escapeHtml(u.username)}" class="${u.pending ? 'user-row-pending' : ''}">
            <td><a class="person-link" href="${userHref}">${escapeHtml(u.username)}</a></td>
            <td>${
              u.alias
                ? `<a class="person-link" href="${userHref}">${escapeHtml(u.alias)}</a>`
                : '—'
            }</td>
            <td>${escapeHtml(roleLabel)}</td>
            <td><span class="badge ${
              u.disabled ? 'danger' : u.pending || u.mustChangePassword ? 'warn' : 'ok'
            }">${escapeHtml(status)}</span></td>
            <td>${escapeHtml(activeAccounts || '—')}</td>
            <td>${pluginCell(u.plugin, latestVersion)}</td>
            <td>${escapeHtml(u.plugin?.grokVersion || '—')}</td>
            <td class="cell-time">${escapeHtml(created)}</td>
            <td class="user-actions">${actions}</td>
          </tr>
        `;
      })
      .join('');
  } catch (e) {
    toast(e.message || String(e));
  }
}

function openUserDialog() {
  if (!els.userDialog) return;
  if (els.fieldUsername) els.fieldUsername.value = '';
  if (els.fieldUserPassword) els.fieldUserPassword.value = '';
  if (els.fieldUserRole) els.fieldUserRole.value = 'user';
  els.userDialog.showModal();
  els.fieldUsername?.focus();
}

function closeUserDialog() {
  if (els.userDialog?.open) els.userDialog.close();
}

/**
 * 展示备用安装命令，并让用户在明确的点击动作中复制，规避异步请求后浏览器丢失剪贴板授权。
 * @param {string} command
 * @param {boolean} isMac
 * @param {string} action
 * @param {string} [hint]
 */
function openInstallCommandDialog(command, isMac, action, hint) {
  const terminal = isMac ? '终端' : 'PowerShell';
  if (!els.installCommandDialog || !els.installCommandText) {
    window.prompt(`在本机${terminal}执行${action}命令：`, command);
    return;
  }
  els.installCommandTitle.textContent = `${action} Reporter 插件`;
  els.installCommandHint.textContent =
    hint || `未能直接连接已打开的 Grok Build。请点击“复制命令”，再在本机${terminal}粘贴执行。`;
  els.installCommandText.value = command;
  if (!els.installCommandDialog.open) els.installCommandDialog.showModal();
  els.installCommandText.focus();
  els.installCommandText.select();
}

/**
 * 在用户点击时复制备用命令；剪贴板 API 不可用时退回选中文本的传统复制。
 */
async function copyInstallCommand() {
  const input = els.installCommandText;
  const command = input?.value || '';
  if (!command) return;
  try {
    await navigator.clipboard.writeText(command);
    toast('安装命令已复制');
  } catch {
    input.focus();
    input.select();
    const copied = document.execCommand('copy');
    toast(copied ? '安装命令已复制' : '命令已选中，请按 Ctrl/Cmd+C 复制');
  }
}

/**
 * 关闭备用安装命令窗口，避免命令内容在后续安装中残留。
 */
function closeInstallCommandDialog() {
  if (els.installCommandDialog?.open) els.installCommandDialog.close();
}

/** 本机扩展桥默认端口；与扩展设置 cursorTeamUsage.localBridgePort 一致。 */
const LOCAL_BRIDGE_PORTS = [3781];

/**
 * 探测本机扩展桥是否可用。
 * @returns {Promise<number | null>}
 */
async function findLocalBridgePort() {
  for (const port of LOCAL_BRIDGE_PORTS) {
    try {
      const health = await fetch(`http://127.0.0.1:${port}/health`, {
        method: 'GET',
        signal: AbortSignal.timeout(800),
      });
      if (health.ok) return port;
    } catch {
      /* 试下一个 */
    }
  }
  return null;
}

/** 登录看板后从本机扩展读取当前 Grok Build 账号，并匹配名册人员。 */
async function detectCurrentCursorAccount() {
  const port = await findLocalBridgePort();
  if (port == null) {
    currentCursorChecked = true;
    if (pluginGateRequired) openForcePluginGateDialog();
    return;
  }
  try {
    const res = await fetch(`http://127.0.0.1:${port}/current-account`, {
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return;
    const info = await res.json();
    currentCursorChecked = true;
    currentCursorBridgeInfo = info;
    const email = String(info.email || '').toLowerCase();
    const userId = String(info.userId || '');
    const member = membersCache.find(
      (m) =>
        (userId && String(m.userId || '') === userId) ||
        (email && String(m.email || '').toLowerCase() === email),
    );
    currentCursorMemberId = member?.id || null;
    recommendedSwitchId = recommendedMemberFromList()?.id || null;
    renderList();

    if (pluginGateRequired) {
      openForcePluginGateDialog();
      return;
    }

    // 管理员或已过门禁：仍提示一次当前账号（每会话一次）
    const shownKey = `ctu_current_cursor_shown_${currentUser?.username || 'user'}`;
    if (sessionStorage.getItem(shownKey) !== '1') {
      sessionStorage.setItem(shownKey, '1');
      if (info.available === false) {
        alert(
          '未能识别当前 Grok Build 账号。\n请确认已登录 Grok Build，并更新到最新插件（看板可点「更新插件」）。',
        );
        return;
      }
      const account = info.email || info.userId || '未识别';
      const person = member?.displayName || '名册中未匹配到人员';
      alert(`当前 Grok Build 账号：${account}\n对应人员：${person}`);
    }
  } catch {
    /* 旧版扩展尚无 current-account 接口，不阻塞看板 */
  }
}

/** 进入页面时只检查一次：未安装 / 可更新 / 已是最新版。 */
async function loadExtensionInstallState() {
  if (extensionMeta) return;
  try {
    extensionMeta = await api('/api/extension/meta');
    const port = await findLocalBridgePort();
    if (port != null) {
      const res = await fetch(`http://127.0.0.1:${port}/extension-info`, {
        signal: AbortSignal.timeout(2000),
      });
      if (res.ok) localExtensionInfo = await res.json();
      else localExtensionInfo = { version: '已安装版本', build: '' };
    }
    if (!localExtensionInfo?.version) {
      extensionInstallMode = 'install';
    } else if (
      localExtensionInfo.version !== extensionMeta.version ||
      localExtensionInfo.operatorUsername !== currentUser?.username
    ) {
      extensionInstallMode = 'update';
    } else {
      extensionInstallMode = 'reinstall';
    }
    if (els.btnInstallExtension) {
      els.btnInstallExtension.textContent =
        extensionInstallMode === 'install'
          ? '安装插件'
          : extensionInstallMode === 'update'
            ? '更新插件'
            : '重新安装插件';
    }
  } catch {
    extensionInstallMode = 'install';
  }
}

/** 个性化安装：VSIX 写入当前看板用户名，优先走本机桥。 */
async function oneClickInstallExtension() {
  const btn = els.btnInstallExtension;
  setBusy(btn, true, '准备中…');
  try {
    await loadExtensionInstallState();
    const username = currentUser?.username || '当前用户';
    const action =
      extensionInstallMode === 'install'
        ? '安装'
        : extensionInstallMode === 'update'
          ? '更新'
          : '重新安装';
    const prompt =
      extensionInstallMode === 'update'
        ? `将 Reporter 从 ${localExtensionInfo?.version || '旧版本'} 更新到 ${
            extensionMeta?.version || '最新版'
          }，并绑定看板用户「${username}」。继续？`
        : `${action} Reporter，并绑定看板用户「${username}」。继续？`;
    if (!confirm(prompt)) return;

    let link = await api('/api/extension/install-link', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    const isMac = /Macintosh|Mac OS X/i.test(navigator.userAgent);
    const port = await findLocalBridgePort();
    if (port != null && link.vsixUrl) {
      try {
        if (await installVsixViaLocalBridge(port, link.vsixUrl)) {
          toast(`已为「${username}」${action}插件，Grok Build 正在自动重载`);
          return;
        }
      } catch {
        /* 旧插件装不上时改用会替换本地包的命令 */
      }
      toast(`${action}失败，请使用备用命令`);
      link = await api('/api/extension/install-link', {
        method: 'POST',
        body: JSON.stringify({}),
      });
    }
    const command = isMac ? link.macOneLiner : link.windowsOneLiner;
    openInstallCommandDialog(
      command,
      isMac,
      action,
      '请点击“复制命令”，在本机终端执行。命令会先卸掉本地旧插件再安装，完成后重载 Grok Build 窗口。',
    );
  } catch (e) {
    toast(e.message || String(e));
  } finally {
    setBusy(btn, false);
  }
}

/**
 * 探测并通知本机扩展桥（Agent 模式不走 cursor://）。
 * @param {string} ticketId
 */
async function notifyLocalBridge(ticketId) {
  const port = await findLocalBridgePort();
  if (port == null) return { ok: false, port: null };
  try {
    const res = await fetch(`http://127.0.0.1:${port}/switch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticketId }),
      signal: AbortSignal.timeout(3000),
    });
    if (res.ok || res.status === 202) return { ok: true, port };
  } catch {
    /* 桥在但切换失败 */
  }
  return { ok: false, port: null };
}

/**
 * 用用户点击打开 cursor://。页面不能直接起进程，交给系统协议才能拉起 IDE。
 * @param {string} uri
 */
function openCursorProtocol(uri) {
  const a = document.createElement('a');
  a.href = uri;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/**
 * 恢复本机账号：始终走 cursor:// 拉起/聚焦 IDE 再确认。
 * 多窗口时 :3781 常被 Agent 占用，看板打桥会把确认框弹到看不见的窗口；与切换不同，恢复必须进 IDE。
 */
async function restoreLastLocalAccount() {
  let label = '本机账号';
  let detail = '将按本机备份或号池主机名找回';
  const port = await findLocalBridgePort();
  if (port != null) {
    try {
      const infoRes = await fetch(`http://127.0.0.1:${port}/backup`, {
        method: 'GET',
        signal: AbortSignal.timeout(2000),
      });
      const info = await infoRes.json().catch(() => ({}));
      label = info.email || info.userId || label;
      detail = info.exists
        ? `备份于 ${info.savedAt ? formatDateTime(info.savedAt) : '未知时间'}`
        : '本机尚无备份，将按主机名从号池找回首次上报账号';
    } catch {
      /* 摘要失败仍可拉起 IDE 恢复 */
    }
  }
  if (
    !confirm(
      `将拉起 Grok Build IDE 并恢复本机账号「${label}」（${detail}）。\n请在 Grok Build 弹窗中确认。继续？`,
    )
  ) {
    return;
  }
  // 与切换回退同形：带 action=restore，避免部分环境下无 query 的 /restore 路径丢失
  openCursorProtocol(
    'cursor://poiig.cursor-team-usage-reporter/switch?action=restore',
  );
  toast('已拉起 Grok Build IDE，请在弹窗中确认恢复。若无反应，请把 Reporter 更新到 0.2.26+', 8000);
}

/**
 * 发起一键切换：优先本机 HTTP 桥（Agent 可用），再试 cursor://（IDE 模式）。
 * @param {string} id
 * @param {HTMLButtonElement} btn
 */
async function switchMember(id, btn) {
  const member = membersCache.find((m) => m.id === id);
  const label = member?.displayName || member?.email || id;
  const idleBlocked = idleTicketBlockReason(member);
  const blocked = switchBlockReasonForMe(member);
  // 管理员不受名单限制，但仍要有空闲票据
  if (isAdmin() && idleBlocked) {
    toast(`${accountToastTitle(member, settings.privacyMode)}：${idleBlocked}`);
    return;
  }
  if (blocked) {
    const prefix = idleBlocked ? accountToastTitle(member, settings.privacyMode) : label;
    toast(`${prefix}：${blocked}`, idleBlocked && assigneeBlockReason(member) ? 7000 : 3600);
    return;
  }
  const approval = approvalStateFor(member);
  if (approval === 'pending') {
    toast(`${label}：已发起申请，等待 ${member.addedByLabel || '管理员'} 审批`);
    return;
  }
  if (approval === 'request') {
    await requestApproval(member, label, btn);
    return;
  }
  const policyBlocked = switchBlockReason(member);
  if (
    !confirm(
      `使用「${label}」？\n剩余额度：${
        remainingPercent(member)?.toFixed(1) ?? '未知'
      }% · 使用人：${Number(member?.activeUserCount || 0)}/${
        member?.maxUsers ?? '不限'
      } · 可使用票据：${Number(member?.switchableIdle || 0)}/${
        member?.switchableTotal ?? '—'
      }${policyBlocked ? `\n注意：${policyBlocked}（管理员不受限，仍可使用）` : ''}`,
    )
  ) {
    return;
  }
  setBusy(btn, true, '切换中…');
  try {
    const data = await api(`/api/members/${id}/switch`, { method: 'POST', body: '{}' });
    if (!data?.ticketId) throw new Error('服务端未返回切换票据');
    const ticketId = String(data.ticketId);

    const bridge = await notifyLocalBridge(ticketId);
    if (bridge.ok) {
      toast(`已通知本机 Grok Build（桥 :${bridge.port}）切换到「${label}」，请在弹窗中确认`);
      void loadLogs();
      // 切换回报落盘后刷新席位；间隔覆盖确认+重启前的窗口
      for (const ms of [2500, 6000, 12000]) {
        setTimeout(() => void load(), ms);
      }
      return;
    }

    // 回退：cursor:// UriHandler（经典 IDE 窗口通常可用；Agent/Glass 往往无效）
    if (data.uri) openCursorProtocol(data.uri);
    toast(
      `未连上本机桥 :3781。已尝试 cursor://。可在 Grok Build 命令面板执行「粘贴切换票据」并粘贴：${ticketId}`,
      8000,
    );
    try {
      await navigator.clipboard.writeText(ticketId);
    } catch {
      /* 无剪贴板权限时忽略 */
    }
    void loadLogs();
    for (const ms of [2500, 6000, 12000]) {
      setTimeout(() => void load(), ms);
    }
  } catch (e) {
    toast(e.message || String(e));
    // 批准可能刚被用掉或过期，刷新后按钮回到「申请使用」
    void reloadApprovals();
  } finally {
    setBusy(btn, false);
  }
}

/**
 * 别人录入的账号先向录入人申请；没有空闲票据等本身就会失败的情况服务端直接报错，不会发起。
 * @param {any} member
 * @param {string} label
 * @param {HTMLButtonElement} btn
 */
async function requestApproval(member, label, btn) {
  const approver = member.addedByLabel || '管理员';
  if (!confirm(`使用「${label}」需要 ${approver} 审批，批准后 24 小时内可使用一次。\n是否发起申请？`)) return;
  setBusy(btn, true, '申请中…');
  try {
    await api(`/api/members/${encodeURIComponent(member.id)}/approval`, { method: 'POST', body: '{}' });
    toast(`已向 ${approver} 发起申请，批准后即可使用`);
  } catch (e) {
    toast(e.message || String(e));
  } finally {
    setBusy(btn, false);
  }
  await reloadApprovals();
}

async function fetchApprovals() {
  approvalsCache = await api('/api/switch-approvals').catch(() => approvalsCache);
}

/** 审批进度变了才重绘列表，避免轮询时整页闪动。 */
async function reloadApprovals() {
  const before = JSON.stringify(approvalsCache);
  await fetchApprovals();
  if (JSON.stringify(approvalsCache) === before) return;
  renderApprovalPanel();
  renderList();
}

function renderApprovalPanel() {
  if (!els.approvalPanel) return;
  const rows = approvalsCache.toReview || [];
  els.approvalPanel.classList.toggle('hidden', !rows.length);
  els.approvalPanel.innerHTML = rows
    .map((r) => {
      const member = membersCache.find((m) => m.id === r.memberId);
      const name = member ? accountIdentity(member, settings.privacyMode).title : r.memberLabel;
      const count = Number(member?.computers24h || 0);
      const warn =
        maxComputers24h && count >= maxComputers24h
          ? `<span class="chip warn" title="Cursor 对同一账号 24 小时内设备数有限制，超限会拒绝新设备登录">24h设备 ${count}/${maxComputers24h}，新电脑可能登录失败</span>`
          : '';
      return `<div class="approval-row" data-approval-id="${escapeHtml(r.id)}">
        <span class="approval-text"><strong>${escapeHtml(r.requesterLabel)}</strong> 申请使用 <strong>${escapeHtml(
          name,
        )}</strong> · ${escapeHtml(formatDateTime(r.createdAt))}</span>
        ${warn}
        <button type="button" class="btn sm primary" data-decision="approve">批准</button>
        <button type="button" class="btn sm" data-decision="reject">拒绝</button>
      </div>`;
    })
    .join('');
}

/** @type {string | null} */
let assigneeMemberId = null;

/** @param {any} member */
async function openAssigneeDialog(member) {
  if (!els.assigneeDialog || !els.assigneeDialogBody) return;
  assigneeMemberId = member.id;
  if (els.assigneeDialogTitle) {
    els.assigneeDialogTitle.textContent = `${accountIdentity(member, settings.privacyMode).title} · 设置使用人`;
  }
  els.assigneeDialogBody.textContent = '正在加载…';
  els.assigneeDialog.showModal();
  try {
    const data = await api(`/api/members/${encodeURIComponent(member.id)}/assigned-users`);
    const picked = new Set((data.assignedUsers || []).map((u) => String(u).toLowerCase()));
    els.assigneeDialogBody.innerHTML = (data.options || [])
      .map(
        (u) => `<label><input type="checkbox" value="${escapeHtml(u.username)}" ${
          picked.has(u.username.toLowerCase()) ? 'checked' : ''
        } />${escapeHtml(u.label)}${
          u.label !== u.username ? ` <span class="muted">${escapeHtml(u.username)}</span>` : ''
        }</label>`,
      )
      .join('');
  } catch (e) {
    els.assigneeDialogBody.textContent = e.message || String(e);
  }
}

async function saveAssignees() {
  if (!assigneeMemberId || !els.assigneeDialogBody) return;
  const usernames = [...els.assigneeDialogBody.querySelectorAll('input:checked')].map((i) => i.value);
  setBusy(els.btnAssigneeDialogSave, true, '保存中…');
  try {
    await api(`/api/members/${encodeURIComponent(assigneeMemberId)}/assigned-users`, {
      method: 'PUT',
      body: JSON.stringify({ usernames }),
    });
    toast(usernames.length ? '已设置使用人' : '已取消指定使用人');
    els.assigneeDialog?.close();
    await load();
  } catch (e) {
    toast(e.message || String(e));
  } finally {
    setBusy(els.btnAssigneeDialogSave, false);
  }
}

async function switchRecommendedMember() {
  const member = membersCache.find((m) => m.id === recommendedSwitchId);
  if (!member) {
    toast('没有可使用的账号（需同步正常、仍有额度且有空闲票据）');
    return;
  }
  await switchMember(member.id, els.btnSwitchRecommended);
}

/** @type {ReturnType<typeof setInterval> | null} */
let oauthPollTimer = null;
/** 避免重复点「打开浏览器登录」叠多轮轮询。 */
let oauthBusy = false;
/** @type {Record<string, { normal?: number, expiring?: number }> | null} */
let seatLimitsCache = null;

function addAccountOauthHint() {
  const catalog = formatSeatTicketCatalog(seatLimitsCache);
  return catalog
    ? `将打开一路 Grok Build 登录页，先录入控制台票据。${catalog}`
    : '将打开一路 Grok Build 登录页，先录入控制台票据。入池后按套餐人数上限逐路添加可使用票据。';
}

function memberSeatAdviceText(member) {
  return formatMemberSeatAdvice(member) || formatSeatTicketCatalog(seatLimitsCache);
}

function stopOauthPoll() {
  if (oauthPollTimer) {
    clearInterval(oauthPollTimer);
    oauthPollTimer = null;
  }
  oauthBusy = false;
}

function closeMemberDialog() {
  stopOauthPoll();
  if (els.dialog.open) els.dialog.close();
  if (els.oauthLoginHint) {
    els.oauthLoginHint.textContent = addAccountOauthHint();
  }
}

function openMemberDialog(member = null) {
  editing = member;
  stopOauthPoll();
  els.dialogTitle.textContent = member ? '更新账号' : '添加账号';
  els.displayName.value = member?.displayName || '';
  if (els.skipExpiring) els.skipExpiring.checked = Boolean(member?.skipExpiring);
  if (els.oauthLoginHint) {
    els.oauthLoginHint.textContent = member
      ? '将打开 Grok Build 登录页，更新控制台这一路票据；会校验有效期。'
      : addAccountOauthHint();
  }
  els.btnSaveDisplayNameOnly?.classList.toggle('hidden', !member?.id);
  els.skipExpiringRow?.classList.toggle('hidden', !member?.id);
  if (els.btnSaveMember) els.btnSaveMember.textContent = member?.id ? '打开浏览器更新' : '打开浏览器登录';
  els.dialog.showModal();
  els.displayName.focus();
}

/** @type {string | null} */
let oauthResultMemberId = null;

function closeOauthResultDialog() {
  oauthResultMemberId = null;
  if (els.oauthResultDialog?.open) els.oauthResultDialog.close();
}

/**
 * OAuth 成功后的结果弹窗（新建 / 更新一目了然）。
 * @param {{
 *   created?: boolean,
 *   email?: string | null,
 *   member?: {
 *     id?: string,
 *     displayName?: string,
 *     email?: string,
 *     lastSnapshot?: { email?: string, plan?: { planName?: string, membershipType?: string } },
 *   } | null,
 * }} polled
 */
function showOauthResultDialog(polled) {
  const member = polled?.member || {};
  const created = polled?.created !== false && !editing?.id;
  const email =
    polled?.email || member.email || member.lastSnapshot?.email || '';
  const name = member.displayName || email || member.id || '—';
  const planRaw =
    member.lastSnapshot?.plan?.planName ||
    member.lastSnapshot?.plan?.membershipType ||
    '';
  const plan = planRaw ? formatPlanLabel(planRaw) : '';
  oauthResultMemberId = member.id || null;
  if (els.oauthResultTitle) {
    els.oauthResultTitle.textContent = created ? '已加入名册' : '已更新名册账号';
  }
  if (els.oauthResultBody) {
    els.oauthResultBody.innerHTML = `
      <ul class="oauth-result-facts">
        <li><span class="k">结果</span><strong>${created ? '新建账号' : '更新已有账号 Token'}</strong></li>
        <li><span class="k">显示名</span><strong>${escapeHtml(name)}</strong></li>
        <li><span class="k">邮箱</span><strong>${escapeHtml(email || '—')}</strong></li>
        ${plan ? `<li><span class="k">套餐</span><strong>${escapeHtml(plan)}</strong></li>` : ''}
      </ul>
      <p class="hint" id="oauthResultAdvice">${escapeHtml(memberSeatAdviceText(member) || '用量已开始同步；可在列表刷新或打开详情查看。')}</p>
      <p class="hint">用量已开始同步；可在列表刷新或打开详情查看。</p>
    `;
  }
  if (els.btnOauthResultDetail) {
    els.btnOauthResultDetail.classList.toggle('hidden', !oauthResultMemberId);
  }
  els.oauthResultDialog?.showModal();
}

/**
 * 发起 OAuth：打开浏览器并轮询，成功后入池/更新。
 * 卡片上的「更新票据」不经过弹窗，直接传 memberId 与按钮，且不改显示名。
 * @param {{ memberId?: string, btn?: HTMLElement | null, purpose?: string }} [quick]
 */
async function startOauthMemberLogin(quick = {}) {
  if (oauthBusy) return;
  oauthBusy = true;
  const btn = quick.btn || els.btnSaveMember;
  const memberId = quick.memberId || editing?.id;
  const displayName = quick.memberId ? '' : els.displayName.value.trim();
  const purpose = quick.purpose || 'console';
  setBusy(btn, true, '等待登录…');
  if (els.oauthLoginHint) {
    els.oauthLoginHint.textContent = '正在打开浏览器，请在 Grok Build 登录页完成登录…';
  }
  try {
    const body = { purpose };
    if (displayName) body.displayName = displayName;
    if (memberId) body.memberId = memberId;
    const started = await api('/api/members/oauth/start', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    const logins = Array.isArray(started?.logins) && started.logins.length
      ? started.logins
      : started?.loginId
        ? [{ loginId: started.loginId, authorizeUrl: started.authorizeUrl }]
        : [];
    if (!logins.length) throw new Error('未能创建 OAuth 登录会话');
    for (const login of logins) {
      if (login.authorizeUrl) window.open(login.authorizeUrl, '_blank', 'noopener,noreferrer');
    }
    const deadline = started.expiresAt ? Date.parse(started.expiresAt) : Date.now() + 5 * 60 * 1000;
    const doneIds = new Set();
    let lastDone = null;

    const polled = await new Promise((resolve, reject) => {
      let settled = false;
      let inFlight = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        stopOauthPoll();
        fn(value);
      };
      const tick = async () => {
        if (settled || inFlight) return;
        if (Date.now() > deadline) {
          finish(reject, new Error('登录超时，请重试'));
          return;
        }
        inFlight = true;
        try {
          for (const login of logins) {
            if (doneIds.has(login.loginId)) continue;
            const row = await api(
              `/api/members/oauth/poll?loginId=${encodeURIComponent(login.loginId)}`,
            );
            if (settled) return;
            if (row?.status === 'expired' || row?.status === 'error') {
              finish(reject, new Error(row.error || '登录失败'));
              return;
            }
            if (row?.status === 'done') {
              doneIds.add(login.loginId);
              lastDone = row;
            }
          }
          if (els.oauthLoginHint) {
            els.oauthLoginHint.textContent =
              logins.length > 1
                ? `等待浏览器完成登录… ${doneIds.size}/${logins.length}`
                : '等待浏览器完成登录…';
          }
          if (doneIds.size >= logins.length) finish(resolve, lastDone);
        } catch (e) {
          finish(reject, e);
        } finally {
          inFlight = false;
        }
      };
      oauthPollTimer = setInterval(() => void tick(), 2000);
      void tick();
    });
    closeMemberDialog();
    if (purpose === 'seat' && memberId) {
      els.slotDialog?.close();
      toast('已添加可使用票据');
      await load();
      const added = membersCache.find((m) => m.id === memberId);
      if (added) openSlotDialog(added);
    } else {
      showOauthResultDialog(polled);
      // 用量在服务端后台刷新；稍后多刷几次列表，并补上套餐票据建议
      const refreshAdvice = async () => {
        await load();
        const latest = membersCache.find((m) => m.id === oauthResultMemberId);
        const hint = document.getElementById('oauthResultAdvice');
        if (latest && hint && els.oauthResultDialog?.open) {
          hint.textContent = memberSeatAdviceText(latest) || hint.textContent;
        }
      };
      void refreshAdvice();
      for (const ms of [3000, 8000, 20000]) {
        setTimeout(() => void refreshAdvice(), ms);
      }
    }
  } catch (e) {
    stopOauthPoll();
    if (els.oauthLoginHint) {
      els.oauthLoginHint.textContent = e?.message || String(e);
    }
    throw e;
  } finally {
    setBusy(btn, false);
    oauthBusy = false;
  }
}

document.querySelectorAll('.nav-item').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.tab;
    if (!tab) return;
    const sub =
      tab === 'logs'
        ? activeLogKind
        : tab === 'reports'
          ? activeReportKind === 'overview'
            ? ''
            : activeReportKind
          : '';
    navigate(tab, sub);
  });
});

els.statusFilter?.addEventListener('click', (event) => {
  const btn = event.target.closest('.filter-tab');
  if (!btn?.dataset.status) return;
  setAccountStatusFilter(
    /** @type {'all' | 'ok' | 'speeding' | 'expiring' | 'error'} */ (btn.dataset.status),
  );
});

els.btnHelp.addEventListener('click', () => navigate('help'));
els.btnCalPrev?.addEventListener('click', () => shiftCalendarMonth(-1));
els.btnCalNext?.addEventListener('click', () => shiftCalendarMonth(1));
els.btnCalToday?.addEventListener('click', () => shiftCalendarMonth(0));
els.calShowStart?.addEventListener('change', renderCalendar);
els.calShowEnd?.addEventListener('change', renderCalendar);
els.btnRestartGuide?.addEventListener('click', async () => {
  try {
    await resetFeatureTours();
    if (currentUser) currentUser.guideSeen = [];
  } catch (e) {
    toast(e.message || String(e));
  }
  openOnboarding();
});
els.btnAdd?.addEventListener('click', () => openMemberDialog());
els.btnEmptyAdd?.addEventListener('click', () => openMemberDialog());
els.btnRefreshLogs?.addEventListener('click', () => loadLogs());
els.btnRefreshReports?.addEventListener('click', () => loadActiveReport());
els.btnPreloadPrevCycle?.addEventListener('click', async () => {
  if (!isAdmin()) return;
  setBusy(els.btnPreloadPrevCycle, true);
  try {
    const data = await api('/api/reports/previous-cycle/preload', { method: 'POST', body: '{}' });
    const done = data?.preload?.done ?? 0;
    const ok = (data?.preload?.results || []).filter((r) => r.ok).length;
    toast(done ? `已预加载 ${ok}/${done} 个账号` : '当前没有需要预加载的账号');
    if (data?.report) renderPreviousCycleReport(data.report);
    else await loadPreviousCycleReportPage();
  } catch (e) {
    toast(e.message || String(e));
  } finally {
    setBusy(els.btnPreloadPrevCycle, false);
  }
});
document.querySelector('.reports-nav')?.addEventListener('click', (event) => {
  const btn = event.target.closest('button[data-report]');
  if (!btn) return;
  setReportKind(/** @type {'overview' | 'users' | 'presence' | 'prev'} */ (btn.dataset.report || 'overview'));
});
document.querySelector('.logs-nav')?.addEventListener('click', (event) => {
  const btn = event.target.closest('button[data-log]');
  if (!btn) return;
  navigate('logs', btn.dataset.log || 'switches');
});
els.hookCheckFilter?.addEventListener('click', (event) => {
  const btn = event.target.closest('button[data-result]');
  if (!btn) return;
  const next = btn.dataset.result;
  hookCheckResultFilter = next === 'ok' || next === 'fail' ? next : 'all';
  logsPage = 1;
  void loadLogs();
});
els.hookFireFilter?.addEventListener('click', (event) => {
  const btn = event.target.closest('button[data-event]');
  if (!btn) return;
  const next = btn.dataset.event;
  hookFireEventFilter = HOOK_FIRE_FILTERS.has(next) ? next : 'all';
  logsPage = 1;
  void loadLogs();
});
els.logsSearch?.addEventListener('input', () => {
  window.clearTimeout(logsSearchTimer);
  logsSearchTimer = window.setTimeout(() => {
    logsPage = 1;
    void loadLogs();
  }, 250);
});
els.btnAddUser?.addEventListener('click', () => openUserDialog());
els.btnInstallExtension?.addEventListener('click', () => oneClickInstallExtension());
els.btnCopyInstallCommand?.addEventListener('click', () => void copyInstallCommand());
els.btnInstallCommandClose?.addEventListener('click', closeInstallCommandDialog);
els.btnInstallCommandCloseBottom?.addEventListener('click', closeInstallCommandDialog);
els.btnGuidePrev?.addEventListener('click', () => {
  onboardingStep -= 1;
  renderOnboarding();
});
els.btnGuideNext?.addEventListener('click', async () => {
  if (onboardingStep >= onboardingSteps().length - 1) {
    await finishOnboarding();
    return;
  }
  onboardingStep += 1;
  renderOnboarding();
});
els.btnSkipGuide?.addEventListener('click', () => void finishOnboarding());
els.onboardingContent?.addEventListener('click', (event) => {
  const action = event.target.closest('[data-guide-action]')?.dataset.guideAction;
  if (action === 'install') void oneClickInstallExtension();
});
els.btnUserDialogClose?.addEventListener('click', closeUserDialog);
els.btnUserDialogCancel?.addEventListener('click', closeUserDialog);
els.btnSaveUser?.addEventListener('click', async () => {
  const username = els.fieldUsername?.value.trim() || '';
  const password = els.fieldUserPassword?.value || '';
  const role = els.fieldUserRole?.value || 'user';
  if (!username) return toast('请填写用户名');
  if (password.length < 8) return toast('密码至少 8 位');
  setBusy(els.btnSaveUser, true, '创建中…');
  try {
    await api('/api/users', {
      method: 'POST',
      body: JSON.stringify({ username, password, role }),
    });
    toast(`已创建用户 ${username}`);
    closeUserDialog();
    await loadUsers();
  } catch (e) {
    toast(e.message || String(e));
  } finally {
    setBusy(els.btnSaveUser, false);
  }
});

els.userTableBody?.addEventListener('click', async (event) => {
  const btn = event.target.closest('button[data-user-action]');
  const row = event.target.closest('tr[data-username]');
  if (!btn || !row) return;
  const username = row.dataset.username;
  const action = btn.dataset.userAction;
  const user = usersCache.find((u) => u.username === username);
  if (!username || !user) return;

  if (action === 'approve') {
    setBusy(btn, true, '…');
    try {
      await api(`/api/users/${encodeURIComponent(username)}/approve`, {
        method: 'POST',
        body: '{}',
      });
      toast(`已同意 ${username} 的注册申请`);
      await loadUsers();
    } catch (e) {
      toast(e.message || String(e));
      setBusy(btn, false);
    }
    return;
  }

  if (action === 'reject') {
    if (!confirm(`确定拒绝「${username}」的注册申请？将删除该申请账号。`)) return;
    setBusy(btn, true, '…');
    try {
      await api(`/api/users/${encodeURIComponent(username)}/reject`, {
        method: 'POST',
        body: '{}',
      });
      toast(`已拒绝 ${username}`);
      await loadUsers();
    } catch (e) {
      toast(e.message || String(e));
      setBusy(btn, false);
    }
    return;
  }

  if (action === 'alias') {
    const next = prompt(`为「${username}」设置别名。席位上会显示这个名字，留空则清除：`, user.alias || '');
    if (next == null) return;
    if (next.trim().length > 32) return toast('别名最多 32 个字');
    setBusy(btn, true, '…');
    try {
      await api(`/api/users/${encodeURIComponent(username)}`, {
        method: 'PUT',
        body: JSON.stringify({ alias: next.trim() }),
      });
      toast(next.trim() ? `已把 ${username} 的别名设为 ${next.trim()}` : `已清除 ${username} 的别名`);
      await loadUsers();
      await load();
    } catch (e) {
      toast(e.message || String(e));
      setBusy(btn, false);
    }
    return;
  }

  if (action === 'reset') {
    const password = prompt(`为「${username}」设置新密码（至少 8 位）：`);
    if (password == null) return;
    if (password.length < 8) return toast('密码至少 8 位');
    setBusy(btn, true, '…');
    try {
      await api(`/api/users/${encodeURIComponent(username)}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ password }),
      });
      toast(`已重置 ${username} 的密码`);
      await loadUsers();
    } catch (e) {
      toast(e.message || String(e));
      setBusy(btn, false);
    }
    return;
  }

  if (action === 'toggle') {
    setBusy(btn, true, '…');
    try {
      await api(`/api/users/${encodeURIComponent(username)}`, {
        method: 'PUT',
        body: JSON.stringify({ disabled: !user.disabled }),
      });
      toast(user.disabled ? `已启用 ${username}` : `已禁用 ${username}`);
      await loadUsers();
    } catch (e) {
      toast(e.message || String(e));
      setBusy(btn, false);
    }
    return;
  }

  if (action === 'delete') {
    if (!confirm(`确定删除用户「${username}」？`)) return;
    setBusy(btn, true, '删除中…');
    try {
      await api(`/api/users/${encodeURIComponent(username)}`, { method: 'DELETE' });
      toast(`已删除 ${username}`);
      await loadUsers();
    } catch (e) {
      toast(e.message || String(e));
      setBusy(btn, false);
    }
  }
});
els.btnDialogClose.addEventListener('click', closeMemberDialog);
els.btnDialogCancel.addEventListener('click', closeMemberDialog);
els.btnOauthResultClose?.addEventListener('click', closeOauthResultDialog);
els.btnOauthResultDismiss?.addEventListener('click', closeOauthResultDialog);
els.btnOauthResultDetail?.addEventListener('click', () => {
  const id = oauthResultMemberId;
  closeOauthResultDialog();
  if (id) location.href = `/detail.html?id=${encodeURIComponent(id)}`;
});
els.oauthResultDialog?.addEventListener('cancel', (event) => {
  event.preventDefault();
  closeOauthResultDialog();
});
/** 弹窗当前展示的规则；下载直接用它，不再二次请求 Cursor。 */
let rulesDialogState = { rules: [], account: '', memberId: '' };

/**
 * 打开用户规则弹窗：先弹出再实时拉取，慢请求期间用户能看到加载态。
 * 连点不同账号时只渲染最后一次打开的结果，避免旧响应覆盖新弹窗。
 * @param {any} member
 */
async function openRulesDialog(member) {
  const account = accountIdentity(member, settings.privacyMode).title;
  rulesDialogState = { rules: [], account, memberId: member.id };
  els.rulesTitle.textContent = `用户规则 · ${account}`;
  els.rulesBody.innerHTML = '<p class="muted">正在从 Grok Build 拉取规则…</p>';
  els.btnRulesDownload.disabled = true;
  els.rulesDialog.showModal();
  try {
    const rules = await fetchUserRules(member.id);
    if (rulesDialogState.memberId !== member.id) return;
    rulesDialogState.rules = rules;
    els.rulesBody.innerHTML = rules.length
      ? renderMarkdown(userRulesMarkdown(rules, account))
      : '<p class="muted">该账号没有配置用户规则。</p>';
    els.btnRulesDownload.disabled = !rules.length;
  } catch (e) {
    if (rulesDialogState.memberId !== member.id) return;
    els.rulesBody.innerHTML = `<p class="error">${escapeHtml(e.message || String(e))}</p>`;
  }
}

els.btnRulesDownload?.addEventListener('click', () => {
  const { rules, account } = rulesDialogState;
  if (rules.length) downloadUserRules(rules, account);
});
els.btnRulesClose?.addEventListener('click', () => els.rulesDialog?.close());
els.btnRulesCancel?.addEventListener('click', () => els.rulesDialog?.close());

document.getElementById('todayRankMode')?.addEventListener('click', (e) => {
  const mode = e.target.closest('[data-mode]')?.dataset.mode;
  if (!['people', 'users', 'model', 'overall'].includes(mode)) return;
  todayRankModel = '';
  if (mode !== todayRankMode) todayRankMode = mode;
  renderDayRank();
});
document.getElementById('btnTodayRankBack')?.addEventListener('click', () => {
  todayRankModel = '';
  renderDayRank();
});
els.btnTodayRankClose?.addEventListener('click', () => els.todayRankDialog?.close());
els.btnTodayRankCancel?.addEventListener('click', () => els.todayRankDialog?.close());
els.todayRankBody?.addEventListener('click', (e) => {
  const row = e.target.closest('tr');
  if (!row) return;
  if (row.dataset.model) {
    todayRankModel = row.dataset.model;
    renderDayRank();
    return;
  }
  if (!row.dataset.id) return;
  els.todayRankDialog?.close();
  location.href = `/detail.html?id=${encodeURIComponent(row.dataset.id)}`;
});
// 图表每次刷新会重写 innerHTML，挂在容器上做委托才能一直生效
for (const box of [els.chartTeamTokens, els.chartTeamSpend, els.chartTeamRequests]) {
  box?.addEventListener('click', (e) => {
    const date = e.target.closest('.chart-hit')?.dataset.label;
    if (date) openDayRank(date);
  });
}
// 今日模型分布：下钻到该模型账号排行弹窗
els.chartTodayModels?.addEventListener('click', (e) => {
  const row = e.target.closest('[data-drill]');
  const model = row?.getAttribute('data-drill');
  if (!model) return;
  todayRankDate = null;
  todayRankMode = 'model';
  todayRankModel = model;
  renderDayRank();
  els.todayRankDialog?.showModal();
});
const replaceAccountRoute = () =>
  navigate('accounts', accountStatusFilter === 'all' ? '' : accountStatusFilter, accountRouteParams(), {
    replace: true,
  });
els.searchInput.addEventListener('input', replaceAccountRoute);
els.sortBy?.addEventListener('change', replaceAccountRoute);

els.privacyMode?.addEventListener('change', () => {
  settings = saveSettings({ privacyMode: Boolean(els.privacyMode.checked) });
  renderList();
  void loadUsers();
});

els.btnForceChangePassword?.addEventListener('click', async () => {
  const p1 = els.forceNewPassword?.value || '';
  const p2 = els.forceNewPassword2?.value || '';
  if (els.forcePasswordError) {
    els.forcePasswordError.classList.add('hidden');
    els.forcePasswordError.textContent = '';
  }
  if (p1.length < 8) {
    if (els.forcePasswordError) {
      els.forcePasswordError.textContent = '密码至少 8 位';
      els.forcePasswordError.classList.remove('hidden');
    }
    return;
  }
  if (p1 !== p2) {
    if (els.forcePasswordError) {
      els.forcePasswordError.textContent = '两次输入不一致';
      els.forcePasswordError.classList.remove('hidden');
    }
    return;
  }
  setBusy(els.btnForceChangePassword, true, '保存中…');
  try {
    await api('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ password: p1 }),
    });
    sessionStorage.removeItem('ctu_force_password');
    forcePasswordRequired = false;
    if (els.forcePasswordDialog?.open) els.forcePasswordDialog.close();
    toast('密码已更新，可继续使用');
    await load();
    const stillBlocked = await refreshPluginGateFromMe().catch(() => false);
    if (!stillBlocked) {
      maybeStartOnboarding();
      maybeStartCurrentFeatureTour();
    }
  } catch (e) {
    if (els.forcePasswordError) {
      els.forcePasswordError.textContent = e.message || String(e);
      els.forcePasswordError.classList.remove('hidden');
    } else {
      toast(e.message || String(e));
    }
  } finally {
    setBusy(els.btnForceChangePassword, false);
  }
});

// 强制改密弹窗不允许 Esc / 点遮罩关闭。
els.forcePasswordDialog?.addEventListener('cancel', (e) => {
  if (forcePasswordRequired || sessionStorage.getItem('ctu_force_password') === '1') {
    e.preventDefault();
  }
});

els.btnForcePluginGate?.addEventListener('click', () => void runPluginGateEnsure());
els.btnForcePluginGateManual?.addEventListener('click', () => {
  void promptManualPluginInstall('安装插件');
});

els.forcePluginGateDialog?.addEventListener('cancel', (e) => {
  if (pluginGateRequired) e.preventDefault();
});

/** 打开日常改密；强制改密未完成时不抢焦点。 */
function openChangePasswordDialog() {
  if (!els.changePasswordDialog || forcePasswordRequired) return;
  if (els.changeCurrentPassword) els.changeCurrentPassword.value = '';
  if (els.changeNewPassword) els.changeNewPassword.value = '';
  if (els.changeNewPassword2) els.changeNewPassword2.value = '';
  els.changePasswordError?.classList.add('hidden');
  if (!els.changePasswordDialog.open) els.changePasswordDialog.showModal();
  els.changeCurrentPassword?.focus();
}

function closeChangePasswordDialog() {
  els.changePasswordDialog?.close();
}

/** 头像菜单：改密、退出；点外面或 Esc 关掉。 */
function closeUserMenu() {
  els.userMenu?.classList.add('hidden');
  els.btnUserMenu?.setAttribute('aria-expanded', 'false');
}

function toggleUserMenu() {
  if (!els.userMenu || !els.btnUserMenu) return;
  const open = els.userMenu.classList.contains('hidden');
  els.userMenu.classList.toggle('hidden', !open);
  els.btnUserMenu.setAttribute('aria-expanded', open ? 'true' : 'false');
}

els.btnUserMenu?.addEventListener('click', (e) => {
  e.stopPropagation();
  toggleUserMenu();
});
document.addEventListener('click', () => closeUserMenu());
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeUserMenu();
});

els.btnChangePassword?.addEventListener('click', () => {
  closeUserMenu();
  openChangePasswordDialog();
});
els.btnChangePasswordClose?.addEventListener('click', () => closeChangePasswordDialog());
els.btnChangePasswordCancel?.addEventListener('click', () => closeChangePasswordDialog());
els.btnSavePassword?.addEventListener('click', async () => {
  const current = els.changeCurrentPassword?.value || '';
  const p1 = els.changeNewPassword?.value || '';
  const p2 = els.changeNewPassword2?.value || '';
  if (els.changePasswordError) {
    els.changePasswordError.classList.add('hidden');
    els.changePasswordError.textContent = '';
  }
  if (!current) {
    if (els.changePasswordError) {
      els.changePasswordError.textContent = '请填写当前密码';
      els.changePasswordError.classList.remove('hidden');
    }
    return;
  }
  if (p1.length < 8) {
    if (els.changePasswordError) {
      els.changePasswordError.textContent = '密码至少 8 位';
      els.changePasswordError.classList.remove('hidden');
    }
    return;
  }
  if (p1 !== p2) {
    if (els.changePasswordError) {
      els.changePasswordError.textContent = '两次输入不一致';
      els.changePasswordError.classList.remove('hidden');
    }
    return;
  }
  setBusy(els.btnSavePassword, true, '保存中…');
  try {
    await api('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ password: p1, currentPassword: current }),
    });
    closeChangePasswordDialog();
    toast('密码已更新');
  } catch (e) {
    if (els.changePasswordError) {
      els.changePasswordError.textContent = e.message || String(e);
      els.changePasswordError.classList.remove('hidden');
    } else {
      toast(e.message || String(e));
    }
  } finally {
    setBusy(els.btnSavePassword, false);
  }
});

els.btnLogout?.addEventListener('click', async () => {
  closeUserMenu();
  try {
    await api('/api/auth/logout', { method: 'POST', body: '{}' });
  } catch {
    /* ignore */
  }
  sessionStorage.removeItem('ctu_force_password');
  sessionStorage.removeItem(`ctu_current_cursor_shown_${currentUser?.username || 'user'}`);
  if (pluginGatePollTimer) {
    clearInterval(pluginGatePollTimer);
    pluginGatePollTimer = null;
  }
  location.href = '/login.html';
});

els.btnExport?.addEventListener('click', async () => {
  setBusy(els.btnExport, true, '导出中…');
  try {
    const data = await api('/api/export/accounts');
    const stamp = new Date().toISOString().slice(0, 19).replaceAll(':', '');
    downloadText(
      `cursor-team-usage-accounts-${stamp}.json`,
      JSON.stringify(data, null, 2),
      'application/json',
    );
    toast(`已导出 ${data.members?.length || 0} 个账号（含 Token，请妥善保管）`);
  } catch (e) {
    toast(e.message || String(e));
  } finally {
    setBusy(els.btnExport, false);
  }
});

els.btnNotifyTest?.addEventListener('click', async () => {
  if (!isAdmin()) return;
  setBusy(els.btnNotifyTest, true, '推送中…');
  try {
    const data = await api('/api/notify/test', { method: 'POST', body: '{}' });
    toast(
      `已推送企微：${data.count || 0} 个可使用账号，${data.tokenCount || 0} 个账号需换票据`,
    );
  } catch (e) {
    toast(e.message || String(e));
  } finally {
    setBusy(els.btnNotifyTest, false);
  }
});

els.btnSaveDisplayNameOnly?.addEventListener('click', async () => {
  if (!editing?.id) return;
  const displayName = els.displayName.value.trim();
  if (!displayName) return toast('请填写显示名');
  setBusy(els.btnSaveDisplayNameOnly, true, '保存中…');
  try {
    await api(`/api/members/${editing.id}`, {
      method: 'PUT',
      body: JSON.stringify({
        displayName,
        skipExpiring: Boolean(els.skipExpiring?.checked),
      }),
    });
    toast('已保存设置');
    closeMemberDialog();
    await load();
  } catch (e) {
    toast(e.message || String(e));
  } finally {
    setBusy(els.btnSaveDisplayNameOnly, false);
  }
});

els.btnSaveMember.addEventListener('click', async () => {
  try {
    await startOauthMemberLogin();
  } catch (e) {
    toast(e.message || String(e));
  }
});

els.btnSlotDialogClose?.addEventListener('click', () => els.slotDialog?.close());
els.btnSlotDialogDismiss?.addEventListener('click', () => els.slotDialog?.close());
els.btnSlotDialogBack?.addEventListener('click', () => {
  const member = membersCache.find((m) => m.id === slotDialogMemberId);
  if (member) openSlotDialog(member);
});
els.slotDialogBody?.addEventListener('click', async (event) => {
  const btn = event.target.closest('button[data-action="recycle-seat"]');
  if (!btn || btn.disabled) return;
  const memberId = slotDialogMemberId;
  const sessionId = String(btn.dataset.sessionId || '').trim();
  if (!memberId || !sessionId) return;
  if (
    !confirm(
      '确定回收这张可使用票据？\n会向 Grok Build 注销该会话，正在使用它的机器会掉线。回收后需重新添加票据。',
    )
  ) {
    return;
  }
  btn.disabled = true;
  try {
    await api(`/api/members/${encodeURIComponent(memberId)}/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    });
    toast('已回收票据');
    await load();
    const latest = membersCache.find((m) => m.id === memberId);
    if (latest) openSlotDialog(latest);
  } catch (e) {
    toast(e.message || String(e));
    btn.disabled = false;
  }
});
els.btnSlotDialogAdd?.addEventListener('click', async () => {
  const member = membersCache.find((m) => m.id === slotDialogMemberId);
  if (!member) return;
  if (!slotDialogAdding) {
    showSlotAddConfirm(member);
    return;
  }
  try {
    await startOauthMemberLogin({
      memberId: member.id,
      btn: els.btnSlotDialogAdd,
      purpose: 'seat',
    });
  } catch (e) {
    toast(e.message || String(e));
    showSlotAddConfirm(member);
  }
});
els.approvalPanel?.addEventListener('click', async (event) => {
  const btn = event.target.closest('button[data-decision]');
  const id = btn?.closest('[data-approval-id]')?.dataset.approvalId;
  if (!btn || !id) return;
  const approve = btn.dataset.decision === 'approve';
  btn.disabled = true;
  try {
    await api(`/api/switch-approvals/${encodeURIComponent(id)}/${approve ? 'approve' : 'reject'}`, {
      method: 'POST',
      body: '{}',
    });
    toast(approve ? '已批准，对方 24 小时内可使用一次' : '已拒绝');
  } catch (e) {
    toast(e.message || String(e));
  }
  await reloadApprovals();
});
els.btnAssigneeDialogClose?.addEventListener('click', () => els.assigneeDialog?.close());
els.btnAssigneeDialogCancel?.addEventListener('click', () => els.assigneeDialog?.close());
els.btnAssigneeDialogSave?.addEventListener('click', () => void saveAssignees());
els.btnRefreshAll.addEventListener('click', () => refreshAll(false));
els.btnRestoreLocal?.addEventListener('click', () => restoreLastLocalAccount());
els.btnSwitchRecommended?.addEventListener('click', () => switchRecommendedMember());

els.list.addEventListener('click', async (event) => {
  const btn = event.target.closest('button[data-action]');
  const bill = event.target.closest('[data-action="bill"]');
  const personLink = event.target.closest('a.user-slot-link');
  const card = event.target.closest('.account');
  const id = card?.dataset.id;
  if (!id) return;

  // 人员详情链接自行跳转，勿进账号详情
  if (personLink) return;

  // 点账单行进详情日用量%图，避免整卡跳转丢锚点。
  if (bill) {
    event.stopPropagation();
    location.href = `/detail.html?id=${encodeURIComponent(id)}#usage-percent`;
    return;
  }

  if (btn) {
    event.stopPropagation();
    const action = btn.dataset.action;
    const member = membersCache.find((m) => m.id === id);

    if (action === 'slots') {
      openSlotDialog(member || { id });
      return;
    }

    // 点 24h 设备进详情的用户&切换，避免整卡跳转停在用量页。
    if (action === 'devices') {
      location.href = `/detail.html?id=${encodeURIComponent(id)}#records`;
      return;
    }

    if (action === 'add-seat') {
      if (!member) return;
      openSlotDialog(member);
      showSlotAddConfirm(member);
      return;
    }

    if (action === 'switch') {
      await switchMember(id, btn);
      return;
    }

    if (action === 'assign') {
      if (member) await openAssigneeDialog(member);
      return;
    }

    if (action === 'refresh') {
      btn.innerHTML = '<span class="spin">↻</span>';
      btn.classList.add('busy');
      btn.disabled = true;
      try {
        await api(`/api/members/${id}/refresh`, { method: 'POST', body: '{}' });
        toast('已刷新');
        await load();
      } catch (e) {
        toast(e.message || String(e));
      } finally {
        btn.classList.remove('busy');
        btn.disabled = false;
        btn.textContent = '↻';
      }
      return;
    }

    if (action === 'reauth') {
      try {
        await startOauthMemberLogin({ memberId: id, btn, purpose: 'console' });
      } catch (e) {
        toast(e.message || String(e));
      }
      return;
    }
    if (action === 'rules') {
      await openRulesDialog(member || { id });
      return;
    }

    if (action === 'edit') {
      if (!isAdmin()) return toast('需要管理员权限');
      openMemberDialog({
        id,
        displayName: member?.displayName || '',
        skipExpiring: Boolean(member?.skipExpiring),
      });
      return;
    }

    if (action === 'remove-user') {
      if (!isAdmin()) return toast('需要管理员权限');
      const hostname = String(btn.dataset.hostname || '').trim();
      if (!hostname) return;
      const seat = (member?.activeUsers || []).find(
        (u) => String(u.hostname || '').toLowerCase() === hostname.toLowerCase(),
      );
      const who = seat?.label || hostname;
      if (
        !confirm(
          `确定从该账号移出使用人「${who}」？\n仅改看板席位，不会回收 Grok Build 登录或插件授权。`,
        )
      ) {
        return;
      }
      try {
        await api(
          `/api/members/${encodeURIComponent(id)}/presence?hostname=${encodeURIComponent(hostname)}`,
          { method: 'DELETE' },
        );
        toast('已移出使用人');
        await load();
      } catch (e) {
        toast(e.message || String(e));
      }
      return;
    }

    if (action === 'archive') {
      if (!isAdmin()) return toast('需要管理员权限');
      const archived = !member?.archived;
      if (
        !confirm(
          archived
            ? '归档后不计入账号总数，只探测订阅。票据恢复或重新订阅后会自动回到列表。确定归档？'
            : '取消归档后会重新计入账号列表。确定？',
        )
      ) {
        return;
      }
      setBusy(btn, true, archived ? '归档中…' : '恢复中…');
      try {
        await api(`/api/members/${id}/archive`, {
          method: 'POST',
          body: JSON.stringify({ archived }),
        });
        toast(archived ? '已归档' : '已取消归档');
        await load();
      } catch (e) {
        toast(e.message || String(e));
        setBusy(btn, false);
      }
      return;
    }

    if (action === 'delete') {
      if (!isAdmin()) return toast('需要管理员权限');
      if (!confirm('确定删除该账号？不会影响其 Grok Build 订阅。')) return;
      setBusy(btn, true, '删除中…');
      try {
        await api(`/api/members/${id}`, { method: 'DELETE' });
        toast('已删除');
        await load();
      } catch (e) {
        toast(e.message || String(e));
        setBusy(btn, false);
      }
    }
    return;
  }

  location.href = `/detail.html?id=${encodeURIComponent(id)}`;
});

/** 打开服务设置：拉取当前 .env 原文填入编辑框。 */
async function openSettingsDialog() {
  if (!isAdmin() || !els.settingsDialog) return;
  if (els.settingsError) {
    els.settingsError.classList.add('hidden');
    els.settingsError.textContent = '';
  }
  if (els.settingsEnvText) els.settingsEnvText.value = '正在加载…';
  els.settingsDialog.showModal();
  void maybeStartFeatureTour({
    feature: 'settings',
    seen: currentUser?.guideSeen,
    blocked: !currentUser?.guideCompleted,
    isAdmin: true,
    inlineRoot: els.settingsDialog,
    onSeen: (feature) => {
      if (currentUser && !currentUser.guideSeen.includes(feature)) currentUser.guideSeen.push(feature);
    },
  });
  try {
    const data = await api('/api/config');
    if (els.settingsEnvText) els.settingsEnvText.value = data.text || '';
    if (els.settingsHint) {
      els.settingsHint.textContent = `编辑服务器上的 .env（${data.path || ''}），保存后立即热重载。存储驱动 / 监听地址 / 会话密钥等改动需重启进程才生效。`;
    }
  } catch (e) {
    if (els.settingsError) {
      els.settingsError.textContent = e.message || String(e);
      els.settingsError.classList.remove('hidden');
    }
    if (els.settingsEnvText) els.settingsEnvText.value = '';
  }
}

function closeSettingsDialog() {
  if (els.settingsDialog?.open) els.settingsDialog.close();
}

async function saveEnvSettings() {
  if (!isAdmin()) return;
  const text = els.settingsEnvText?.value ?? '';
  if (els.settingsError) {
    els.settingsError.classList.add('hidden');
    els.settingsError.textContent = '';
  }
  setBusy(els.btnSettingsSave, true, '保存中…');
  try {
    const data = await api('/api/config', {
      method: 'POST',
      body: JSON.stringify({ text }),
    });
    const restart = Array.isArray(data.restartRequired) ? data.restartRequired : [];
    if (typeof data.blockSpeedingSwitch === 'boolean') {
      serverBlockSpeedingSwitch = data.blockSpeedingSwitch;
    }
    toast(
      restart.length
        ? `已保存并热重载；以下改动需重启生效：${restart.join('、')}`
        : '已保存并热重载',
      restart.length ? 6000 : 3600,
    );
    closeSettingsDialog();
    await load();
  } catch (e) {
    if (els.settingsError) {
      els.settingsError.textContent = e.message || String(e);
      els.settingsError.classList.remove('hidden');
    } else {
      toast(e.message || String(e));
    }
  } finally {
    setBusy(els.btnSettingsSave, false);
  }
}

els.btnSettings?.addEventListener('click', () => void openSettingsDialog());
els.btnSettingsSave?.addEventListener('click', () => void saveEnvSettings());
els.btnSettingsClose?.addEventListener('click', closeSettingsDialog);
els.btnSettingsCancel?.addEventListener('click', closeSettingsDialog);

applySettingsToForm();
ensurePasswordPolicy()
  .then(async () => {
    if (forcePasswordRequired) return;
    // 账号/日历才需要全员名单；日志、报表、用户页各自拉自己的接口。
    if (!els.tabAccounts?.classList.contains('hidden') || !els.tabCalendar?.classList.contains('hidden')) {
      await load();
    }
    maybeStartOnboarding();
    maybeStartCurrentFeatureTour();
    // 看板没有定时整页刷新；审批要让录入人和申请人都尽快看到对方的动作
    setInterval(() => {
      if (!document.hidden) void reloadApprovals();
    }, 30_000);
  })
  .catch((e) => toast(e.message || String(e)));
