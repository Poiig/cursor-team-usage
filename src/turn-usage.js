/**
 * Hook 上报的个人每轮对话用量。
 * 官方用量事件只分到账号，多人共用一个号时要靠这份数据看出各人用了多少。
 */

import {
  findMemberByUserId,
  getAllMembersInternal,
  insertTurnUsage,
  listTurnUsage,
  listTurnUsageForMember,
  listTurnUsageRange,
} from './store.js';
import { localDayKeyFromMs, localDayStartMs, usageEventsRangeStartMs } from './usage-events.js';

const WINDOW_MS = 24 * 60 * 60 * 1000;
/** 人员每日用量报表可回看的天数，和团队每日 Tokens 一致。 */
const RETENTION_DAYS = 30;
/** 与 Hook 单批上限一致，也挡住客户端异常放大写入。 */
const MAX_BATCH = 200;
/** 单轮 token 超过这个量级只可能是脏数据。 */
const MAX_TOKENS = 1e10;

/** 客户端文本入库前去掉控制字符并截断，PG 不收 NUL。 @param {unknown} v @param {number} max */
function cleanText(v, max) {
  return String(v ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, max);
}

/** 缺省按 0；负数或超限返回 null，整轮丢弃。 @param {unknown} v */
function tokenCount(v) {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n) || n < 0 || n > MAX_TOKENS) return null;
  return Math.round(n);
}

/**
 * 把 Hook 的一轮用量换成用量事件的口径。
 * Hook 的 input 已含缓存读写，入库时拆开，总量才和看板上的账号用量一致。
 * @param {string} username
 * @param {unknown} hostname
 * @param {unknown} turns
 * @param {number} [nowMs]
 */
export function normalizeTurnUsage(username, hostname, turns, nowMs = Date.now()) {
  const host = cleanText(hostname, 120) || null;
  const rows = [];
  for (const turn of Array.isArray(turns) ? turns : []) {
    const turnId = cleanText(turn?.turnId, 128);
    const at = Date.parse(String(turn?.at || ''));
    if (!turnId || !Number.isFinite(at) || at < nowMs - WINDOW_MS) continue;
    const input = tokenCount(turn.inputTokens);
    const output = tokenCount(turn.outputTokens);
    const cacheRead = tokenCount(turn.cacheReadTokens);
    const cacheWrite = tokenCount(turn.cacheWriteTokens);
    if (input == null || output == null || cacheRead == null || cacheWrite == null) continue;
    if (input + output <= 0) continue;
    const model = cleanText(turn.model, 120) || 'unknown';
    rows.push({
      username,
      turnId,
      // 客户端时钟偏快时压到现在，否则会在窗口里多留
      tsMs: Math.min(at, nowMs),
      hostname: host,
      memberId: null,
      account: null,
      userId: cleanText(turn.userId, 120),
      email: cleanText(turn.email, 200).toLowerCase(),
      model: model === 'default' ? 'auto' : model,
      inputTokens: Math.max(0, input - cacheRead - cacheWrite),
      outputTokens: output,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
    });
  }
  return rows;
}

/** 入库后缓存已从输入里拆出，总量要把四项加回去。 @param {any} row */
function turnTotal(row) {
  return row.inputTokens + row.outputTokens + row.cacheReadTokens + row.cacheWriteTokens;
}

/** @param {any} member */
function memberEmail(member) {
  return String(member?.email || member?.lastSnapshot?.email || '').toLowerCase();
}

/**
 * 按给定维度分组汇总，用得多的排前面。
 * @param {Array<any>} rows
 * @param {(row: any) => [string, object]} classify 返回分组键和这组的标识字段
 */
