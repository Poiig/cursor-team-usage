/**
 * 账号详情页：面板指标、图表，以及官方同源逐次请求表。
 */

import {
  accountIdentity,
  api,
  computeUsagePace,
  createToast,
  dailyPercentDeltaPoints,
  daysUntil,
  deltaVsYesterday,
  downloadText,
  downloadUserRules,
  escapeHtml,
  fetchUserRules,
  fieldForProgressLabel,
  formatDateTime,
  formatDeltaVsYesterday,
  exhaustionFromPercentDays,
  formatPlanLabel,
  formatSpendPart,
  formatTokens,
  isSessionRejected,
  isSyntheticBillingWindow,
  paidSubscriptionCycle,
  loadSettings,
  money,
  planBadgeClass,
  renderPager,
  resolveSpendRow,
  setBusy,
  switchStatusClass,
  switchStatusLabel,
  TOKEN_EXPIRY_WARN_DAYS,
} from './shared.js';
import { maybeStartFeatureTour } from './guide.js';

const params = new URLSearchParams(location.search);
const memberId = params.get('id');
const settings = loadSettings();
const toast = createToast(document.getElementById('toast'));
/** 删除设备记录仅管理员可见，接口同样校验。 */
let viewerIsAdmin = false;
/** @type {{ guideCompleted?: boolean, guideSeen?: string[], role?: string } | null} */
let viewer = null;

const els = {
  title: document.getElementById('detailTitle'),
  sub: document.getElementById('detailSub'),
  meta: document.getElementById('detailMeta'),
  meters: document.getElementById('detailMeters'),
  usage24h: document.getElementById('usage24h'),
  pace: document.getElementById('detailPace'),
  chartSpend: document.getElementById('chartSpend'),
  chartTokens: document.getElementById('chartTokens'),
  chartUsagePercent: document.getElementById('chartUsagePercent'),
  chartTodayModels: document.getElementById('chartTodayModels'),
  chartModels: document.getElementById('chartModels'),
  eventsDays: document.getElementById('eventsDays'),
  eventsModel: document.getElementById('eventsModel'),
  eventsHint: document.getElementById('eventsHint'),
  usageBody: document.getElementById('usageBody'),
  usageTableWrap: document.getElementById('usageTableWrap'),
  eventsScrollSentinel: document.getElementById('eventsScrollSentinel'),
  btnRefresh: document.getElementById('btnDetailRefresh'),
  btnLoadEvents: document.getElementById('btnLoadEvents'),
  btnExportCsv: document.getElementById('btnExportCsv'),
  btnUserRules: document.getElementById('btnUserRules'),
  cycleDetail: document.getElementById('cycleDetail'),
  currentCycleView: document.getElementById('currentCycleView'),
  cycleUsageTable: document.getElementById('cycleUsageTable'),
  cycleUsagePager: document.getElementById('cycleUsagePager'),
  deviceTitle: document.getElementById('deviceTitle'),
  deviceBody: document.getElementById('deviceBody'),
  deviceReportStats: document.getElementById('deviceReportStats'),
  deviceNextSlot: document.getElementById('deviceNextSlot'),
  accountSwitchBody: document.getElementById('accountSwitchBody'),
};

/** @type {object | null} */
let member = null;
/** @type {object[]} */
let eventsCache = [];
let eventsPage = 1;
let eventsTotal = 0;
let eventsTotalTokens = 0;
let hasNextPage = false;
let eventsLoading = false;
/** @type {string | null} */
let eventsSyncedAt = null;
/** @type {IntersectionObserver | null} */
let eventsScrollObserver = null;
function fillClass(pct) {
  if (pct == null) return '';
  if (pct >= 95) return 'danger';
  if (pct >= 80) return 'warn';
  return '';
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
  return `
    <div class="spend-row">
      ${cell('Today', line.today)}
      ${cell('Yesterday', line.yesterday)}
      ${cell(line.last30Label || 'Last 30 Days', line.last30)}
      ${cell(line.cycleLabel || '当前周期', line.cycle)}
    </div>
  `;
}

function splitLines(lines) {
  const progress = [];
  const values = [];
  let spend = null;
  for (const line of lines || []) {
    if (line.type === 'spend-row') spend = line;
    else if (line.type === 'progress') progress.push(line);
    else if (line.type === 'values') values.push(line);
  }
  return { progress, values, spend };
}

/**
 * 柱状图：Y 轴刻度 + 悬停 tooltip，否则只有相对柱高读不出具体数。
 * @param {HTMLElement | null} el
 * @param {Array<{ label: string, value: number }>} points
 * @param {string} color
 * @param {(v: number) => string} [formatValue]
 */
function renderBarChart(el, points, color, formatValue = (v) => String(v)) {
  if (!el) return;
  if (!points.length) {
    el.innerHTML = `<div class="chart-empty">No data</div>`;
    return;
  }
  const h = 180;
  const box = el.getBoundingClientRect();
  // 宽卡片按实际宽高比铺满，固定 640 会在两侧留白
  const w = box.width > 0 && box.height > 0 ? Math.max(320, Math.round((box.width / box.height) * h)) : 640;
  const padR = 16;
  const padT = 16;
  const padB = 28;
  const max = Math.max(...points.map((p) => p.value), 1);
  const fmt = (v) => formatValue(Number(v) || 0);
  // 中文单位比数字宽，左栏按最长刻度留空，避免压到柱子上
  const padL = Math.max(52, 18 + fmt(max).length * 9);
  const plotH = h - padT - padB;
  const plotW = w - padL - padR;
  const bw = plotW / points.length;
  const yTicks = [0, 0.5, 1].map((t) => {
    const val = max * t;
    const y = padT + plotH * (1 - t);
    return `
      <line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="currentColor" opacity="0.08" />
      <text x="${padL - 6}" y="${y + 3}" text-anchor="end" fill="currentColor" font-size="10" opacity="0.65">${escapeHtml(fmt(val))}</text>
    `;
  }).join('');
  const bars = points
    .map((p, i) => {
      const value = Number(p.value) || 0;
      const bh = Math.max(1, (value / max) * plotH);
      const x = padL + i * bw + bw * 0.15;
      const y = padT + plotH - bh;
      const tip = `${p.label} · ${fmt(value)}`;
      return `<rect class="chart-bar" x="${x}" y="${y}" width="${bw * 0.7}" height="${bh}" fill="${color}" rx="2" data-tip="${escapeHtml(tip)}"></rect>`;
    })
    .join('');
  const labels = points
    .map((p, i) => {
      if (points.length > 16 && i % 5 !== 0 && i !== points.length - 1) return '';
      const x = padL + i * bw + bw / 2;
      const raw = String(p.label || '');
      const label = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw.slice(5) : raw;
      return `<text x="${x}" y="${h - 8}" text-anchor="middle" fill="currentColor" font-size="10" opacity="0.65">${escapeHtml(label)}</text>`;
    })
    .join('');
  el.innerHTML = `
    <svg viewBox="0 0 ${w} ${h}" role="img">${yTicks}${bars}${labels}</svg>
    <div class="chart-tooltip" hidden></div>
  `;
  const tipEl = el.querySelector('.chart-tooltip');
  /** 相对 chart-box 定位，避免 SVG rect 的 offset 坐标系不一致。 */
  const placeTip = (ev) => {
    if (!tipEl) return;
    const box = el.getBoundingClientRect();
    tipEl.style.left = `${ev.clientX - box.left + 12}px`;
    tipEl.style.top = `${ev.clientY - box.top - 8}px`;
  };
  el.querySelectorAll('.chart-bar').forEach((bar) => {
    bar.addEventListener('pointerenter', (ev) => {
      if (!tipEl) return;
      tipEl.hidden = false;
      tipEl.textContent = bar.getAttribute('data-tip') || '';
      placeTip(ev);
    });
    bar.addEventListener('pointermove', placeTip);
    bar.addEventListener('pointerleave', () => {
      if (tipEl) tipEl.hidden = true;
    });
  });
}

