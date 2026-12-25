/**
 * IDE / Hook 上报统计：按日次数、按时段频率，并把不该为 0 的空档标成异常。
 * Hook 以 plugin_build=cursor-hook 区分，其余完整上报算 IDE 备份。
 */

import { localDayKey } from './cursor-api.js';

/** 与账号设备统计同一口径。 */
export const HOOK_PLUGIN_BUILD = 'cursor-hook';
/** 上报日志目前只留约一周，报表窗口跟它对齐。 */
export const PRESENCE_REPORT_DAYS = 7;
/** 工作日 Hook 通常从 9 点开始；更早的 Hook 为 0 不算异常。 */
const WORK_HOUR_START = 9;
const WORK_HOUR_END = 18;

/** @param {any} row */
function isHookReport(row) {
  return String(row?.pluginBuild || '') === HOOK_PLUGIN_BUILD;
}

/** @param {string} date */
function emptyDay(date) {
  return {
    date,
    ide: 0,
    hook: 0,
    ideFail: 0,
    hookFail: 0,
    users: new Set(),
    hosts: new Set(),
  };
}

/** @param {number} hour */
function emptyHour(hour) {
  return { hour, label: String(hour).padStart(2, '0'), ide: 0, hook: 0 };
}

/** @param {string} username */
function emptyUser(username) {
  return {
    username,
    todayIde: 0,
    todayHook: 0,
    windowIde: 0,
    windowHook: 0,
    lastAt: null,
    lastIdeAt: null,
    lastHookAt: null,
    hosts: new Set(),
  };
}

/**
 * 含今天在内的近 N 个本地日历日。
 * @param {number} nowMs
 * @param {number} days
 */
function dayKeysEnding(nowMs, days) {
  const start = new Date(nowMs);
  start.setHours(0, 0, 0, 0);
  const keys = [];
  for (let i = days - 1; i >= 0; i--) {
    keys.push(localDayKey(new Date(start.getFullYear(), start.getMonth(), start.getDate() - i).getTime()));
  }
  return keys;
}

/** @param {string} dayKey */
function isWeekday(dayKey) {
  const [y, m, d] = String(dayKey).split('-').map(Number);
  const w = new Date(y, m - 1, d).getDay();
  return w >= 1 && w <= 5;
}

/** @param {number} hour */
function isWorkHour(hour) {
  return hour >= WORK_HOUR_START && hour <= WORK_HOUR_END;
}

/**
 * @param {number} n
 * @param {number} days
 */
function perDay(n, days) {
  return days > 0 ? Math.round((n / days) * 10) / 10 : 0;
}

/** @param {number} part @param {number} total */
function rate(part, total) {
  return total > 0 ? Math.round((part / total) * 1000) / 10 : null;
}

/**
 * 一边有上报、另一边为 0，或在线却完全没报，都按异常。
 * @param {{ todayIde: number, todayHook: number, windowIde: number, windowHook: number }} row
 * @param {{ online?: boolean } | null} plugin
 */
function channelAnomaly(row, plugin) {
  const today = (row.todayIde || 0) + (row.todayHook || 0);
  const window = (row.windowIde || 0) + (row.windowHook || 0);
  if (plugin?.online && today === 0) return { code: 'online_silent', text: '插件在线但今日上报为 0' };
  if ((row.todayIde || 0) > 0 && (row.todayHook || 0) === 0) {
    return { code: 'hook_missing', text: '今日有 IDE 上报，Hook 为 0' };
  }
  if ((row.todayHook || 0) > 0 && (row.todayIde || 0) === 0) {
    return { code: 'ide_missing', text: '今日有 Hook 上报，IDE 为 0' };
  }
  if (plugin && window === 0) return { code: 'window_silent', text: '近几日上报为 0' };
  return null;
}

/**
 * 把保留期内的上报压成日报：日次数、小时频率、按人/主机，并标出异常 0。
 * @param {Array<Record<string, unknown>>} events
 * @param {{ nowMs?: number, days?: number, retainedMax?: number, plugins?: Record<string, any> }} [opts]
 */
