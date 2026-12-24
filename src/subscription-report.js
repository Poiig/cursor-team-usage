/**
 * 订阅性价比报表：活跃使用人、各档月费、已结束周期的平均用量。
 * 周订按 52/12 折合到月，才能和月订比每美元 Tokens。
 */

import { cycleKindFromSnapshot } from './billing-cycle.js';
import { formatPlanLabel, isFreePlan, planTierRank } from '../public/shared.js';

/** 一周额度折成一个月，用来对比周订和月订。 */
const WEEKS_PER_MONTH = 52 / 12;

/**
 * 公开月费（美元，不含税）。快照没有标价时用这张表。
 * 来源：遗留 Pro $20 / Pro+ $60；The X Plus $8 / Premium $30 / Super $100 / Ultra $200。
 */
const CATALOG_MONTHLY_USD = {
  free: 0,
  hobby: 0,
  plus: 8,
  premium: 30,
  super: 100,
  ultra: 200,
  unified_ultra: 200,
  pro: 20,
  pro_plus: 60,
  'pro+': 60,
};

/**
 * 从快照价签抽出美元月费。认 `$20/mo`、`Free`；认不出返回 null。
 * @param {unknown} price
 * @returns {number | null}
 */
export function parsePlanPriceUsd(price) {
  const raw = String(price ?? '').trim();
  if (!raw) return null;
  if (/^free$/i.test(raw) || raw === '$0' || raw === '0') return 0;
  const m = raw.replace(/,/g, '').match(/\$?\s*(\d+(?:\.\d+)?)/);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  // 年费价签折成月，避免把 $300/yr 当成 $300/mo
  if (/\/\s*y(ea)?r/i.test(raw) || /年/.test(raw)) return Math.round((n / 12) * 100) / 100;
  return n;
}

/**
 * 公开标价：按套餐名 / membershipType 取月费。
 * @param {any} member
 * @returns {number | null}
 */
export function catalogMonthlyUsd(member) {
  const keys = [
    member?.membershipType,
    member?.planName,
    member?.lastSnapshot?.plan?.membershipType,
    member?.lastSnapshot?.plan?.planName,
  ]
    .map((v) => String(v || '').trim().toLowerCase())
    .filter(Boolean);
  for (const key of keys) {
    if (CATALOG_MONTHLY_USD[key] != null) return CATALOG_MONTHLY_USD[key];
  }
  const joined = keys.join(' ');
  if (joined.includes('free') || joined.includes('hobby')) return 0;
  if (joined.includes('pro_plus') || joined.includes('pro+') || joined.includes('pro plus')) return 60;
  if (/(^|[^a-z_])pro($|[^a-z_+])/.test(joined)) return 20;
  if (joined.includes('premium')) return 30;
  if (joined.includes('super')) return 100;
  if (joined.includes('ultra')) return 200;
  if (joined.includes('plus')) return 8;
  return null;
}

/**
 * 账号当月订阅费：优先快照价签，否则公开标价。
 * @param {any} member
 * @returns {number | null}
 */
export function monthlyUsdForMember(member) {
  const parsed = parsePlanPriceUsd(member?.lastSnapshot?.plan?.price);
  if (parsed != null) return parsed;
  return catalogMonthlyUsd(member);
}

/**
 * 席位使用人去重键：有看板用户名用用户名，否则主机名。
 * @param {{ username?: string | null, hostname?: string | null, label?: string | null }} user
 */
function presenceKey(user) {
  const username = String(user?.username || '').trim().toLowerCase();
  if (username) return `u:${username}`;
  const host = String(user?.hostname || user?.label || '').trim().toLowerCase();
  return host ? `h:${host}` : '';
}

/**
 * 已结束且有用量的周期，只保留与当前套餐同口径的周/月窗。
 * @param {any} member
 * @param {any[]} cycles
 */
function usableClosedCycles(member, cycles) {
  const kind = cycleKindFromSnapshot(member?.lastSnapshot);
  return (cycles || []).filter((row) => {
    if (row?.status !== 'closed') return false;
    if (row.cycleKind && row.cycleKind !== kind) return false;
    const tokens = Number(row?.totals?.totalTokens) || 0;
    return tokens > 0;
  });
}

/** @param {number[]} values */
function mean(values) {
  if (!values.length) return null;
  return values.reduce((s, v) => s + v, 0) / values.length;
}

/**
 * 一个账号在已结束周期上的平均用量。
 * @param {any[]} cycles
 */
function accountCycleAverage(cycles) {
  const tokens = [];
  const requests = [];
  const dollars = [];
  const pcts = [];
  for (const row of cycles) {
    tokens.push(Number(row.totals?.totalTokens) || 0);
    requests.push(Number(row.totals?.requests) || 0);
    dollars.push(Number(row.totals?.dollars) || 0);
    const pct = Number(row.totalPct);
    // 超过 150 的收尾%是脏数据（历史上出现过 902）
    if (Number.isFinite(pct) && pct >= 0 && pct <= 150) pcts.push(pct);
  }
  return {
    cycleCount: cycles.length,
    avgTokens: mean(tokens),
    avgRequests: mean(requests),
    avgDollars: mean(dollars),
    avgClosePct: mean(pcts),
  };
}