/**
 * 横向条：右侧数值可格式化（模型排行统一 tokens 万/亿）。
 * @param {HTMLElement | null} el
 * @param {Array<{ label: string, value: number }>} items
 * @param {string} color
 * @param {(v: number) => string} [formatValue]
 */
function renderHorizontalBars(el, items, color, formatValue = (v) => String(v)) {
  if (!el) return;
  if (!items.length) {
    el.innerHTML = `<div class="chart-empty">No data</div>`;
    return;
  }
  const max = Math.max(...items.map((i) => i.value), 1);
  el.innerHTML = `
    <div style="display:grid;gap:8px;padding-top:4px">
      ${items
        .map(
          (item) => `
        <div>
          <div class="panel-line-head">
            <span class="panel-line-label">${escapeHtml(item.label)}</span>
            <span class="panel-line-value">${escapeHtml(formatValue(item.value))}</span>
          </div>
          <div class="panel-track"><div class="panel-fill" style="width:${(item.value / max) * 100}%;background:${color}"></div></div>
        </div>`,
        )
        .join('')}
    </div>
  `;
}

/** 用量事件时间：毫秒时间戳 → 本地 yyyy-MM-dd HH.mm（与看板其它时间列一致）。 */
function formatEventDate(timestamp) {
  let ms = Number(timestamp);
  if (!Number.isFinite(ms)) ms = Date.parse(String(timestamp));
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  if (ms < 1e12) ms *= 1000;
  return formatDateTime(new Date(ms).toISOString()) || '—';
}

function eventRowHtml(e) {
  const tokens =
    e.isTokenBasedCall === false && !(e.totalTokens > 0)
      ? '—'
      : formatTokens(e.totalTokens);
  return `
      <tr>
        <td>${escapeHtml(formatEventDate(e.timestamp))}</td>
        <td>${escapeHtml(e.kindLabel || '—')}</td>
        <td>${escapeHtml(e.model || '—')}</td>
        <td>${escapeHtml(tokens)}</td>
        <td>${escapeHtml(e.costLabel || '—')}</td>
      </tr>`;
}

function renderEventsTable(events, { append = false } = {}) {
  if (!append) {
    if (!events.length) {
      els.usageBody.innerHTML = `<tr><td colspan="5" class="muted">该时间范围内无请求</td></tr>`;
      return;
    }
    els.usageBody.innerHTML = events.map(eventRowHtml).join('');
    return;
  }
  if (!events.length) return;
  els.usageBody.insertAdjacentHTML('beforeend', events.map(eventRowHtml).join(''));
}

function updateEventsMeta() {
  const days = Number(els.eventsDays.value || 1);
  const model = String(els.eventsModel?.value || '').trim();
  const modelNote = model ? ` · ${model}` : '';
  const syncNote = eventsSyncedAt
    ? ` · 同步 ${formatDateTime(eventsSyncedAt) || eventsSyncedAt}`
    : '';
  const rangeLabel = days === 1 ? '今天' : `近 ${days} 天`;
  const tokensNote = ` · 总 ${formatTokens(eventsTotalTokens)} tokens`;
  els.eventsHint.textContent = `${rangeLabel}${modelNote} · 已显示 ${eventsCache.length} / ${eventsTotal} 条${tokensNote}${syncNote}`;
}

/**
 * 用接口返回的 models 填充下拉；保留当前选中项（若仍在列表中）。
 * @param {string[]} models
 */
function fillEventsModelOptions(models) {
  if (!els.eventsModel) return;
  const prev = String(els.eventsModel.value || '');
  const opts = ['<option value="">全部模型</option>'].concat(
    (models || []).map(
      (m) => `<option value="${escapeHtml(m)}"${m === prev ? ' selected' : ''}>${escapeHtml(m)}</option>`,
    ),
  );
  els.eventsModel.innerHTML = opts.join('');
  if (prev && !(models || []).includes(prev)) {
    els.eventsModel.value = '';
  }
}

/** 表格容器触底自动加载下一页。 */
function setupEventsInfiniteScroll() {
  if (!els.eventsScrollSentinel || !els.usageTableWrap || eventsScrollObserver) return;
  eventsScrollObserver = new IntersectionObserver(
    (entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      if (!hasNextPage || eventsLoading) return;
      loadEvents({ reset: false });
    },
    { root: els.usageTableWrap, rootMargin: '80px', threshold: 0 },
  );
  eventsScrollObserver.observe(els.eventsScrollSentinel);
}

function chipClassForDays(days) {
  if (days == null) return 'neutral';
  // ≤5 天红；低于 10 天（6–9）黄
  if (days <= 5) return 'danger';
  if (days < 10) return 'warn';
  return 'neutral';
}

function chipClassForTokenExp(iso) {
  const days = daysUntil(iso);
  if (days == null) return 'neutral';
  if (days <= 0) return 'danger';
  if (days <= TOKEN_EXPIRY_WARN_DAYS) return 'warn';
  return 'neutral';
}

/** 详情页元信息：有效期/Token/更新时间（更新不放在列表头部）。 */
function renderDetailMeta(member) {
  const resetIso = member.lastSnapshot?.window?.resetIso;
  const resetText = formatDateTime(resetIso);
  const resetDays = daysUntil(resetIso);
  const tokenExpText = formatDateTime(member.tokenExpiresAt);
  const syncedText = formatDateTime(member.lastSyncedAt);
  const chips = [];
  if (resetText) {
    const weekly =
      member.lastSnapshot?.plan?.includedUsagePeriod === 'INCLUDED_USAGE_PERIOD_WEEKLY' ||
      member.lastSnapshot?.planMeters?.includedUsagePeriod === 'INCLUDED_USAGE_PERIOD_WEEKLY';
    chips.push(
      `<span class="chip ${chipClassForDays(resetDays)}" title="${
        weekly ? '周额度重置时间，临期按此判断' : '额度有效期 / 重置时间'
      }">${
        resetDays != null ? `${resetDays}天 · ` : ''
      }${escapeHtml(resetText)}</span>`,
    );
  }
  const paid = paidSubscriptionCycle(member);
  const paidStart = formatDateTime(paid?.startIso);
  const paidEnd = formatDateTime(paid?.endIso);
  if (paidStart && paidEnd) {
    chips.push(
      `<span class="chip neutral" title="付费订阅账期 ${escapeHtml(paidStart)} → ${escapeHtml(paidEnd)}">账期 ${escapeHtml(paidStart.slice(0, 10))} → ${escapeHtml(paidEnd.slice(0, 10))}</span>`,
    );
  }
  if (isSessionRejected(member)) {
    chips.push(
      `<span class="chip danger" title="Grok Build 已吊销该会话（原有效期至 ${escapeHtml(tokenExpText || '未知')}），需重新 OAuth 登录">Token 已过期</span>`,
    );
  } else if (tokenExpText) {
    chips.push(
      `<span class="chip ${chipClassForTokenExp(member.tokenExpiresAt)}" title="会话 Token 有效至">Token ${escapeHtml(tokenExpText)}</span>`,
    );
  }
  if (syncedText) {
    chips.push(
      `<span class="chip neutral" title="上次用量更新时间">更新 ${escapeHtml(syncedText)}</span>`,
    );
  }
  return chips.join('');
}

/** @type {any[]} */
let cycleUsageRows = [];
/** 当前打开的周期起点 ISO（用于表格高亮）。 */
let selectedCycleFrom = null;
const CYCLE_PAGE_SIZE = 5;
let cycleUsagePage = 1;
/** 已按该选中周期定位过分页，避免翻页时被拉回去。 */
let cycleUsagePageFor = null;

