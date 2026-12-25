/**
 * 功能页首次引导：聚光灯对准真实控件，卡片里用动画示意怎么用。
 */

import { api } from './shared.js';

/** @typedef {{ target: string, title: string, text: string, demo: string }} GuideStep */

const DEMOS = {
  meters: `
    <div class="guide-demo guide-demo--meters" aria-hidden="true">
      <span class="guide-meter"><i style="--w:78%"></i></span>
      <span class="guide-meter"><i style="--w:46%"></i></span>
      <span class="guide-meter"><i style="--w:22%"></i></span>
    </div>`,
  filter: `
    <div class="guide-demo guide-demo--filter" aria-hidden="true">
      <span>全部</span><span class="is-hot">超速</span><span>临期</span><span>票据</span>
    </div>`,
  use: `
    <div class="guide-demo guide-demo--use" aria-hidden="true">
      <div class="guide-mini-card">
        <b>账号 A</b>
        <span class="guide-meter"><i style="--w:64%"></i></span>
        <em>使用</em>
      </div>
      <span class="guide-cursor"></span>
    </div>`,
  plugin: `
    <div class="guide-demo guide-demo--plugin" aria-hidden="true">
      <span class="guide-plug"></span>
      <span class="guide-pulse"></span>
      <b>IDE 上报</b>
    </div>`,
  calendar: `
    <div class="guide-demo guide-demo--calendar" aria-hidden="true">
      <i></i><i></i><i class="soon"></i><i></i><i class="hot"></i><i></i><i></i>
      <i></i><i class="soon"></i><i></i><i></i><i></i><i class="hot"></i><i></i>
    </div>`,
  logs: `
    <div class="guide-demo guide-demo--logs" aria-hidden="true">
      <span></span><span></span><span></span>
    </div>`,
  chart: `
    <div class="guide-demo guide-demo--chart" aria-hidden="true">
      <i style="--h:42%"></i><i style="--h:70%"></i><i style="--h:55%"></i>
      <i style="--h:88%"></i><i style="--h:36%"></i><i style="--h:64%"></i>
    </div>`,
  people: `
    <div class="guide-demo guide-demo--people" aria-hidden="true">
      <span>张<i></i></span><span>李<i></i></span><span class="off">王</span>
    </div>`,
  cycle: `
    <div class="guide-demo guide-demo--cycle" aria-hidden="true">
      <span>本周期 <b>62%</b></span>
      <span>上周期 <b>91%</b></span>
    </div>`,
  events: `
    <div class="guide-demo guide-demo--events" aria-hidden="true">
      <span>模型 · tokens</span><span>模型 · tokens</span><span>模型 · tokens</span>
    </div>`,
  devices: `
    <div class="guide-demo guide-demo--devices" aria-hidden="true">
      <span></span><span></span><span class="wait"></span>
    </div>`,
  env: `
    <div class="guide-demo guide-demo--env" aria-hidden="true">
      <code>AUTO_REFRESH_SEC=300</code>
      <code>SWITCH_APPROVAL=true</code>
    </div>`,
  help: `
    <div class="guide-demo guide-demo--help" aria-hidden="true">
      <span>1</span><span>2</span><span>3</span>
    </div>`,
};

/**
 * @param {boolean} isAdmin
 * @returns {Record<string, GuideStep[]>}
 */
