/**
 * 账号账单周期落库：一行一窗，可累积；估窗不写。
 * 详情页展示全部已发生周期，不按当前窗往前推一期。
 */

import { localDayKey } from './cursor-api.js';
import {
  alignWeeklyCyclePercents,
  cycleKindFromSnapshot,
  isSyntheticBillingWindow,
  previousCycleFinalPercents,
  summarizeCycleEvents,
} from './billing-cycle.js';
import { exhaustionFromPercentDays } from '../public/shared.js';
import { percentsFromSnapshot } from './usage-percent-history.js';
import {
  closeBillingCycle,
  getCurrentBillingCycle,
  listUsageEventsInRange,
  setPrevCycleSummary,
  upsertBillingCycle,
} from './store.js';

/**
 * @typedef {{
 *   memberId: string,
 *   startIso: string,
 *   endIso: string,
 *   cycleKind: 'weekly' | 'monthly',
 *   planName: string | null,
 *   membershipType: string | null,
 *   source: 'billing',
 *   status: 'current' | 'closed',
 *   totalPct: number | null,
 *   autoPct: number | null,
 *   apiPct: number | null,
 *   peakTotal: number | null,
 *   exhaustedDate: string | null,
 *   daysToExhaust: number | null,
 *   totals: object | null,
 *   models: object[] | null,
 *   closedAt: string | null,
 *   storedAt: string,
 *   updatedAt: string,
 * }} BillingCycleRow
 */

/**
 * 从快照 + 按日% 拼一条可入库的周期行（不含 totals）。
 * @param {string} memberId
 * @param {any} snapshot
 * @param {Array<{ date: string, total?: number | null }> | null | undefined} usagePercentHistory
 * @param {'current' | 'closed'} status
 * @param {string} [nowIso]
 */
export function buildBillingCycleRow(memberId, snapshot, usagePercentHistory, status, nowIso) {
  const win = snapshot?.window;
  if (!win?.startIso || isSyntheticBillingWindow(win)) return null;
  const startMs = Date.parse(win.startIso);
  const endMs = Date.parse(win.endIso || '') || Date.now();
  if (!Number.isFinite(startMs)) return null;
  const startDay = localDayKey(startMs);
  const lastDay = localDayKey(Math.max(startMs, endMs - 1));
  const days = (usagePercentHistory || []).filter(
    (r) => r?.date && r.date >= startDay && r.date <= lastDay,
  );
  const p = percentsFromSnapshot(snapshot);
  const ex = exhaustionFromPercentDays(days, startDay, p.total);
  const now = nowIso || new Date().toISOString();
  return {
    memberId,
    startIso: win.startIso,
    endIso: win.endIso || new Date(endMs).toISOString(),
    cycleKind: cycleKindFromSnapshot(snapshot),
    planName: snapshot?.plan?.planName || null,
    membershipType: snapshot?.plan?.membershipType || null,
    source: 'billing',
    status,
    totalPct: p.total,
    autoPct: p.auto,
    apiPct: p.api,
    peakTotal: ex.peakTotal,
    exhaustedDate: ex.exhaustedDate,
    daysToExhaust: ex.daysToExhaust,
    totals: null,
    models: null,
    closedAt: status === 'closed' ? snapshot?.syncedAt || now : null,
    storedAt: now,
    updatedAt: now,
  };
}

/**
 * 同步成功后：upsert 本周期；若换期则封存旧 current 并写事件汇总。
 * @param {string} memberId
 * @param {any} prevMember 同步前内部成员
 * @param {any} nextSnapshot
 * @param {Array<{ date: string, total?: number | null }>} usagePercentHistory 已含本次 recordSync 的历史
 */