/** 本地日历 yyyy-MM-dd（与落库 usagePercentHistory.date 一致）。 */
function localDayKeyMs(ms) {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * 优先读落库 billingCycles.cycles（全部已发生周期）；未同步过则用当前官方窗兜底（滤假窗）。
 * @param {any} m
 */
function buildCycleUsageRowsClient(m) {
  const bc = m?.billingCycles;
  if (Array.isArray(bc?.cycles) && bc.cycles.length) {
    return bc.cycles
      .slice()
      .sort((a, b) => (Date.parse(b.startIso) || 0) - (Date.parse(a.startIso) || 0));
  }
  /** @type {any[]} */
  const fromDb = [];
  if (bc?.current?.startIso) fromDb.push({ ...bc.current, current: true });
  if (bc?.previous?.startIso) fromDb.push({ ...bc.previous, current: false });
  if (fromDb.length) {
    return fromDb.sort((a, b) => (Date.parse(b.startIso) || 0) - (Date.parse(a.startIso) || 0));
  }

  const snap = m?.lastSnapshot;
  const win = snap?.window;
  if (!win?.startIso || isSyntheticBillingWindow(win)) {
    return [];
  }
  // 表尚未写入时：至少展示当前官方窗
  const history = Array.isArray(m?.usagePercentHistory) ? m.usagePercentHistory : [];
  const startMs = Date.parse(win.startIso);
  const endMs = Date.parse(win.endIso || '') || Date.now();
  const startDay = Number.isFinite(startMs) ? localDayKeyMs(startMs) : '';
  const lastDay = Number.isFinite(endMs)
    ? localDayKeyMs(Math.max(startMs || endMs, endMs - 1))
    : localDayKeyMs(Date.now());
  const days = history.filter(
    (r) => r?.date && (!startDay || r.date >= startDay) && (!lastDay || r.date <= lastDay),
  );
  const meters = snap.meters || snap.planMeters || {};
  const total = meters.totalPercentUsed ?? meters.primaryPercent ?? null;
  const ex = exhaustionFromPercentDays(days, startDay, total);
  let cycleKind = null;
  const dur = endMs - startMs;
  if (Number.isFinite(dur) && dur >= 6 * 86400000 && dur <= 8 * 86400000) cycleKind = 'weekly';
  else if (Number.isFinite(startMs)) cycleKind = 'monthly';
  const weekly = cycleKind === 'weekly' || snap?.plan?.isMerged === true;
  return [
    {
      startIso: win.startIso,
      endIso: win.endIso || null,
      current: true,
      cycleKind,
      planName: snap?.plan?.planName || m?.planName || null,
      membershipType: snap?.plan?.membershipType || m?.membershipType || null,
      total: total == null ? null : Number(total),
      auto: weekly ? (total == null ? null : Number(total)) : (meters.autoPercentUsed ?? null),
      api: weekly ? null : (meters.apiPercentUsed ?? null),
      exhaustedDate: ex.exhaustedDate,
      daysToExhaust: ex.daysToExhaust,
      peakTotal: ex.peakTotal,
      daySamples: ex.daySamples,
    },
  ];
}

/** 账号详情：已发生订阅周期，默认每页 5 条。 */
function renderCycleUsageTable() {
  if (!els.cycleUsageTable || !member) return;
  cycleUsageRows = buildCycleUsageRowsClient(member);
  const total = cycleUsageRows.length;
  const pages = Math.max(1, Math.ceil(total / CYCLE_PAGE_SIZE) || 1);
  if (selectedCycleFrom && selectedCycleFrom !== cycleUsagePageFor) {
    const idx = cycleUsageRows.findIndex(
      (r) => r.startIso && Math.abs(Date.parse(r.startIso) - Date.parse(selectedCycleFrom)) < 60_000,
    );
    if (idx >= 0) cycleUsagePage = Math.floor(idx / CYCLE_PAGE_SIZE) + 1;
    cycleUsagePageFor = selectedCycleFrom;
  }
  if (!selectedCycleFrom) cycleUsagePageFor = null;
  cycleUsagePage = Math.min(Math.max(1, cycleUsagePage), pages);
  const pageRows = cycleUsageRows.slice(
    (cycleUsagePage - 1) * CYCLE_PAGE_SIZE,
    cycleUsagePage * CYCLE_PAGE_SIZE,
  );
  const pct = (v) => (v == null || !Number.isFinite(Number(v)) ? '—' : `${Number(v).toFixed(1)}%`);
  const kindLabel = (k) => (k === 'weekly' ? '周订' : k === 'monthly' ? '月订' : '—');
  const rows = pageRows
    .map((r) => {
      const startMs = Date.parse(r.startIso || '');
      const endMs = Date.parse(r.endIso || '') || Date.now();
      const cycleDays =
        Number.isFinite(startMs) && endMs > startMs
          ? Math.max(1, Math.round((endMs - startMs) / 86400000))
          : r.cycleKind === 'weekly'
            ? 7
            : 30;
      // 只有知道用完日、且早于周期末日才标超速；日期未知不猜
      const dayN = r.daysToExhaust != null ? Number(r.daysToExhaust) : null;
      const early =
        r.exhaustedDate != null &&
        dayN != null &&
        Number.isFinite(dayN) &&
        dayN < cycleDays;
      const usedUp =
        r.exhaustedDate != null || (r.peakTotal != null && Number(r.peakTotal) >= 100);
      let exhaustHtml;
      if (!usedUp) {
        exhaustHtml = '<span class="muted">未用完</span>';
      } else if (early) {
        exhaustHtml = `<span class="cycle-usage-speed" title="额度在周期结束前用尽">超速 · 第 ${escapeHtml(String(dayN))} 天用完 · ${escapeHtml(r.exhaustedDate)}</span>`;
      } else if (r.exhaustedDate) {
        exhaustHtml = `<span class="muted">周期末用完 · 第 ${escapeHtml(String(dayN ?? '—'))} 天 · ${escapeHtml(r.exhaustedDate)}</span>`;
      } else {
        exhaustHtml = '<span class="muted" title="峰值已满但缺按日快照，无法判断是否超速">已用完（日期未知）</span>';
      }
      const selected =
        selectedCycleFrom &&
        r.startIso &&
        Math.abs(Date.parse(r.startIso) - Date.parse(selectedCycleFrom)) < 60_000;
      const endIso = r.endIso || (r.current ? new Date().toISOString() : '');
      const planRaw = r.planName || r.membershipType || '';
      const planLabel = planRaw ? formatPlanLabel(planRaw) : '未知';
      const planCell = planRaw
        ? `<span class="badge plan ${planBadgeClass(planRaw)}">${escapeHtml(planLabel)}</span>`
        : '<span class="muted">—</span>';
      return `<tr class="cycle-usage-row${r.current ? ' cycle-usage-current' : ''}${selected ? ' cycle-usage-selected' : ''}" data-start="${escapeHtml(r.startIso || '')}" data-end="${escapeHtml(endIso)}" tabindex="0" role="link" title="查看该周期明细">
        <td>${r.current ? '<span class="badge ok">当前</span>' : '<span class="badge muted">已结束</span>'}</td>
        <td>${planCell}</td>
        <td>${escapeHtml(kindLabel(r.cycleKind))}</td>
        <td class="muted">${escapeHtml(formatDateTime(r.startIso) || '—')} → ${escapeHtml(formatDateTime(r.endIso) || (r.current ? '进行中' : '—'))}</td>
        <td class="num">${escapeHtml(pct(r.total))}</td>
        <td class="num">${escapeHtml(pct(r.auto))}</td>
        <td class="num">${escapeHtml(pct(r.api))}</td>
        <td class="num">${escapeHtml(pct(r.peakTotal))}</td>
        <td>${exhaustHtml}</td>
      </tr>`;
    })
    .join('');
  els.cycleUsageTable.innerHTML = `
    <table class="data-table cycle-usage-table">
      <thead>
        <tr>
          <th>状态</th><th>套餐</th><th>周期</th><th>窗口</th>
          <th class="num">收尾 Total%</th><th class="num">Grok Build%</th><th class="num">Other%</th><th class="num">峰值%</th><th>用完时间</th>
        </tr>
      </thead>
      <tbody>${rows || '<tr><td colspan="9" class="muted">暂无周期记录</td></tr>'}</tbody>
    </table>`;
  els.cycleUsageTable.querySelectorAll('tr.cycle-usage-row').forEach((tr) => {
    const open = () => {
      const from = tr.getAttribute('data-start');
      const to = tr.getAttribute('data-end');
      if (!from || !to) return;
      history.pushState(null, '', cycleRangeHref(from, to));
      void applyCycleRangeView();
    };
    tr.addEventListener('click', open);
    tr.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        open();
      }
    });
  });
  renderPager(els.cycleUsagePager, {
    page: cycleUsagePage,
    pageSize: CYCLE_PAGE_SIZE,
    total,
    onPage: (page) => {
      cycleUsagePage = page;
      renderCycleUsageTable();
    },
  });
}