function catalog(isAdmin) {
  return {
    accounts: [
      {
        target: '#statusFilter',
        title: '先按状态找号',
        text: '超速、临期、异常、票据分开看。点一个标签，列表只留这类账号。',
        demo: 'filter',
      },
      {
        target: '#memberList .account',
        title: '卡片上直接使用',
        text: '进度条是剩余额度。点「使用」会切到本机 Grok Build；不能用时会说明原因。',
        demo: 'use',
      },
      {
        target: '#btnSwitchRecommended',
        title: '不知道用哪个就点推荐',
        text: '「推荐使用」按当前消耗速度挑剩余最多的号。用完可「恢复本机账号」。',
        demo: 'meters',
      },
      {
        target: '#btnInstallExtension',
        title: '插件让看板认出你',
        text: '右上角安装 Reporter。Grok Build 保持 IDE 打开，使用人才能对上你。',
        demo: 'plugin',
      },
    ],
    calendar: [
      {
        target: '#calGrid',
        title: '哪天到期一眼看到',
        text: '只画付费账号的账期。绿标是开始，红标是结束；结束越近颜色越暖。可勾选开始、结束筛选。点名字进详情。',
        demo: 'calendar',
      },
    ],
    logs: [
      {
        target: '#switchLogTable',
        title: '谁切到了哪个号',
        text: '切换日志记下时间、操作者和目标账号。「切换后新增」是这次用掉的用量。',
        demo: 'logs',
      },
      ...(isAdmin
        ? [
            {
              target: '.logs-nav',
              title: '管理员还能看更多日志',
              text: '上报、Hook 检查、插件升级、刷新、登录都在左侧切换。普通用户只看到切换记录。',
              demo: 'filter',
            },
          ]
        : []),
    ],
    reports: [
      {
        target: '#reportKpis',
        title: '团队用量先看这排数字',
        text: '当前概览汇总今日花费、Tokens 和请求。点下面的图可以下钻到账号。',
        demo: 'chart',
      },
      {
        target: '.reports-nav',
        title: '上个周期单独一页',
        text: '周订看上一周额度窗，月订看上一自然月。不要和当前周期直接比。',
        demo: 'cycle',
      },
    ],
    users: [
      {
        target: '#userTable',
        title: '人、插件、正在用的号',
        text: '别名会显示在席位上。插件「在线」表示 IDE 还在心跳；点用户名进人员详情。',
        demo: 'people',
      },
      {
        target: '#btnAddUser',
        title: '新人从这里开户',
        text: '管理员直接添加，或等人在登录页申请后再批准。首次登录会要求改密。',
        demo: 'plugin',
      },
    ],
    help: [
      {
        target: '.help-steps',
        title: '完整说明在这里',
        text: '权限、一键使用、票据和刷新规则都写在这页。每个功能第一次打开时，还会再弹出对应引导。',
        demo: 'help',
      },
      {
        target: '#btnRestartGuide',
        title: '想再看一遍就点这里',
        text: '会重新打开装插件引导，并让各功能的首次提示再出现一次。',
        demo: 'help',
      },
    ],
    settings: [
      {
        target: '#settingsEnvText',
        title: '改配置立刻生效',
        text: '这里就是服务器上的 .env。保存后热重载；存储驱动和监听地址仍要重启进程。',
        demo: 'env',
      },
    ],
    detail: [
      {
        target: '#detailMeters',
        title: '这个号现在用了多少',
        text: '三条额度、重置时间和花费都在顶部。下面的图是近 30 天走势。',
        demo: 'meters',
      },
      {
        target: '#cycleUsageTable',
        title: '点一行看历史周期',
        text: '各订阅周期列在表里。点进去能看该段的模型、花费和请求。',
        demo: 'cycle',
      },
      {
        target: '#usageTable',
        title: '逐次请求可以往下翻',
        text: 'Usage events 按时间列出模型和 tokens。可改天数、筛模型，或导出 CSV。',
        demo: 'events',
      },
    ],
    records: [
      {
        target: '#deviceBody',
        title: '24 小时内上过哪些设备',
        text: 'Grok Build 限制同时登录的设备数。这里只展示，不拦截使用。',
        demo: 'devices',
      },
      {
        target: '#accountSwitchBody',
        title: '这个号被谁切走过',
        text: '切换记录按时间排列。切到「用量」页签可回到图表。',
        demo: 'logs',
      },
    ],
    person: [
      {
        target: '#personAccounts',
        title: '这个人现在坐在哪个号上',
        text: '席位来自插件上报和切换。管理员可以把人移出，但不会收回 Grok Build 登录。',
        demo: 'people',
      },
      {
        target: '#personSwitchBody',
        title: '他最近切过哪些号',
        text: '切换记录能对上账号和主机。点账号名进入该号详情。',
        demo: 'logs',
      },
    ],
  };
}