function groupTurnUsage(rows, classify) {
  const groups = new Map();
  for (const row of rows) {
    const [key, label] = classify(row);
    const cur = groups.get(key) || { ...label, tokens: 0, turns: 0, lastAtMs: 0 };
    cur.tokens += turnTotal(row);
    cur.turns += 1;
    cur.lastAtMs = Math.max(cur.lastAtMs, row.tsMs);
    groups.set(key, cur);
  }
  return [...groups.values()]
    .sort((a, b) => b.tokens - a.tokens)
    .map(({ lastAtMs, ...rest }) => ({ ...rest, lastAt: new Date(lastAtMs).toISOString() }));
}

/**
 * 分出各账号用量。号池外的账号保留邮箱展示；后来才入池的也能对上。
 * @param {Array<any>} rows
 * @param {any[]} members
 */
function usageByAccount(rows, members) {
  const byId = new Map(members.map((m) => [m.id, m]));
  const byAccount = new Map();
  for (const m of members) {
    if (m.userId) byAccount.set(m.userId, m);
    if (memberEmail(m)) byAccount.set(memberEmail(m), m);
  }
  return groupTurnUsage(rows, (row) => {
    const member = byId.get(row.memberId) || byAccount.get(row.account);
    if (member) {
      return [`m:${member.id}`, {
        memberId: member.id,
        displayName: member.displayName || memberEmail(member) || member.id,
        outsidePool: false,
      }];
    }
    const account = row.account || null;
    return [`a:${account || row.memberId || ''}`, {
      memberId: null,
      displayName: account,
      outsidePool: Boolean(account || row.memberId),
    }];
  });
}

/**
 * 近 24 小时分别用了哪些模型、花在哪些账号上。
 * @param {Array<ReturnType<typeof normalizeTurnUsage>[number]>} rows
 * @param {any[]} [members]
 */
export function summarizeTurnUsage(rows, members = []) {
  return {
    totalTokens: rows.reduce((sum, row) => sum + turnTotal(row), 0),
    turns: rows.length,
    models: groupTurnUsage(rows, (row) => [row.model, { model: row.model }]),
    accounts: usageByAccount(rows, members),
  };
}

/**
 * 收下 Hook 攒的一批轮次。返回是否接受这批，让客户端知道能不能清掉暂存。
 * @param {string} username
 * @param {unknown} hostname
 * @param {unknown} turns
 */
export async function recordTurnUsage(username, hostname, turns) {
  if (!Array.isArray(turns) || turns.length > MAX_BATCH) return false;
  const nowMs = Date.now();
  const rows = [];
  /** @type {Map<string, string | null>} */
  const memberIds = new Map();
  /** @type {any[] | null} */
  let members = null;
  for (const { userId, email, ...row } of normalizeTurnUsage(username, hostname, turns, nowMs)) {
    const key = `${userId}\n${email}`;
    if (!memberIds.has(key)) {
      let member = userId ? await findMemberByUserId(userId) : null;
      if (email && memberEmail(member) !== email) {
        members ??= await getAllMembersInternal();
        const byEmail = members.find((m) => memberEmail(m) === email) || null;
        // 邮箱来自正在运行的会话；和本机缓存的账号 ID 对不上，多半是刚换号，按邮箱算
        if (byEmail || !member || memberEmail(member)) member = byEmail;
      }
      memberIds.set(key, member?.id || null);
    }
    rows.push({ ...row, memberId: memberIds.get(key), account: email || userId || null });
  }
  await insertTurnUsage(rows, usageEventsRangeStartMs(RETENTION_DAYS, nowMs));
  return true;
}

/** 账号详情里逐轮列出谁在这个号上用了什么。 @param {string} memberId */
export async function memberTurnUsage(memberId) {
  const rows = await listTurnUsageForMember(memberId, Date.now() - WINDOW_MS);
  return rows.map((row) => ({
    at: new Date(row.tsMs).toISOString(),
    username: row.username,
    hostname: row.hostname,
    model: row.model,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    cacheTokens: row.cacheReadTokens + row.cacheWriteTokens,
    totalTokens: turnTotal(row),
  }));
}