/** 距某时刻的剩余时长，已过则提示即将释放。 */
function formatDuration(iso) {
  const ms = Date.parse(iso) - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return '即将释放';
  const mins = Math.ceil(ms / 60000);
  if (mins < 60) return `${mins} 分钟后`;
  const hours = Math.floor(mins / 60);
  const rest = mins % 60;
  return rest ? `${hours} 小时 ${rest} 分钟后` : `${hours} 小时后`;
}

function emptyRow(cols, text) {
  return `<tr><td colspan="${cols}" class="muted">${escapeHtml(text)}</td></tr>`;
}

/** 近 24 小时设备与切换记录：看清是谁、哪台机器把设备数占满的。 */
function renderUsageRecords(m) {
  const devices = Array.isArray(m.computerDevices24h) ? m.computerDevices24h : [];
  const limit = Number(m.maxComputers24h) || 0;
  const count = Number(m.computers24h) || 0;
  if (els.deviceTitle) {
    els.deviceTitle.textContent = `近 24 小时设备 ${limit ? `${count}/${limit}` : count}`;
  }
  if (els.deviceReportStats) {
    const hookN = Number(m.hookReports24h) || 0;
    const ideN = Number(m.ideReports24h) || 0;
    els.deviceReportStats.textContent = `近 24 小时 Hook 上报 ${hookN} 次，IDE 上报 ${ideN} 次。`;
  }
  if (els.deviceNextSlot) {
    els.deviceNextSlot.textContent = !limit
      ? ''
      : m.computerNextSlotAt
        ? `设备已满，最早 ${formatDateTime(m.computerNextSlotAt)}（${formatDuration(m.computerNextSlotAt)}）可再加一台新设备。`
        : `还有 ${limit - count} 个名额，现在可以加人。`;
  }
  if (els.deviceBody) {
    els.deviceBody.innerHTML = devices.length
      ? devices
          .map(
            (d) => `<tr>
              <td>${d.grokBot ? '<span class="badge warn">Grok Bot</span>' : escapeHtml(d.hostname)}${
                d.inQuota === false ? ' <span class="badge danger" title="超出设备上限，Cursor 可能拒绝该设备登录">超额</span>' : ''
              }</td>
              <td>${escapeHtml(d.grokBot ? '云端' : d.users.join('、') || '—')}</td>
              <td>${
                d.grokBot
                  ? '<span class="muted">—</span>'
                  : d.inUse
                    ? '<span class="badge ok" title="仍占着该账号席位">使用中</span>'
                    : '<span class="badge muted" title="已离开席位，但 24 小时内用过，仍占设备名额">已离开</span>'
              }</td>
              <td>${escapeHtml(formatDateTime(d.lastAt) || '—')}</td>
              <td>${
                d.releaseAt
                  ? `${escapeHtml(formatDateTime(d.releaseAt))}<span class="muted"> · ${escapeHtml(formatDuration(d.releaseAt))}</span>`
                  : '—'
              }</td>${
                viewerIsAdmin
                  ? `<td>${
                      d.grokBot
                        ? '<span class="muted" title="Grok Bot 按用量事件统计，无法删除">—</span>'
                        : `<button type="button" class="btn sm danger" data-action="delete-device" data-hostname="${escapeHtml(d.hostname)}">删除</button>`
                    }</td>`
                  : ''
              }
            </tr>`,
          )
          .join('')
      : emptyRow(viewerIsAdmin ? 6 : 5, '近 24 小时没有设备使用');
  }
  document.getElementById('deviceOpsHead')?.classList.toggle('hidden', !viewerIsAdmin);
  const logs = Array.isArray(m.switchLogs) ? m.switchLogs : [];
  if (els.accountSwitchBody) {
    els.accountSwitchBody.innerHTML = logs.length
      ? logs
          .map(
            (log) => `<tr>
              <td>${escapeHtml(formatDateTime(log.createdAt) || '—')}</td>
              <td><a href="/user.html?u=${encodeURIComponent(log.operatorUsername)}">${escapeHtml(log.operatorLabel || log.operatorUsername)}</a></td>
              <td>${escapeHtml(log.hostname || '—')}</td>
              <td><span class="badge ${switchStatusClass(log.status)}">${escapeHtml(switchStatusLabel(log.status))}</span>${
                log.error ? ` <span class="muted">${escapeHtml(log.error)}</span>` : ''
              }</td>
            </tr>`,
          )
          .join('')
      : emptyRow(4, '暂无切换记录');
  }
}

/** 用量页展示指定使用人；当前席位上的人标绿色。 */
function renderAssignees(row) {
  const panel = document.getElementById('assigneePanel');
  const list = document.getElementById('assigneeList');
  if (!panel || !list) return;
  const users = Array.isArray(row?.assignedUsers) ? row.assignedUsers : [];
  if (!users.length) {
    panel.classList.add('hidden');
    list.innerHTML = '';
    return;
  }
  const active = new Set(
    (row.activeUsers || [])
      .map((user) => String(user?.username || '').trim().toLowerCase())
      .filter(Boolean),
  );
  const labels = Array.isArray(row.assignedUserLabels) ? row.assignedUserLabels : users;
  const inUseCount = users.filter((username) => active.has(String(username || '').trim().toLowerCase())).length;
  const summary = document.getElementById('assigneeSummary');
  if (summary) summary.textContent = `${inUseCount} 人在用 · 共 ${users.length} 人`;
  panel.classList.remove('hidden');
  list.innerHTML = users
    .map((username, index) => {
      const inUse = active.has(String(username || '').trim().toLowerCase());
      const name = String(labels[index] || username);
      const initial = Array.from(name.trim())[0] || '?';
      const href = username ? `/user.html?u=${encodeURIComponent(username)}` : '';
      const body = `<span class="assignee-avatar">${escapeHtml(initial)}</span><span class="assignee-name">${escapeHtml(name)}</span><span class="assignee-state">${
        inUse ? '在用' : '未使用'
      }</span>`;
      return href
        ? `<a class="assignee-person${inUse ? ' assignee-person--in' : ''}" href="${href}" title="${inUse ? '正在使用' : '未在使用'}">${body}</a>`
        : `<span class="assignee-person${inUse ? ' assignee-person--in' : ''}">${body}</span>`;
    })
    .join('');
}

/** 0 也要显示成 0，避免 formatTokens 把空窗画成破折号。 */
function tokensOrZero(n) {
  const v = Number(n) || 0;
  return v > 0 ? formatTokens(v) : '0';
}