let activeFeature = '';
let stepIndex = 0;
/** @type {GuideStep[]} */
let activeSteps = [];
/** @type {((feature: string) => void) | null} */
let seenHandler = null;
let inlineRoot = null;
let starting = false;

function ensureRoot() {
  let root = document.getElementById('featureGuide');
  if (root) return root;
  root = document.createElement('div');
  root.id = 'featureGuide';
  root.className = 'feature-guide hidden';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.innerHTML = `
    <div class="feature-guide-spot" id="featureGuideSpot"></div>
    <div class="feature-guide-card" id="featureGuideCard">
      <p class="feature-guide-kicker" id="featureGuideKicker"></p>
      <h3 id="featureGuideTitle"></h3>
      <div class="feature-guide-demo" id="featureGuideDemo"></div>
      <p class="feature-guide-copy" id="featureGuideCopy"></p>
      <div class="feature-guide-dots" id="featureGuideDots" aria-hidden="true"></div>
      <footer class="feature-guide-actions">
        <button type="button" class="btn-link-inline" id="featureGuideSkip">跳过</button>
        <div>
          <button type="button" class="btn" id="featureGuidePrev">上一步</button>
          <button type="button" class="btn primary" id="featureGuideNext">下一步</button>
        </div>
      </footer>
    </div>`;
  document.body.appendChild(root);
  root.querySelector('#featureGuideSkip')?.addEventListener('click', () => void finishTour());
  root.querySelector('#featureGuidePrev')?.addEventListener('click', () => move(-1));
  root.querySelector('#featureGuideNext')?.addEventListener('click', () => {
    if (stepIndex >= activeSteps.length - 1) void finishTour();
    else move(1);
  });
  window.addEventListener('resize', () => {
    if (activeFeature) placeTour();
  });
  window.addEventListener(
    'scroll',
    () => {
      if (activeFeature) placeTour();
    },
    true,
  );
  document.addEventListener('keydown', (event) => {
    if (!activeFeature) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      void finishTour();
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      if (stepIndex >= activeSteps.length - 1) void finishTour();
      else move(1);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      move(-1);
    }
  });
  return root;
}

/** @param {Element | null} el */
function isVisible(el) {
  if (!el) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 1 && rect.height > 1;
}

function currentTarget() {
  const step = activeSteps[stepIndex];
  return step ? document.querySelector(step.target) : null;
}

function placeTour() {
  const root = document.getElementById('featureGuide');
  const spot = document.getElementById('featureGuideSpot');
  const card = document.getElementById('featureGuideCard');
  const target = currentTarget();
  if (!root || !spot || !card || !target) return;
  target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const rect = target.getBoundingClientRect();
  const pad = 8;
  spot.style.top = `${Math.max(8, rect.top - pad)}px`;
  spot.style.left = `${Math.max(8, rect.left - pad)}px`;
  spot.style.width = `${Math.min(window.innerWidth - 16, rect.width + pad * 2)}px`;
  spot.style.height = `${Math.min(window.innerHeight - 16, rect.height + pad * 2)}px`;

  const cardW = Math.min(360, window.innerWidth - 24);
  card.style.width = `${cardW}px`;
  const below = rect.bottom + 16;
  const cardH = card.offsetHeight || 280;
  const top = below + cardH < window.innerHeight - 12 ? below : Math.max(12, rect.top - cardH - 16);
  let left = rect.left;
  if (left + cardW > window.innerWidth - 12) left = window.innerWidth - cardW - 12;
  if (left < 12) left = 12;
  card.style.top = `${top}px`;
  card.style.left = `${left}px`;
}