export function buildPresenceReport(events, opts = {}) {
  const nowMs = opts.nowMs ?? Date.now();
  const days = Math.max(1, Number(opts.days) || PRESENCE_REPORT_DAYS);
  const retainedMax = Number(opts.retainedMax) || 0;
  const plugins = opts.plugins && typeof opts.plugins === 'object' ? opts.plugins : {};
  const dayKeys = dayKeysEnding(nowMs, days);
  const todayKey = dayKeys[dayKeys.length - 1];
  const yesterdayKey = dayKeys[dayKeys.length - 2] || '';
  const windowStart = new Date(nowMs);
  windowStart.setHours(0, 0, 0, 0);
  windowStart.setDate(windowStart.getDate() - (days - 1));
  const windowStartMs = windowStart.getTime();
  const nowHour = new Date(nowMs).getHours();
  const nowMin = new Date(nowMs).getMinutes();
  // IDE 约 10 分钟一次，当前小时未满 10 分钟时 0 还不能判异常
  const hourReady = (hour) => hour < nowHour || (hour === nowHour && nowMin >= 10);

  const dailyMap = new Map(dayKeys.map((date) => [date, emptyDay(date)]));
  const hourly = Array.from({ length: 24 }, (_, hour) => emptyHour(hour));
  const todayHourly = Array.from({ length: 24 }, (_, hour) => emptyHour(hour));
  /** @type {Map<string, ReturnType<typeof emptyUser>>} */
  const users = new Map();
  /** @type {Map<string, { hostname: string, username: string, todayIde: number, todayHook: number, windowIde: number, windowHook: number, lastAt: string | null }>} */
  const hosts = new Map();

  let oldestMs = Infinity;
  let newestMs = 0;
  let retained = 0;
  let windowOk = 0;
  let windowFail = 0;
  let todayOk = 0;
  let todayFail = 0;

  for (const row of Array.isArray(events) ? events : []) {
    const at = Date.parse(String(row?.createdAt || ''));
    if (!Number.isFinite(at)) continue;
    retained += 1;
    if (at < oldestMs) oldestMs = at;
    if (at > newestMs) newestMs = at;
    if (at < windowStartMs || at > nowMs) continue;

    const date = localDayKey(at);
    const day = dailyMap.get(date);
    if (!day) continue;
    const hour = new Date(at).getHours();
    const hook = isHookReport(row);
    const fail = row?.ok === false;
    const iso = new Date(at).toISOString();
    if (fail) windowFail += 1;
    else windowOk += 1;
    if (date === todayKey) {
      if (fail) todayFail += 1;
      else todayOk += 1;
    }

    if (hook) {
      day.hook += 1;
      if (fail) day.hookFail += 1;
      hourly[hour].hook += 1;
      if (date === todayKey) todayHourly[hour].hook += 1;
    } else {
      day.ide += 1;
      if (fail) day.ideFail += 1;
      hourly[hour].ide += 1;
      if (date === todayKey) todayHourly[hour].ide += 1;
    }

    const username = String(row?.operatorUsername || '').trim() || '（未知）';
    const userKey = username.toLowerCase();
    let user = users.get(userKey);
    if (!user) {
      user = emptyUser(username);
      users.set(userKey, user);
    }
    if (hook) {
      user.windowHook += 1;
      if (date === todayKey) user.todayHook += 1;
      if (!user.lastHookAt || iso > user.lastHookAt) user.lastHookAt = iso;
    } else {
      user.windowIde += 1;
      if (date === todayKey) user.todayIde += 1;
      if (!user.lastIdeAt || iso > user.lastIdeAt) user.lastIdeAt = iso;
    }
    if (!user.lastAt || iso > user.lastAt) user.lastAt = iso;
    day.users.add(userKey);

    const hostname = String(row?.hostname || '').trim();
    if (hostname) {
      const hostKey = hostname.toLowerCase();
      day.hosts.add(hostKey);
      user.hosts.add(hostKey);
      let host = hosts.get(hostKey);
      if (!host) {
        host = {
          hostname,
          username,
          todayIde: 0,
          todayHook: 0,
          windowIde: 0,
          windowHook: 0,
          lastAt: null,
        };
        hosts.set(hostKey, host);
      }
      host.username = username;
      if (hook) {
        host.windowHook += 1;
        if (date === todayKey) host.todayHook += 1;
      } else {
        host.windowIde += 1;
        if (date === todayKey) host.todayIde += 1;
      }
      if (!host.lastAt || iso > host.lastAt) host.lastAt = iso;
    }
  }

  for (const [username, plugin] of Object.entries(plugins)) {
    const key = String(username || '').trim().toLowerCase();
    if (!key || users.has(key)) continue;
    const user = emptyUser(String(username).trim());
    if (plugin?.hostname) user.hosts.add(String(plugin.hostname).toLowerCase());
    users.set(key, user);
  }

  const oldestAt = Number.isFinite(oldestMs) ? new Date(oldestMs).toISOString() : null;
  const newestAt = newestMs ? new Date(newestMs).toISOString() : null;
  const oldestDay = oldestAt ? localDayKey(Date.parse(oldestAt)) : '';
  // 满额且最早一条仍落在窗口内，说明更早的日子已被裁掉
  const truncated = Boolean(retainedMax && retained >= retainedMax && oldestMs > windowStartMs);

  const daily = dayKeys.map((date) => {
    const day = dailyMap.get(date);
    const total = day.ide + day.hook;
    const covered = !oldestDay || date >= oldestDay;
    return {
      date,
      ide: day.ide,
      hook: day.hook,
      ideFail: day.ideFail,
      hookFail: day.hookFail,
      userCount: day.users.size,
      hostCount: day.hosts.size,
      okRate: rate(total - day.ideFail - day.hookFail, total),
      zeroAnomaly: Boolean(covered && isWeekday(date) && total === 0),
      hookZeroAnomaly: Boolean(covered && isWeekday(date) && day.ide > 0 && day.hook === 0),
      ideZeroAnomaly: Boolean(covered && isWeekday(date) && day.hook > 0 && day.ide === 0),
    };
  });

  const today = daily.find((d) => d.date === todayKey) || daily[daily.length - 1];
  const yesterday = daily.find((d) => d.date === yesterdayKey) || {
    ide: 0,
    hook: 0,
    ideFail: 0,
    hookFail: 0,
  };
  const windowIde = daily.reduce((s, d) => s + d.ide, 0);
  const windowHook = daily.reduce((s, d) => s + d.hook, 0);
  let peakHour = 0;
  let peakCount = -1;
  for (const row of hourly) {
    const n = row.ide + row.hook;
    if (n > peakCount) {
      peakCount = n;
      peakHour = row.hour;
    }
  }

  const todayWeekday = isWeekday(todayKey);
  const flaggedTodayHourly = todayHourly.map((row) => {
    const ready = todayWeekday && isWorkHour(row.hour) && hourReady(row.hour);
    return {
      ...row,
      ideZeroAnomaly: Boolean(ready && row.ide === 0),
      hookZeroAnomaly: Boolean(ready && row.ide > 0 && row.hook === 0),
    };
  });

  const userRows = [...users.values()].map((user) => {
    const plugin = plugins[user.username] || plugins[user.username.toLowerCase()] || null;
    const pluginView =
      plugin ||
      Object.entries(plugins).find(([name]) => name.toLowerCase() === user.username.toLowerCase())?.[1] ||
      null;
    const anomaly = channelAnomaly(user, pluginView);
    return {
      username: user.username,
      todayIde: user.todayIde,
      todayHook: user.todayHook,
      windowIde: user.windowIde,
      windowHook: user.windowHook,
      lastAt: user.lastAt,
      lastIdeAt: user.lastIdeAt,
      lastHookAt: user.lastHookAt,
      hostCount: user.hosts.size,
      online: Boolean(pluginView?.online),
      hookVerify: pluginView?.hookVerify || null,
      anomaly: anomaly?.code || null,
      anomalyText: anomaly?.text || null,
    };
  });

  const hostRows = [...hosts.values()].map((host) => {
    const plugin =
      Object.values(plugins).find(
        (p) => String(p?.hostname || '').toLowerCase() === host.hostname.toLowerCase(),
      ) || null;
    const anomaly = channelAnomaly(host, plugin);
    return {
      ...host,
      online: Boolean(plugin?.online),
      hookVerify: plugin?.hookVerify || null,
      anomaly: anomaly?.code || null,
      anomalyText: anomaly?.text || null,
    };
  });

  const anomalies = [
    ...userRows
      .filter((row) => row.anomaly)
      .map((row) => ({
        scope: 'user',
        username: row.username,
        hostname: null,
        code: row.anomaly,
        text: row.anomalyText,
      })),
    ...daily
      .filter((row) => row.zeroAnomaly || row.hookZeroAnomaly || row.ideZeroAnomaly)
      .map((row) => ({
        scope: 'day',
        username: null,
        hostname: null,
        date: row.date,
        code: row.zeroAnomaly ? 'day_silent' : row.hookZeroAnomaly ? 'hook_missing' : 'ide_missing',
        text: row.zeroAnomaly
          ? `${row.date} 工作日上报为 0`
          : row.hookZeroAnomaly
            ? `${row.date} 有 IDE 上报，Hook 为 0`
            : `${row.date} 有 Hook 上报，IDE 为 0`,
      })),
    ...flaggedTodayHourly
      .filter((row) => row.ideZeroAnomaly || row.hookZeroAnomaly)
      .map((row) => ({
        scope: 'hour',
        username: null,
        hostname: null,
        hour: row.hour,
        code: row.ideZeroAnomaly ? 'ide_missing' : 'hook_missing',
        text: row.ideZeroAnomaly
          ? `今日 ${row.label}:00 IDE 上报为 0`
          : `今日 ${row.label}:00 有 IDE 上报，Hook 为 0`,
      })),
  ];

  const todayUsers = userRows.filter((u) => u.todayIde + u.todayHook > 0);
  const hookMissingUsers = userRows.filter((u) => u.anomaly === 'hook_missing').length;
  const ideMissingUsers = userRows.filter((u) => u.anomaly === 'ide_missing').length;

  return {
    days,
    retained,
    retainedMax: retainedMax || null,
    truncated,
    oldestAt,
    newestAt,
    today: {
      ide: today.ide,
      hook: today.hook,
      ideFail: today.ideFail,
      hookFail: today.hookFail,
      userCount: today.userCount,
      hostCount: today.hostCount,
      okRate: rate(todayOk, todayOk + todayFail),
    },
    yesterday: {
      ide: yesterday.ide,
      hook: yesterday.hook,
      ideFail: yesterday.ideFail,
      hookFail: yesterday.hookFail,
    },
    window: {
      ide: windowIde,
      hook: windowHook,
      idePerDay: perDay(windowIde, days),
      hookPerDay: perDay(windowHook, days),
      okRate: rate(windowOk, windowOk + windowFail),
    },
    peakHour: peakCount > 0 ? peakHour : null,
    anomalyCount: anomalies.length,
    hookMissingUsers,
    ideMissingUsers,
    activeUsersToday: todayUsers.length,
    daily,
    hourly: hourly.map((row) => ({
      ...row,
      idePerDay: perDay(row.ide, days),
      hookPerDay: perDay(row.hook, days),
    })),
    todayHourly: flaggedTodayHourly,
    users: userRows.sort((a, b) => {
      if (Boolean(b.anomaly) !== Boolean(a.anomaly)) return a.anomaly ? -1 : 1;
      const tb = b.windowIde + b.windowHook - (a.windowIde + a.windowHook);
      if (tb) return tb;
      return a.username.localeCompare(b.username, 'zh');
    }),
    hosts: hostRows.sort((a, b) => {
      if (Boolean(b.anomaly) !== Boolean(a.anomaly)) return a.anomaly ? -1 : 1;
      return String(a.hostname).localeCompare(String(b.hostname), 'zh');
    }),
    anomalies,
  };
}
