/**
 * 账号录入人：新号记当前登录用户；旧上报号用最早一条上报的使用人回填。
 */

import {
  fillMemberAddedBy,
  getAllMembersInternal,
  listAppLogs,
  listStoredReportEvents,
} from './store.js';
import { listPublicUsers } from './users.js';
import { normalizeMemberSource } from './store-member-fields.js';

/**
 * @param {{
 *   source?: string,
 *   reportOperator?: string,
 *   createOperator?: string,
 *   hostOperator?: string,
 *   hostnameUser?: string,
 * }} input
 */
export function pickMemberAddedBy(input) {
  const report = String(input?.reportOperator || '').trim();
  const created = String(input?.createOperator || '').trim();
  const host = String(input?.hostOperator || '').trim();
  const named = String(input?.hostnameUser || '').trim();
  if (normalizeMemberSource(input?.source) === 'report' && report) return report;
  if (created) return created;
  return host || named || report || '';
}

function normHost(value) {
  return String(value || '')
    .trim()
    .toLowerCase();
}

/** 给还没有录入人的旧账号补上。已有值不覆盖。 */
export async function backfillMemberAddedBy() {
  const members = (await getAllMembersInternal()).filter((m) => !String(m.addedBy || '').trim());
  if (!members.length) return 0;

  const reports = await listStoredReportEvents(20000);
  /** @type {Map<string, { at: string, operator: string }>} */
  const firstReport = new Map();
  /** @type {Map<string, Map<string, number>>} */
  const hostCounts = new Map();
  for (const row of reports) {
    const operator = String(row.operatorUsername || '').trim();
    if (!operator || row.ok === false) continue;
    const memberId = String(row.memberId || '').trim();
    const at = String(row.createdAt || '');
    if (memberId) {
      const prev = firstReport.get(memberId);
      if (!prev || at < prev.at) firstReport.set(memberId, { at, operator });
    }
    const host = normHost(row.hostname);
    if (!host) continue;
    const counts = hostCounts.get(host) || new Map();
    counts.set(operator, (counts.get(operator) || 0) + 1);
    hostCounts.set(host, counts);
  }

  const logs = await listAppLogs(2000, ['添加账号']);
  /** @type {Map<string, string>} */
  const createdByEmail = new Map();
  for (const row of [...logs].reverse()) {
    const fields = row.fields || {};
    if (fields.结果 !== '成功' || fields.来源 !== 'OAuth登录') continue;
    const email = String(fields.邮箱 || '')
      .trim()
      .toLowerCase();
    const operator = String(fields.操作者 || '').trim();
    if (email && operator && !createdByEmail.has(email)) createdByEmail.set(email, operator);
  }

  const users = await listPublicUsers();
  const userByName = new Set(users.map((u) => String(u.username || '').toLowerCase()));

  let filled = 0;
  for (const member of members) {
    const host = normHost(member.hostname);
    const counts = host ? hostCounts.get(host) : null;
    let hostOperator = '';
    if (counts) {
      hostOperator = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
    }
    const hostnameUser = host && userByName.has(host) ? host : '';
    const email = String(member.email || member.lastSnapshot?.email || '')
      .trim()
      .toLowerCase();
    const addedBy = pickMemberAddedBy({
      source: member.source,
      reportOperator: firstReport.get(member.id)?.operator || '',
      createOperator: createdByEmail.get(email) || '',
      hostOperator,
      hostnameUser,
    });
    if (!addedBy) continue;
    if (await fillMemberAddedBy(member.id, addedBy)) filled += 1;
  }
  return filled;
}

/**
 * @param {any[]} members
 * @param {Array<{ username: string, alias?: string | null }>} users
 */
export function attachAddedByLabels(members, users) {
  const labels = new Map(
    (users || []).map((user) => [
      String(user.username || '').toLowerCase(),
      String(user.alias || '').trim() || String(user.username || ''),
    ]),
  );
  return (members || []).map((member) => {
    const addedBy = String(member?.addedBy || '').trim();
    return {
      ...member,
      addedBy: addedBy || null,
      addedByLabel: addedBy ? labels.get(addedBy.toLowerCase()) || addedBy : null,
      assignedUserLabels: (member?.assignedUsers || []).map((u) => labels.get(String(u).toLowerCase()) || u),
    };
  });
}