export async function persistMemberBillingCycle(memberId, prevMember, nextSnapshot, usagePercentHistory) {
  const row = buildBillingCycleRow(memberId, nextSnapshot, usagePercentHistory, 'current');
  if (!row) return null;

  const prevStart = prevMember?.lastSnapshot?.window?.startIso;
  const nextStart = row.startIso;
  const rolled =
    Boolean(prevStart) &&
    Boolean(nextStart) &&
    Date.parse(nextStart) - Date.parse(prevStart) > 86400000 &&
    !isSyntheticBillingWindow(prevMember?.lastSnapshot?.window);

  if (rolled) {
    const prevSnap = prevMember.lastSnapshot;
    const closing = buildBillingCycleRow(
      memberId,
      { ...prevSnap, window: { ...prevSnap.window, endIso: prevSnap.window?.endIso || nextStart } },
      prevMember.usagePercentHistory || usagePercentHistory,
      'closed',
      nextSnapshot.syncedAt || new Date().toISOString(),
    );
    if (closing) {
      const startMs = Date.parse(closing.startIso);
      const endMs = Date.parse(closing.endIso);
      let totals = null;
      let models = null;
      if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
        try {
          const events = await listUsageEventsInRange(memberId, startMs, endMs);
          const summary = summarizeCycleEvents(events);
          totals = summary.totals || null;
          models = Array.isArray(summary.models) ? summary.models.slice(0, 20) : null;
        } catch {
          /* 事件不全也照样封存 % */
        }
      }
      const sealed = { ...closing, totals, models };
      await closeBillingCycle(memberId, sealed);
      // 兼容旧报表字段
      await setPrevCycleSummary(memberId, {
        startIso: sealed.startIso,
        endIso: sealed.endIso,
        cycleKind: sealed.cycleKind,
        planName: sealed.planName,
        membershipType: sealed.membershipType,
        totals: sealed.totals,
        models: sealed.models,
        total: sealed.totalPct,
        auto: sealed.autoPct,
        api: sealed.apiPct,
        peakTotal: sealed.peakTotal,
        exhaustedDate: sealed.exhaustedDate,
        daysToExhaust: sealed.daysToExhaust,
        storedAt: sealed.storedAt,
        closedAt: sealed.closedAt,
      });
    } else {
      // 无合格旧窗时，仍把库里的 current 标成 closed（若存在）
      const cur = await getCurrentBillingCycle(memberId);
      if (cur && cur.startIso !== nextStart) {
        await closeBillingCycle(memberId, {
          ...cur,
          status: 'closed',
          endIso: cur.endIso || nextStart,
          closedAt: nextSnapshot.syncedAt || new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
      }
    }
  }

  await upsertBillingCycle(row);
  return row;
}

/**
 * 详情用：本周期 + 上个已封存。完整列表见 resolveDetailBillingCycles。
 * @param {BillingCycleRow[]} rows listBillingCycles 倒序结果
 */
export function pickCurrentAndPrevious(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const current = list.find((r) => r.status === 'current') || null;
  const previous =
    list.find((r) => r.status === 'closed' && (!current || r.startIso !== current.startIso)) || null;
  return { current, previous };
}

/** UTC 整月 0 点窗是旧估窗，不是官方订阅周期。 */
function isUtcCalendarMonthWindow(row) {
  const start = String(row?.startIso || '');
  const end = String(row?.endIso || '');
  if (!/T00:00:00(\.000)?Z$/.test(start) || !/T00:00:00(\.000)?Z$/.test(end)) return false;
  const dur = Date.parse(end) - Date.parse(start);
  return Number.isFinite(dur) && dur > 8 * 86400000;
}

/** 与当前窗几乎同时起步的 closed 行，是起点抖动留下的重复，不是上一期。 */
function overlapsCurrentWindow(row, current) {
  if (!row?.startIso || !current?.startIso) return false;
  const start = Date.parse(row.startIso);
  const cur = Date.parse(current.startIso);
  return Number.isFinite(start) && Number.isFinite(cur) && start >= cur - 36 * 3600 * 1000;
}

/** 周期在账号写入看板之前就结束，当时没有快照可留收尾%。 */
function cycleEndedBeforeJoin(row, member) {
  const joined = Date.parse(member?.createdAt || '');
  const endMs = Date.parse(row?.endIso || '');
  return Number.isFinite(joined) && Number.isFinite(endMs) && endMs <= joined;
}

/**
 * 已结束周期是否真的发生过：有收尾%、事件、或换期前的按日快照。
 * 新订阅被推算出来的空窗没有这些痕迹。
 * @param {any} row
 * @param {any} member
 * @param {any} current
 */
export function isActualClosedCycle(row, member, current) {
  if (!row?.startIso || isSyntheticBillingWindow(row) || isUtcCalendarMonthWindow(row)) return false;
  if (overlapsCurrentWindow(row, current)) return false;
  const hasPct =
    row.total != null ||
    row.auto != null ||
    row.api != null ||
    row.totalPct != null ||
    row.autoPct != null ||
    row.apiPct != null;
  // 入池前就结束的周期拿不到官方收尾%，只有事件也不能进收尾表
  if (!hasPct && cycleEndedBeforeJoin(row, member)) return false;
  if (hasPct) return true;
  if (Number(row.totals?.requests) > 0) return true;
  const startMs = Date.parse(row.startIso);
  const endMs = Date.parse(row.endIso || '') || startMs;
  if (!Number.isFinite(startMs)) return false;
  const startDay = localDayKey(startMs);
  const lastDay = localDayKey(Math.max(startMs, endMs - 1));
  const currentStartDay = current?.startIso ? localDayKey(Date.parse(current.startIso)) : '';
  return (member?.usagePercentHistory || []).some((r) => {
    if (!r?.date || r.date < startDay || r.date > lastDay) return false;
    // 换期当天的累计%属于新周期
    if (currentStartDay && r.date >= currentStartDay) return false;
    return true;
  });
}

/**
 * 表行 → 详情表展示结构。
 * @param {BillingCycleRow} row
 */
export function billingCycleToViewRow(row) {
  if (!row) return null;
  const split = alignWeeklyCyclePercents(
    { total: row.totalPct, auto: row.autoPct, api: row.apiPct },
    row.cycleKind === 'weekly',
  );
  return {
    startIso: row.startIso,
    endIso: row.endIso,
    current: row.status === 'current',
    cycleKind: row.cycleKind,
    planName: row.planName,
    membershipType: row.membershipType,
    total: split.total,
    auto: split.auto,
    api: split.api,
    peakTotal: row.peakTotal,
    exhaustedDate: row.exhaustedDate,
    daysToExhaust: row.daysToExhaust,
    daySamples: null,
    closedAt: row.closedAt,
    totals: row.totals,
  };
}

/**
 * 旧 prev_cycle_summary → 详情行（换期落库前的兼容）。
 * @param {any} summary
 */
export function viewRowFromPrevSummary(summary) {
  if (!summary?.startIso || isSyntheticBillingWindow(summary)) return null;
  const cycleKind = summary.cycleKind === 'weekly' ? 'weekly' : 'monthly';
  const split = alignWeeklyCyclePercents(
    { total: summary.total ?? null, auto: summary.auto ?? null, api: summary.api ?? null },
    cycleKind === 'weekly',
  );
  return {
    startIso: summary.startIso,
    endIso: summary.endIso || null,
    current: false,
    cycleKind,
    planName: summary.planName || null,
    membershipType: summary.membershipType || null,
    total: split.total,
    auto: split.auto,
    api: split.api,
    peakTotal: summary.peakTotal ?? null,
    exhaustedDate: summary.exhaustedDate ?? null,
    daysToExhaust: summary.daysToExhaust ?? null,
    daySamples: null,
    closedAt: summary.closedAt || summary.storedAt || null,
    totals: summary.totals || null,
  };
}

/**
 * 给 previous 展示行补套餐 / 收尾% / 用完日 / 事件汇总。
 * @param {any} previous
 * @param {any} member
 */
function enrichPreviousViewRow(previous, member) {
  if (!previous?.startIso) return previous;
  const startMs = Date.parse(previous.startIso);
  const endMs = Date.parse(previous.endIso || '') || startMs;
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return {
      ...previous,
      planName:
        previous.planName || member?.planName || member?.lastSnapshot?.plan?.planName || null,
      membershipType:
        previous.membershipType ||
        member?.membershipType ||
        member?.lastSnapshot?.plan?.membershipType ||
        null,
      totals: previous.totals || member?.prevCycleSummary?.totals || null,
    };
  }
  const win = { startMs, endMs };
  const p = previousCycleFinalPercents(member, win) || {};
  const startDay = localDayKey(startMs);
  const lastDay = localDayKey(Math.max(startMs, endMs - 1));
  const days = (member?.usagePercentHistory || []).filter(
    (r) => r?.date && r.date >= startDay && r.date <= lastDay,
  );
  const total = previous.total ?? p.total ?? null;
  const auto = previous.auto ?? p.auto ?? null;
  const api = previous.api ?? p.api ?? null;
  const ex = exhaustionFromPercentDays(days, startDay, total);
  const summaryMatch =
    member?.prevCycleSummary?.startIso &&
    Math.abs(Date.parse(member.prevCycleSummary.startIso) - startMs) < 60_000
      ? member.prevCycleSummary
      : null;
  const split = alignWeeklyCyclePercents(
    { total, auto, api },
    previous.cycleKind === 'weekly',
  );
  return {
    ...previous,
    planName:
      previous.planName ||
      summaryMatch?.planName ||
      member?.planName ||
      member?.lastSnapshot?.plan?.planName ||
      null,
    membershipType:
      previous.membershipType ||
      summaryMatch?.membershipType ||
      member?.membershipType ||
      member?.lastSnapshot?.plan?.membershipType ||
      null,
    total: split.total,
    auto: split.auto,
    api: split.api,
    peakTotal: previous.peakTotal ?? ex.peakTotal,
    exhaustedDate: previous.exhaustedDate ?? ex.exhaustedDate,
    daysToExhaust: previous.daysToExhaust ?? ex.daysToExhaust,
    totals: previous.totals || summaryMatch?.totals || null,
    closedAt: previous.closedAt || p.closedAt || summaryMatch?.storedAt || null,
  };
}