/** 相对前 24 小时的 token 环比；前窗为 0 时无法比。 */
function usage24hDeltaText(cur, prev) {
  const a = Number(cur) || 0;
  const b = Number(prev) || 0;
  if (!a && !b) return '—';
  if (!b) return '新增';
  const pct = ((a - b) / b) * 100;
  const sign = pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(0)}%`;
}

/**
 * 近 24 小时 token 报表：汇总行 + 按小时柱 + 一句构成分析。
 * @param {any} report
 */
function renderUsage24h(report) {
  if (!els.usage24h) return;
  if (!report) {
    els.usage24h.hidden = true;
    els.usage24h.innerHTML = '';
    return;
  }
  const tokens = Number(report.tokens) || 0;
  const requests = Number(report.requests) || 0;
  const prevTokens = Number(report.prevTokens) || 0;
  const peak = report.peakHour;
  const cell = (label, value, title) => `
    <div class="spend-cell">
      <span class="k">${escapeHtml(label)}</span>
      <span class="v" title="${escapeHtml(title || value)}">${escapeHtml(value)}</span>
    </div>`;
  const peakText = peak ? `${peak.label} · ${tokensOrZero(peak.tokens)}` : '—';
  const topShare = Math.round((Number(report.topModelShare) || 0) * 100);
  const cacheShare = Math.round((Number(report.cacheReadShare) || 0) * 100);
  const bits = [];
  if (peak) bits.push(`峰值 ${peak.label}，${tokensOrZero(peak.tokens)} tokens`);
  if (report.topModel) bits.push(`主力 ${report.topModel} 占 ${topShare}%`);
  if (tokens > 0) {
    bits.push(
      `输入 ${tokensOrZero(report.inputTokens)} · 输出 ${tokensOrZero(report.outputTokens)} · 缓存读 ${tokensOrZero(report.cacheReadTokens)}（${cacheShare}%）`,
    );
  }
  const analysis = tokens
    ? bits.join('；') + '。'
    : '近 24 小时暂无落库用量。打开本页会同步请求记录，稍后刷新即可。';
  els.usage24h.hidden = false;
  els.usage24h.innerHTML = `
    <h3>近 24 小时 token</h3>
    <div class="spend-row">
      ${cell('近 24 小时', `${tokensOrZero(tokens)} · ${requests} 次 · ${money(report.dollars || 0)}`)}
      ${cell('前 24 小时', `${tokensOrZero(prevTokens)} · ${Number(report.prevRequests) || 0} 次`)}
      ${cell('环比', usage24hDeltaText(tokens, prevTokens), '相对前 24 小时 tokens')}
      ${cell('峰值时段', peakText)}
    </div>
    <p class="muted usage-24h-analysis">${escapeHtml(analysis)}</p>
    <div id="chartUsage24h" class="chart-box"></div>
  `;
  const chart = document.getElementById('chartUsage24h');
  const hourly = Array.isArray(report.hourly) ? report.hourly : [];
  if (!tokens) {
    if (chart) chart.innerHTML = `<div class="chart-empty">No data</div>`;
    return;
  }
  renderBarChart(
    chart,
    hourly.map((h) => ({ label: h.label, value: Number(h.tokens) || 0 })),
    '#38bdf8',
    (v) => (v <= 0 ? '0' : formatTokens(v)),
  );
}

function renderMember() {
  if (!member) return;
  renderUsageRecords(member);
  renderAssignees(member);
  const idn = accountIdentity(member, settings.privacyMode);
  const snap = member.lastSnapshot;
  els.title.textContent = idn.title;
  els.sub.textContent = idn.subtitle || '';
  const planRaw = snap?.plan?.planName || snap?.plan?.membershipType || '';
  const planBadge = planRaw
    ? `<span class="badge plan ${planBadgeClass(planRaw)}">${escapeHtml(formatPlanLabel(planRaw))}</span>`
    : '';
  if (els.meta) els.meta.innerHTML = planBadge + renderDetailMeta(member);

  renderCycleUsageTable();

  const pace = computeUsagePace(member);
  if (els.pace) {
    if (!pace) {
      els.pace.classList.add('hidden');
      els.pace.innerHTML = '';
    } else {
      els.pace.classList.remove('hidden');
      const badgeClass =
        pace.status === 'danger' ? 'speeding' : pace.status === 'warn' ? 'warn' : 'ok';
      els.pace.innerHTML = `
        <div class="pace-head">
          <h3>用量节奏预警</h3>
          <span class="badge ${badgeClass}">${escapeHtml(pace.label)}</span>
        </div>
        <p class="muted pace-summary">${escapeHtml(pace.summary)}</p>
        <ul class="pace-facts">
          <li>Total usage <strong>${pace.usedPercent}%</strong> ÷ 已过工作日 <strong>${pace.elapsedWorkDays}</strong> = 日均 <strong>${pace.dailyPercent}%</strong>/工作日</li>
          <li>周期工作日合计 <strong>${pace.totalWorkDays}</strong> · 剩余工作日 <strong>${pace.remainingWorkDays}</strong></li>
          <li>剩余额度 <strong>${pace.remainingPercent}%</strong> ÷ 日均 ≈ 可撑 <strong>${pace.daysAffordable == null ? '—' : pace.daysAffordable}</strong> 个工作日</li>
          <li>按此节奏预计期末用量 <strong>${pace.projectedEndPercent}%</strong>（${pace.projectedEndPercent > 100 ? '会超额' : '可覆盖'}）</li>
        </ul>
      `;
    }
  }

  const { progress, values, spend: panelSpend } = splitLines(snap?.panelLines);
  const spend = resolveSpendRow(snap, panelSpend);
  const history = member.usagePercentHistory;
  els.meters.innerHTML =
    progress.map((line) => renderProgressLine(line, history)).join('') +
    values.map((line) => renderValuesLine(line)).join('') +
    (spend ? renderSpendRow(spend) : '');
  renderUsage24h(member.usage24h);

  const daily = snap?.spend?.daily || [];
  renderBarChart(
    els.chartSpend,
    daily.map((d) => ({ label: d.date, value: d.dollars || 0 })),
    '#2dd4bf',
    (v) => money(v),
  );
  renderBarChart(
    els.chartTokens,
    daily.map((d) => ({ label: d.date, value: d.tokens || 0 })),
    '#4daafc',
    (v) => (v <= 0 ? '0' : formatTokens(v)),
  );
  // 日用量% = 相邻两日周期累计%之差；需至少两天归档才有柱。
  renderBarChart(
    els.chartUsagePercent,
    dailyPercentDeltaPoints(history, 'total'),
    '#f59e0b',
    (v) => `${Number(v).toFixed(1)}%`,
  );
  const todayModels = (snap?.spend?.todayModels || []).slice(0, 8);
  const todayModelsTitle = els.chartTodayModels?.previousElementSibling;
  if (todayModelsTitle && todayModelsTitle.tagName === 'H3') {
    todayModelsTitle.textContent = '当日模型统计';
  }
  renderHorizontalBars(
    els.chartTodayModels,
    todayModels.map((m) => ({ label: m.model, value: Number(m.tokens) || 0 })),
    '#2dd4bf',
    (v) => (v <= 0 ? '0' : formatTokens(v)),
  );
  // 当前周期模型全部展示，容器内滚动；不要截成 Top 8。
  const models = snap?.usage?.topModels || [];
  const modelsTitle = els.chartModels?.previousElementSibling;
  const weekly =
    snap?.plan?.includedUsagePeriod === 'INCLUDED_USAGE_PERIOD_WEEKLY' ||
    snap?.planMeters?.includedUsagePeriod === 'INCLUDED_USAGE_PERIOD_WEEKLY';
  const cycleTotal =
    Number(snap?.usage?.totalTokens) ||
    Number(snap?.spend?.cycle?.tokens) ||
    models.reduce((s, m) => s + (Number(m.tokens) || 0), 0);
  if (modelsTitle && modelsTitle.tagName === 'H3') {
    const scope = weekly ? '本周' : '当前周期';
    const totalLabel = cycleTotal > 0 ? ` · 总 ${formatTokens(cycleTotal)}` : '';
    modelsTitle.textContent = `${scope}模型${totalLabel}`;
  }
  // 只认 tokens；旧快照若仍是 count（调用次数）则显示 0，刷新后会写入 tokens。
  renderHorizontalBars(
    els.chartModels,
    models.map((m) => ({ label: m.model, value: Number(m.tokens) || 0 })),
    '#a78bfa',
    (v) => (v <= 0 ? '0' : formatTokens(v)),
  );

  if (location.hash === '#usage-percent') {
    document.getElementById('usage-percent')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

/** 三个页签分页展示，#records 直达用户&切换，#turns 直达使用记录。 */
function showDetailTab(tab) {
  document.getElementById('tabUsage')?.classList.toggle('hidden', tab !== 'usage');
  document.getElementById('tabRecords')?.classList.toggle('hidden', tab !== 'records');
  document.getElementById('tabTurns')?.classList.toggle('hidden', tab !== 'turns');
  document.querySelectorAll('[data-detail-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.detailTab === tab);
  });
  if (tab !== 'turns') maybeStartDetailTour(tab === 'records' ? 'records' : 'detail');
}

/** 按当前页签拉数据，其余页签不跟着查。 */
async function loadActiveDetailTab() {
  if (location.hash === '#records') return loadMemberRecords();
  if (location.hash !== '#turns') return ensureUsagePane();
  const body = document.getElementById('turnUsageBody');
  const summary = document.getElementById('turnUsageSummary');
  const userBody = document.getElementById('turnUserBody');
  body.innerHTML = emptyRow(8, '加载中…');
  userBody.innerHTML = emptyRow(5, '加载中…');
  let records;
  let todayUsers;
  try {
    const data = await api(`/api/members/${encodeURIComponent(memberId)}/turn-usage`);
    records = data.records || [];
    todayUsers = data.todayUsers || [];
  } catch (e) {
    body.innerHTML = emptyRow(8, `加载失败：${e.message || String(e)}`);
    userBody.innerHTML = emptyRow(5, '加载失败');
    throw e;
  }
  const todayTotal = todayUsers.reduce((sum, row) => sum + row.tokens, 0);
  userBody.innerHTML = todayUsers.length
    ? todayUsers
        .map(
          (row) => `<tr>
            <td><a href="/user.html?u=${encodeURIComponent(row.username)}">${escapeHtml(row.operatorLabel || row.username)}</a></td>
            <td>${escapeHtml(tokensOrZero(row.tokens))}</td>
            <td>${escapeHtml((todayTotal ? (row.tokens / todayTotal) * 100 : 0).toFixed(1))}%</td>
            <td>${escapeHtml(String(row.turns))}</td>
            <td>${escapeHtml(formatDateTime(row.lastAt) || '—')}</td>
          </tr>`,
        )
        .join('')
    : emptyRow(5, '今天暂无使用记录');
  const total = records.reduce((sum, row) => sum + row.totalTokens, 0);
  summary.textContent = records.length ? `共 ${formatTokens(total)} Tokens · ${records.length} 轮对话` : '';
  summary.classList.toggle('hidden', !records.length);
  body.innerHTML = records.length
    ? records
        .map(
          (row) => `<tr>
            <td>${escapeHtml(formatDateTime(row.at) || '—')}</td>
            <td><a href="/user.html?u=${encodeURIComponent(row.username)}">${escapeHtml(row.operatorLabel || row.username)}</a></td>
            <td>${escapeHtml(row.hostname || '—')}</td>
            <td>${escapeHtml(row.model)}</td>
            <td>${escapeHtml(tokensOrZero(row.totalTokens))}</td>
            <td>${escapeHtml(tokensOrZero(row.inputTokens))}</td>
            <td>${escapeHtml(tokensOrZero(row.outputTokens))}</td>
            <td>${escapeHtml(tokensOrZero(row.cacheTokens))}</td>
          </tr>`,
        )
        .join('')
    : emptyRow(8, '近 24 小时暂无使用记录');
}

function maybeStartDetailTour(feature) {
  if (!viewer?.guideCompleted) return;
  void maybeStartFeatureTour({
    feature,
    seen: viewer.guideSeen,
    isAdmin: viewerIsAdmin,
    onSeen: (id) => {
      if (!viewer.guideSeen) viewer.guideSeen = [];
      if (!viewer.guideSeen.includes(id)) viewer.guideSeen.push(id);
    },
  });
}

document.querySelectorAll('[data-detail-tab]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.detailTab;
    history.replaceState(null, '', tab === 'usage' ? location.pathname + location.search : `#${tab}`);
    showDetailTab(tab);
    void loadActiveDetailTab().catch((e) => toast(e.message || String(e)));
  });
});
if (location.hash === '#records') {
  showDetailTab('records');
  document.getElementById('tabRecords')?.scrollIntoView({ block: 'start' });
} else if (location.hash === '#turns') {
  showDetailTab('turns');
}