/**
 * 按使用人汇总今天 0 点以来的用量，看这个号今天主要被谁用掉。
 * @param {Array<{ at: string, username: string, totalTokens: number }>} records
 * @param {number} [nowMs]
 */
export function todayUsageByUser(records, nowMs = Date.now()) {
  const start = localDayStartMs(nowMs);
  const byUser = new Map();
  for (const row of records) {
    const at = Date.parse(row.at);
    if (!(at >= start)) continue;
    const cur = byUser.get(row.username) || { username: row.username, tokens: 0, turns: 0, lastAt: at };
    cur.tokens += row.totalTokens;
    cur.turns += 1;
    cur.lastAt = Math.max(cur.lastAt, at);
    byUser.set(row.username, cur);
  }
  return [...byUser.values()]
    .sort((a, b) => b.tokens - a.tokens)
    .map((u) => ({ ...u, lastAt: new Date(u.lastAt).toISOString() }));
}

/**
 * 某天各使用人的用量排行，附带每人用在了哪些账号上。
 * @param {Array<any>} rows
 * @param {any[]} members
 */
export function rankUsageByUser(rows, members) {
  return groupTurnUsage(rows, (row) => [row.username, { username: row.username }]).map((user) => ({
    ...user,
    accounts: usageByAccount(rows.filter((row) => row.username === user.username), members),
  }));
}

/**
 * 人员用量报表的一天数据。日期缺省或不合法时取今天，越界压回保留期内。
 * @param {string | null} date YYYY-MM-DD
 * @param {number} [nowMs]
 */
export async function dailyUserUsage(date, nowMs = Date.now()) {
  const today = localDayStartMs(nowMs);
  const min = usageEventsRangeStartMs(RETENTION_DAYS, nowMs);
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? new Date(`${date}T00:00:00`).getTime() : NaN;
  const start = Number.isFinite(parsed) ? Math.min(today, Math.max(min, parsed)) : today;
  // 按本地日历日取数，跨夏令时的那天不是固定 24 小时
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  const rows = await listTurnUsageRange(start, end.getTime());
  return {
    date: localDayKeyFromMs(start),
    minDate: localDayKeyFromMs(min),
    maxDate: localDayKeyFromMs(today),
    totalTokens: rows.reduce((sum, row) => sum + turnTotal(row), 0),
    users: rankUsageByUser(rows, await getAllMembersInternal()),
  };
}

/**
 * 人员详情逐轮列出 Hook 用量。时间新的在前，账号尽量对上号池显示名。
 * @param {Array<any>} rows
 * @param {any[]} members
 */
function personTurnRecords(rows, members) {
  const byId = new Map(members.map((m) => [m.id, m]));
  const byAccount = new Map();
  for (const m of members) {
    if (m.userId) byAccount.set(m.userId, m);
    if (memberEmail(m)) byAccount.set(memberEmail(m), m);
  }
  return [...rows]
    .sort((a, b) => b.tsMs - a.tsMs)
    .map((row) => {
      const member = byId.get(row.memberId) || byAccount.get(row.account);
      return {
        at: new Date(row.tsMs).toISOString(),
        hostname: row.hostname,
        memberId: member?.id || null,
        displayName: member
          ? member.displayName || memberEmail(member) || member.id
          : row.account || null,
        outsidePool: !member && Boolean(row.account || row.memberId),
        model: row.model,
        inputTokens: row.inputTokens,
        outputTokens: row.outputTokens,
        cacheTokens: row.cacheReadTokens + row.cacheWriteTokens,
        totalTokens: turnTotal(row),
      };
    });
}

/** 人员详情用的近 24 小时用量，含逐轮明细。 @param {string} username */
export async function recentTurnUsage(username) {
  const [rows, members] = await Promise.all([
    listTurnUsage(username, Date.now() - WINDOW_MS),
    getAllMembersInternal(),
  ]);
  return { ...summarizeTurnUsage(rows, members), records: personTurnRecords(rows, members) };
}