/**
 * 组装订阅报表。members 需已挂 activeUsers；cyclesByMemberId 为各账号账单周期。
 * @param {any[]} members
 * @param {Record<string, any[]>} cyclesByMemberId
 */
export function buildSubscriptionReport(members, cyclesByMemberId = {}) {
  /** @type {Map<string, true>} */
  const activeKeys = new Map();
  /** @type {string[]} */
  const activeLabels = [];
  /** @type {Map<string, any>} */
  const groups = new Map();
  let monthUsd = 0;
  let pricedAccounts = 0;
  let unpricedAccounts = 0;

  for (const m of members || []) {
    if (isFreePlan(m) || m.archived) continue;
    const planLabel = formatPlanLabel(
      m.planName || m.lastSnapshot?.plan?.planName || m.membershipType || 'unknown',
    );
    const fee = monthlyUsdForMember(m);
    if (fee == null) unpricedAccounts += 1;
    else {
      monthUsd += fee;
      pricedAccounts += 1;
    }

    const g =
      groups.get(planLabel) ||
      {
        plan: planLabel,
        membershipType: m.membershipType || m.lastSnapshot?.plan?.membershipType || null,
        cycleKind: cycleKindFromSnapshot(m.lastSnapshot),
        monthlyUsd: fee,
        accountCount: 0,
        monthUsd: 0,
        activeUserCount: 0,
        accountAvgs: [],
        activeKeys: new Map(),
      };
    g.accountCount += 1;
    if (fee != null) g.monthUsd += fee;
    if (g.monthlyUsd == null && fee != null) g.monthlyUsd = fee;

    for (const user of m.activeUsers || []) {
      const key = presenceKey(user);
      if (!key) continue;
      if (!g.activeKeys.has(key)) g.activeKeys.set(key, true);
      if (!activeKeys.has(key)) {
        activeKeys.set(key, true);
        activeLabels.push(String(user.label || user.username || user.hostname || '').trim());
      }
    }

    const avg = accountCycleAverage(usableClosedCycles(m, cyclesByMemberId[m.id] || []));
    if (avg.cycleCount) g.accountAvgs.push(avg);
    groups.set(planLabel, g);
  }

  const plans = [...groups.values()]
    .map((g) => {
      const avgTokens = mean(g.accountAvgs.map((a) => a.avgTokens).filter((v) => v != null));
      const avgRequests = mean(g.accountAvgs.map((a) => a.avgRequests).filter((v) => v != null));
      const avgDollars = mean(g.accountAvgs.map((a) => a.avgDollars).filter((v) => v != null));
      const avgClosePct = mean(g.accountAvgs.map((a) => a.avgClosePct).filter((v) => v != null));
      const monthlyTokens =
        avgTokens == null ? null : g.cycleKind === 'weekly' ? avgTokens * WEEKS_PER_MONTH : avgTokens;
      const tokensPerUsd =
        monthlyTokens != null && g.monthlyUsd ? monthlyTokens / g.monthlyUsd : null;
      return {
        plan: g.plan,
        membershipType: g.membershipType,
        cycleKind: g.cycleKind,
        monthlyUsd: g.monthlyUsd,
        accountCount: g.accountCount,
        monthUsd: Math.round(g.monthUsd * 100) / 100,
        activeUserCount: g.activeKeys.size,
        sampledAccounts: g.accountAvgs.length,
        avgCycleTokens: avgTokens == null ? null : Math.round(avgTokens),
        avgCycleRequests: avgRequests == null ? null : Math.round(avgRequests),
        avgCycleDollars: avgDollars == null ? null : Math.round(avgDollars * 100) / 100,
        avgClosePct: avgClosePct == null ? null : Math.round(avgClosePct * 10) / 10,
        monthlyTokens: monthlyTokens == null ? null : Math.round(monthlyTokens),
        tokensPerUsd: tokensPerUsd == null ? null : Math.round(tokensPerUsd),
      };
    })
    .sort((a, b) => {
      const ra = planTierRank(a.plan, a.membershipType);
      const rb = planTierRank(b.plan, b.membershipType);
      if (ra !== rb) return ra - rb;
      return String(a.plan).localeCompare(String(b.plan), 'zh');
    });

  const ranked = plans
    .filter((p) => p.tokensPerUsd != null)
    .slice()
    .sort((a, b) => (b.tokensPerUsd || 0) - (a.tokensPerUsd || 0));

  return {
    activeUserCount: activeKeys.size,
    activeUsers: activeLabels.filter(Boolean),
    monthSubscriptionUsd: Math.round(monthUsd * 100) / 100,
    pricedAccounts,
    unpricedAccounts,
    bestPlan: ranked[0]?.plan || null,
    plans,
  };
}