els.deviceBody?.addEventListener('click', async (event) => {
  const btn = event.target.closest('button[data-action="delete-device"]');
  if (!btn || btn.disabled) return;
  const hostname = String(btn.dataset.hostname || '');
  if (
    !confirm(
      `删除「${hostname}」近 24 小时在该账号上的设备记录？\n删除后它不再占设备名额；若该电脑仍在用，下次上报会重新计入。`,
    )
  ) {
    return;
  }
  btn.disabled = true;
  try {
    await api(`/api/members/${encodeURIComponent(memberId)}/devices/${encodeURIComponent(hostname)}`, {
      method: 'DELETE',
    });
    toast('已删除设备记录');
    recordsLoaded = false;
    await loadMemberRecords();
  } catch (e) {
    toast(e.message || String(e));
    btn.disabled = false;
  }
});

/** 用量页签要的账号快照、周期和指定使用人；不含设备/切换记录。 */
async function loadMember() {
  const data = await api(`/api/members/${encodeURIComponent(memberId)}`);
  const kept = recordsLoaded
    ? {
        computerDevices24h: member?.computerDevices24h,
        switchLogs: member?.switchLogs,
        computers24h: member?.computers24h,
        maxComputers24h: member?.maxComputers24h,
        computerNextSlotAt: member?.computerNextSlotAt,
        hookReports24h: member?.hookReports24h,
        ideReports24h: member?.ideReports24h,
      }
    : {};
  member = { ...data.member, ...kept };
  renderMember();
}

/** 用户&切换页签才拉近 24 小时设备和该账号切换日志。 */
let recordsLoaded = false;
async function loadMemberRecords() {
  if (recordsLoaded) return;
  if (els.deviceBody) els.deviceBody.innerHTML = emptyRow(viewerIsAdmin ? 6 : 5, '加载中…');
  if (els.accountSwitchBody) els.accountSwitchBody.innerHTML = emptyRow(4, '加载中…');
  const data = await api(`/api/members/${encodeURIComponent(memberId)}?records=1`);
  member = { ...data.member, usage24h: data.member?.usage24h ?? member?.usage24h };
  recordsLoaded = true;
  renderMember();
}

/**
 * 读本地缓存事件；reset 时可选 forceSync 打官方增量。
 * @param {{ reset?: boolean, forceSync?: boolean }} [opts]
 */
async function loadEvents({ reset = true, forceSync = false } = {}) {
  if (eventsLoading) return;
  const days = Number(els.eventsDays.value || 1);
  const model = String(els.eventsModel?.value || '').trim();
  if (reset) {
    eventsPage = 1;
    eventsCache = [];
    hasNextPage = false;
    eventsTotal = 0;
    eventsTotalTokens = 0;
    els.usageBody.innerHTML = `<tr><td colspan="5" class="muted">正在加载…</td></tr>`;
  }
  eventsLoading = true;
  setBusy(els.btnLoadEvents, true, forceSync ? '同步中…' : '加载中…');
  try {
    const qs = new URLSearchParams({
      days: String(days),
      page: String(eventsPage),
      pageSize: '50',
    });
    if (model) qs.set('model', model);
    if (forceSync) qs.set('sync', '1');
    const data = await api(
      `/api/members/${encodeURIComponent(memberId)}/usage-events?${qs.toString()}`,
    );
    const batch = data.events || [];
    eventsTotal = Number(data.total) || eventsTotal;
    eventsTotalTokens = Number(data.totalTokens) || eventsTotalTokens;
    hasNextPage = Boolean(data.hasNext);
    eventsSyncedAt = data.syncedAt || eventsSyncedAt;
    if (data.syncError && reset && !batch.length) toast(data.syncError);
    if (reset) fillEventsModelOptions(data.models || []);
    if (reset) {
      eventsCache = batch;
      renderEventsTable(eventsCache, { append: false });
    } else {
      eventsCache = eventsCache.concat(batch);
      renderEventsTable(batch, { append: true });
    }
    if (hasNextPage) eventsPage += 1;
    updateEventsMeta();
  } catch (e) {
    if (reset) {
      els.usageBody.innerHTML = `<tr><td colspan="5" class="muted">加载失败：${escapeHtml(e.message || String(e))}</td></tr>`;
    }
    toast(e.message || String(e));
  } finally {
    eventsLoading = false;
    setBusy(els.btnLoadEvents, false);
    updateEventsMeta();
  }
}