function renderTour() {
  const step = activeSteps[stepIndex];
  if (!step) return;
  const kicker = document.getElementById('featureGuideKicker');
  const title = document.getElementById('featureGuideTitle');
  const copy = document.getElementById('featureGuideCopy');
  const demo = document.getElementById('featureGuideDemo');
  const dots = document.getElementById('featureGuideDots');
  const prev = document.getElementById('featureGuidePrev');
  const next = document.getElementById('featureGuideNext');
  if (kicker) kicker.textContent = `第一次打开 · ${stepIndex + 1} / ${activeSteps.length}`;
  if (title) title.textContent = step.title;
  if (copy) copy.textContent = step.text;
  if (demo) demo.innerHTML = DEMOS[step.demo] || DEMOS.help;
  if (dots) {
    dots.innerHTML = activeSteps
      .map((_, i) => `<span class="${i === stepIndex ? 'active' : ''}"></span>`)
      .join('');
  }
  if (prev) prev.disabled = stepIndex === 0;
  if (next) next.textContent = stepIndex === activeSteps.length - 1 ? '知道了' : '下一步';
  placeTour();
  next?.focus();
}

/** @param {number} delta */
function move(delta) {
  const next = stepIndex + delta;
  if (next < 0 || next >= activeSteps.length) return;
  stepIndex = next;
  renderTour();
}

async function finishTour() {
  const feature = activeFeature;
  const root = document.getElementById('featureGuide');
  activeFeature = '';
  activeSteps = [];
  inlineRoot?.classList.remove('feature-guide-inline-host');
  inlineRoot = null;
  if (root && root.parentElement !== document.body) document.body.appendChild(root);
  root?.classList.add('hidden');
  root?.classList.remove('feature-guide--inline');
  document.body.classList.remove('feature-guide-open');
  if (!feature) return;
  try {
    await api('/api/auth/guide-seen', {
      method: 'POST',
      body: JSON.stringify({ feature }),
    });
    seenHandler?.(feature);
  } catch {
    /* 写失败时下次进入再提示，避免卡在遮罩里 */
  }
}

/**
 * 目标还没画出来时稍等再试，避免空列表或异步报表把引导直接跳过。
 * @param {GuideStep[]} steps
 * @param {number} tries
 */
function waitForSteps(steps, tries = 0) {
  const ready = steps.filter((step) => isVisible(document.querySelector(step.target)));
  // 缺数据的目标可能一直没有高度；已有可讲的步骤就不必空等满 2 秒。
  if (ready.length === steps.length || tries >= 16 || (ready.length && tries >= 2)) {
    return Promise.resolve(ready);
  }
  return new Promise((resolve) => {
    setTimeout(() => resolve(waitForSteps(steps, tries + 1)), 150);
  });
}

/**
 * 某人第一次进入该功能时弹出引导；已看过或被改密/门禁挡住则跳过。
 * @param {{
 *   feature: string,
 *   seen?: string[],
 *   blocked?: boolean,
 *   isAdmin?: boolean,
 *   inlineRoot?: HTMLElement | null,
 *   onSeen?: (feature: string) => void,
 * }} opts
 */
export async function maybeStartFeatureTour(opts) {
  const feature = String(opts.feature || '');
  if (!feature || opts.blocked || activeFeature || starting) return;
  if ((opts.seen || []).includes(feature)) return;
  const steps = catalog(Boolean(opts.isAdmin))[feature];
  if (!steps?.length) return;
  starting = true;
  const ready = await waitForSteps(steps);
  starting = false;
  if (!ready.length || activeFeature || (opts.seen || []).includes(feature)) return;
  const rootEl = ensureRoot();
  (opts.inlineRoot || document.body).appendChild(rootEl);
  activeFeature = feature;
  activeSteps = ready;
  stepIndex = 0;
  seenHandler = opts.onSeen || null;
  inlineRoot = opts.inlineRoot || null;
  const root = document.getElementById('featureGuide');
  root?.classList.remove('hidden');
  root?.classList.toggle('feature-guide--inline', Boolean(inlineRoot));
  document.body.classList.add('feature-guide-open');
  inlineRoot?.classList.add('feature-guide-inline-host');
  renderTour();
}

/** 重新打开引导时清掉已看记录，下次进入各功能会再提示。 */
export async function resetFeatureTours() {
  await api('/api/auth/guide-seen', { method: 'POST', body: JSON.stringify({ reset: true }) });
}

export function featureTourOpen() {
  return Boolean(activeFeature);
}