/**
 * 详情用：当前周期 + 全部已发生的历史周期。不按当前窗推算上一期。
 * @param {any} member 内部成员
 * @param {BillingCycleRow[]} rows
 */
export async function resolveDetailBillingCycles(member, rows) {
  const list = Array.isArray(rows) ? rows : [];
  const picked = pickCurrentAndPrevious(list);
  let current = billingCycleToViewRow(picked.current);
  if (!current && member?.lastSnapshot?.window && !isSyntheticBillingWindow(member.lastSnapshot.window)) {
    current = billingCycleToViewRow(
      buildBillingCycleRow(
        member.id,
        member.lastSnapshot,
        member.usagePercentHistory,
        'current',
      ),
    );
  }

  /** @type {any[]} */
  const cycles = [];
  const seen = new Set();
  const push = (row) => {
    if (!row?.startIso || seen.has(row.startIso)) return;
    seen.add(row.startIso);
    cycles.push(row);
  };
  if (current) push({ ...current, current: true });

  for (const raw of list) {
    if (raw.status === 'current') continue;
    const view = billingCycleToViewRow(raw);
    if (!isActualClosedCycle(view, member, current)) continue;
    push(enrichPreviousViewRow({ ...view, current: false }, member));
  }

  if (member?.prevCycleSummary?.startIso) {
    const fromSummary = viewRowFromPrevSummary(member.prevCycleSummary);
    if (
      fromSummary &&
      fromSummary.startIso !== current?.startIso &&
      isActualClosedCycle(fromSummary, member, current)
    ) {
      push(enrichPreviousViewRow(fromSummary, member));
    }
  }

  cycles.sort((a, b) => (Date.parse(b.startIso) || 0) - (Date.parse(a.startIso) || 0));
  const previous = cycles.find((r) => !r.current) || null;

  // 缺 % / 套餐的真实 closed 行写回表；空推算窗不入库
  if (
    previous &&
    member?.id &&
    (picked.previous?.totalPct == null || !picked.previous?.planName) &&
    (previous.total != null || previous.planName) &&
    isActualClosedCycle(previous, member, current)
  ) {
    try {
      await closeBillingCycle(member.id, {
        memberId: member.id,
        startIso: previous.startIso,
        endIso: previous.endIso || previous.startIso,
        cycleKind: previous.cycleKind || 'monthly',
        planName: previous.planName,
        membershipType: previous.membershipType,
        source: 'billing',
        status: 'closed',
        totalPct: previous.total,
        autoPct: previous.auto,
        apiPct: previous.api,
        peakTotal: previous.peakTotal,
        exhaustedDate: previous.exhaustedDate,
        daysToExhaust: previous.daysToExhaust,
        totals: previous.totals,
        models: Array.isArray(member.prevCycleSummary?.models)
          ? member.prevCycleSummary.models.slice(0, 20)
          : null,
        closedAt: previous.closedAt,
        storedAt: member.prevCycleSummary?.storedAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    } catch {
      /* 回填失败不影响展示 */
    }
  }

  return { current, previous, cycles };
}