function exportCsv() {
  if (!eventsCache.length) {
    toast('请先加载请求明细');
    return;
  }
  const header = ['Date', 'Type', 'Model', 'Tokens', 'Cost'];
  const rows = eventsCache.map((e) => {
    const tokens =
      e.isTokenBasedCall === false && !(e.totalTokens > 0) ? '' : String(e.totalTokens || 0);
    return [
      formatEventDate(e.timestamp),
      e.kindLabel || '',
      e.model || '',
      tokens,
      e.costLabel || '',
    ]
      .map((cell) => `"${String(cell).replaceAll('"', '""')}"`)
      .join(',');
  });
  const csv = [header.join(','), ...rows].join('\n');
  const stamp = new Date().toISOString().slice(0, 10);
  downloadText(`usage-events-${stamp}.csv`, csv, 'text/csv;charset=utf-8');
  toast(`已导出当前已加载的 ${eventsCache.length} 条`);
}

if (!memberId) {
  els.title.textContent = '缺少账号 id';
  els.sub.textContent = '请从列表页点击账号进入';
} else {
  setupEventsInfiniteScroll();
  void api('/api/auth/me')
    .then((me) => {
      viewer = me || null;
      if (me?.role === 'admin') {
        els.btnRefresh?.classList.remove('hidden');
        document.querySelector('[data-detail-tab="turns"]')?.classList.remove('hidden');
        viewerIsAdmin = true;
        if (member) renderUsageRecords(member);
      } else if (location.hash === '#turns') {
        history.replaceState(null, '', location.pathname + location.search);
        showDetailTab('usage');
        void ensureUsagePane().catch((e) => toast(e.message || String(e)));
      }
      if (location.hash !== '#turns') maybeStartDetailTour(location.hash === '#records' ? 'records' : 'detail');
    })
    .catch(() => {});
  loadMember()
    .then(async () => {
      if (location.hash !== '#turns') maybeStartDetailTour(location.hash === '#records' ? 'records' : 'detail');
      await loadActiveDetailTab();
    })
    .catch((e) => toast(e.message || String(e)));
}

/** 用量页签才拉周期明细和请求表；其他页签不跟着重查询。 */
let usageEventsLoaded = false;
async function ensureUsagePane() {
  if (!member) return;
  try {
    // 周订阅「今天」常无 Cursor 事件；默认拉近 30 天才有明细
    const weekly =
      member?.lastSnapshot?.plan?.includedUsagePeriod === 'INCLUDED_USAGE_PERIOD_WEEKLY' ||
      member?.lastSnapshot?.planMeters?.includedUsagePeriod === 'INCLUDED_USAGE_PERIOD_WEEKLY';
    if (weekly && els.eventsDays && Number(els.eventsDays.value) === 1) {
      els.eventsDays.value = '30';
    }
    await applyCycleRangeView();
    // 周期明细盖住请求表时先不拉事件，返回列表再补。
    if (parseCycleRangeFromUrl() || usageEventsLoaded) return;
    usageEventsLoaded = true;
    await loadEvents({ reset: true });
    const syncedMs = Date.parse(eventsSyncedAt || '');
    // 本地已有近 30 分钟内的落库结果时不再打 Cursor，打开详情先出表。
    if (!Number.isFinite(syncedMs) || Date.now() - syncedMs >= 30 * 60 * 1000) {
      await loadEvents({ reset: true, forceSync: true });
    }
  } catch (e) {
    usageEventsLoaded = false;
    throw e;
  }
}

els.btnRefresh?.addEventListener('click', async () => {
  setBusy(els.btnRefresh, true, '刷新中…');
  try {
    await api(`/api/members/${encodeURIComponent(memberId)}/refresh`, {
      method: 'POST',
      body: '{}',
    });
    recordsLoaded = false;
    usageEventsLoaded = false;
    await loadMember();
    await loadActiveDetailTab();
    toast('已刷新');
  } catch (e) {
    toast(e.message || String(e));
  } finally {
    setBusy(els.btnRefresh, false);
  }
});

/** 某订阅周期明细：最终使用率 + 请求/Tokens/金额 + 模型 + 按日。 */
function renderCycleDetail(d) {
  if (!els.cycleDetail) return;
  const t = d.totals;
  const fp = d.finalPercents;
  const pctText = (v) => (v == null ? '—' : `${Number(v).toFixed(1)}%`);
  const meter = (label, v) => {
    const w = v == null ? 0 : Math.min(100, Number(v));
    return `
      <div class="panel-line">
        <div class="panel-line-head">
          <span class="panel-line-label">${escapeHtml(label)}</span>
          <span class="panel-line-value">${pctText(v)}</span>
        </div>
        <div class="panel-track"><div class="panel-fill ${fillClass(v)}" style="width:${w}%"></div></div>
      </div>`;
  };
  const fpNote = !fp
    ? '<p class="muted">没有该周期的使用率记录（看板接入此账号晚于该周期结束）。</p>'
    : fp.current
      ? `<p class="muted">当前周期实时值（${escapeHtml(formatDateTime(fp.closedAt) || '—')}）。</p>`
      : fp.approximate
        ? `<p class="muted">近似值：取重置前一天（${escapeHtml(fp.closedAt || '')}）日终快照，不含重置当天的用量。</p>`
        : `<p class="muted">周期切换前最后一次同步（${escapeHtml(formatDateTime(fp.closedAt) || '—')}）的值。</p>`;
  const stat = (k, v, sub = '') => `
    <div class="prev-stat">
      <span class="k">${escapeHtml(k)}</span>
      <span class="v">${escapeHtml(v)}</span>
      ${sub ? `<span class="s">${escapeHtml(sub)}</span>` : ''}
    </div>`;
  const tok = (n) => (n > 0 ? formatTokens(n) : '0');
  const group = (label, g) => `
    <tr>
      <td>${escapeHtml(label)}</td>
      <td class="num">${g.requests}</td><td class="num">${g.requestShare}%</td>
      <td class="num">${tok(g.totalTokens)}</td><td class="num">${g.tokenShare}%</td>
      <td class="num">${money(g.dollars)}</td><td class="num">${g.dollarShare}%</td>
    </tr>`;
  const modelRows = (d.models || [])
    .map(
      (m) => `
    <tr>
      <td>${escapeHtml(m.model)} <span class="badge ${m.isCursor ? 'ok' : 'muted'}">${m.isCursor ? 'Grok Build' : 'Other'}</span></td>
      <td class="num">${m.requests}</td><td class="num">${m.requestShare}%</td>
      <td class="num">${tok(m.totalTokens)}</td>
      <td class="share-cell"><div class="share-bar"><span style="width:${m.tokenShare}%"></span></div>${m.tokenShare}%</td>
      <td class="num">${tok(m.inputTokens)} / ${tok(m.outputTokens)}</td>
      <td class="num">${tok(m.cacheReadTokens + m.cacheWriteTokens)}</td>
      <td class="num">${money(m.dollars)}</td><td class="num">${m.dollarShare}%</td>
    </tr>`,
    )
    .join('');
  const kindRows = (d.kinds || [])
    .map(
      (k) =>
        `<tr><td>${escapeHtml(k.kind)}</td><td class="num">${k.requests}</td><td class="num">${k.requestShare}%</td><td class="num">${tok(k.totalTokens)}</td><td class="num">${money(k.dollars)}</td></tr>`,
    )
    .join('');
  const sourceBadge =
    d.source === 'stored'
      ? `<span class="badge ok">已落库 · ${escapeHtml(formatDateTime(d.storedAt) || '')}</span>`
      : d.source === 'cursor'
        ? '<span class="badge ok">Grok Build 实时</span>'
        : `<span class="badge warn" title="${escapeHtml(d.fetchError || '')}">本地事件</span>`;
  const kindBadge =
    d.cycleKind === 'weekly'
      ? '<span class="badge ok" title="The X / XAI 周额度窗">周订</span>'
      : d.cycleKind === 'monthly'
        ? '<span class="badge muted" title="普通订阅自然月账单窗">月订</span>'
        : '';
  const title = fp?.current ? '当前订阅周期' : '订阅周期明细';

  els.cycleDetail.innerHTML = `
    <div class="prev-cycle-head">
      <button type="button" class="btn" id="btnBackCycleList">← 返回</button>
      <h3>${escapeHtml(title)}</h3>
      ${kindBadge}
      <span class="muted">${escapeHtml(formatDateTime(d.startIso) || '')} → ${escapeHtml(formatDateTime(d.endIso) || '')}</span>
      ${sourceBadge}
    </div>
    <div class="prev-cycle-grid">
      <div class="prev-card">
        <h4>最终使用率</h4>
        ${meter('Total usage', fp?.total)}
        ${meter('Grok Build Models', fp?.auto)}
        ${meter('Other Models', fp?.api)}
        ${fpNote}
      </div>
      <div class="prev-card">
        <h4>总量</h4>
        <div class="prev-stats">
          ${stat('请求次数', String(t.requests))}
          ${stat('Tokens', tok(t.totalTokens), `输入 ${tok(t.inputTokens)} · 输出 ${tok(t.outputTokens)}`)}
          ${stat('缓存', tok(t.cacheReadTokens + t.cacheWriteTokens), `读 ${tok(t.cacheReadTokens)} · 写 ${tok(t.cacheWriteTokens)}`)}
          ${stat('用量价值', money(t.dollars), '含套餐内估值（Pro 常有）')}
          ${stat('按量花费', money(t.billedDollars), '仅 USAGE_BASED；未超套餐多为 $0')}
        </div>
      </div>
    </div>
    <div class="prev-card">
      <h4>Grok Build Models / Other Models（按事件统计）</h4>
      <div class="table-wrap"><table class="data-table">
        <thead><tr><th>分组</th><th>请求</th><th>占比</th><th>Tokens</th><th>占比</th><th>价值</th><th>占比</th></tr></thead>
        <tbody>${group('Grok Build Models', d.groups.cursor)}${group('Other Models', d.groups.other)}</tbody>
      </table></div>
    </div>
    <div class="prev-card">
      <h4>按模型（${(d.models || []).length} 个，按 Tokens 排序）</h4>
      <div class="table-wrap"><table class="data-table">
        <thead><tr><th>模型</th><th>请求</th><th>占比</th><th>Tokens</th><th>Tokens 占比</th><th>输入 / 输出</th><th>缓存</th><th>价值</th><th>占比</th></tr></thead>
        <tbody>${modelRows || '<tr><td colspan="9" class="muted">该周期没有用量事件</td></tr>'}</tbody>
      </table></div>
    </div>
    <div class="charts">
      <article class="chart-card"><h3>每日请求次数</h3><div id="prevChartRequests" class="chart-box"></div></article>
      <article class="chart-card"><h3>每日 Tokens</h3><div id="prevChartTokens" class="chart-box"></div></article>
    </div>
    <div class="prev-card">
      <h4>按计费类型</h4>
      <div class="table-wrap"><table class="data-table">
        <thead><tr><th>类型</th><th>请求</th><th>占比</th><th>Tokens</th><th>价值</th></tr></thead>
        <tbody>${kindRows || '<tr><td colspan="5" class="muted">—</td></tr>'}</tbody>
      </table></div>
    </div>
  `;
  renderBarChart(
    document.getElementById('prevChartRequests'),
    (d.daily || []).map((x) => ({ label: x.date, value: x.requests })),
    '#a78bfa',
  );
  renderBarChart(
    document.getElementById('prevChartTokens'),
    (d.daily || []).map((x) => ({ label: x.date, value: x.tokens })),
    '#4daafc',
    (v) => (v <= 0 ? '0' : formatTokens(v)),
  );
  document.getElementById('btnBackCycleList')?.addEventListener('click', () => {
    history.pushState(null, '', cycleRangeHref(null, null));
    void applyCycleRangeView().then(() => ensureUsagePane().catch((e) => toast(e.message || String(e))));
  });
}

/** @param {string | null} from @param {string | null} to */
function cycleRangeHref(from, to) {
  const p = new URLSearchParams(location.search);
  p.delete('cycle');
  if (from && to) {
    p.set('from', from);
    p.set('to', to);
  } else {
    p.delete('from');
    p.delete('to');
  }
  return `${location.pathname}?${p}`;
}

/** 解析 URL 上的周期窗；兼容旧 ?cycle=prev → 上个周期窗。 */
function parseCycleRangeFromUrl() {
  const p = new URLSearchParams(location.search);
  const from = p.get('from');
  const to = p.get('to');
  if (from && to && Number.isFinite(Date.parse(from)) && Number.isFinite(Date.parse(to))) {
    return { from, to };
  }
  if (p.get('cycle') === 'prev' && member?.lastSnapshot) {
    const endMs = Date.parse(member.lastSnapshot.window?.startIso || '');
    if (!Number.isFinite(endMs)) return null;
    const weekly =
      member.lastSnapshot?.plan?.includedUsagePeriod === 'INCLUDED_USAGE_PERIOD_WEEKLY' ||
      member.lastSnapshot?.planMeters?.includedUsagePeriod === 'INCLUDED_USAGE_PERIOD_WEEKLY';
    const startMs = weekly
      ? endMs - 7 * 86400000
      : (() => {
          const d = new Date(endMs);
          d.setUTCMonth(d.getUTCMonth() - 1);
          return d.getTime();
        })();
    return { from: new Date(startMs).toISOString(), to: new Date(endMs).toISOString() };
  }
  return null;
}

/** @type {string} */
let cycleDetailKey = '';

async function applyCycleRangeView() {
  const range = parseCycleRangeFromUrl();
  selectedCycleFrom = range?.from || null;
  const showing = Boolean(range);
  els.currentCycleView?.classList.toggle('hidden', showing);
  els.cycleDetail?.classList.toggle('hidden', !showing);
  if (member) renderCycleUsageTable();
  if (!showing) {
    cycleDetailKey = '';
    if (els.cycleDetail) {
      els.cycleDetail.dataset.loaded = '0';
      els.cycleDetail.innerHTML = '';
    }
    return;
  }
  if (!els.cycleDetail || !memberId) return;
  const key = `${range.from}|${range.to}`;
  if (key === cycleDetailKey && els.cycleDetail.dataset.loaded === '1') return;
  cycleDetailKey = key;
  els.cycleDetail.dataset.loaded = '0';
  els.cycleDetail.innerHTML = '<p class="muted">正在加载该周期明细…</p>';
  try {
    const q = `start=${encodeURIComponent(range.from)}&end=${encodeURIComponent(range.to)}`;
    const data = await api(`/api/members/${encodeURIComponent(memberId)}/cycle-range?${q}`);
    renderCycleDetail(data);
    els.cycleDetail.dataset.loaded = '1';
    els.cycleDetail.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) {
    els.cycleDetail.innerHTML = `<p class="muted">加载失败：${escapeHtml(e.message || String(e))}</p>`;
  }
}

window.addEventListener('popstate', () => {
  void applyCycleRangeView().then(() => {
    if (location.hash !== '#records' && location.hash !== '#turns' && !parseCycleRangeFromUrl()) {
      void ensureUsagePane().catch((e) => toast(e.message || String(e)));
    }
  });
});

els.btnLoadEvents?.addEventListener('click', () => loadEvents({ reset: true, forceSync: true }));
els.eventsDays?.addEventListener('change', () => loadEvents({ reset: true }));
els.eventsModel?.addEventListener('change', () => loadEvents({ reset: true }));
els.btnExportCsv?.addEventListener('click', () => exportCsv());

els.btnUserRules?.addEventListener('click', async () => {
  setBusy(els.btnUserRules, true, '拉取中…');
  try {
    const rules = await fetchUserRules(memberId);
    if (!rules.length) return toast('该账号没有配置用户规则');
    downloadUserRules(rules, member?.email || member?.displayName || memberId);
    toast(`已导出 ${rules.length} 条用户规则`);
  } catch (e) {
    toast(e.message || String(e));
  } finally {
    setBusy(els.btnUserRules, false);
  }
});
