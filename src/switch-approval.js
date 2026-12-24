/**
 * 账号使用审批与指定使用人。
 * 用别人录入的账号要先经录入人批准，批准后 24 小时内成功使用一次即作废；
 * 账号指定了使用人时，名单内的人免审批，名单外的非管理员一律不能用。
 */

import { randomUUID } from 'node:crypto';
import { getSwitchApprovalEnabled } from './config.js';
import { assigneeDeniedReason } from '../public/shared.js';
import { listMembers, listSwitchApprovals, saveSwitchApproval } from './store.js';
import { listPublicUsers } from './users.js';

export const APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

/** @param {unknown} s */
const lower = (s) => String(s || '').trim().toLowerCase();

/**
 * @typedef {{ username: string, isAdmin?: boolean }} Who
 * @typedef {{
 *   id: string,
 *   memberId: string,
 *   requester: string,
 *   status: 'pending' | 'approved' | 'rejected' | 'used',
 *   createdAt: string,
 *   decidedBy?: string | null,
 *   decidedAt?: string | null,
 *   usedAt?: string | null,
 * }} ApprovalRow
 */

/** @param {{ assignedUsers?: string[] } | null | undefined} member @param {string} username */
export function isAssignedUser(member, username) {
  const me = lower(username);
  return Boolean(me) && (member?.assignedUsers || []).some((u) => lower(u) === me);
}

/**
 * 指定了使用人的账号，名单外的人不能切进去；管理员不受限。
 * @param {any} member
 * @param {Who} who
 */
export function assigneeBlockReason(member, who) {
  if (!member?.assignedUsers?.length || who.isAdmin) return '';
  return isAssignedUser(member, who.username) ? '' : assigneeDeniedReason(member);
}

/**
 * 录入人本人、管理员、指定使用人免审批。
 * @param {any} member
 * @param {Who} who
 */
export function needsSwitchApproval(member, who) {
  if (!getSwitchApprovalEnabled() || who.isAdmin) return false;
  if (lower(member?.addedBy) === lower(who.username)) return false;
  return !isAssignedUser(member, who.username);
}

/**
 * 库里只存 pending / approved / rejected / used，过期按时间现算，省掉定时任务。
 * @param {ApprovalRow} row
 * @param {number} [nowMs]
 * @returns {ApprovalRow['status'] | 'expired'}
 */
export function effectiveApprovalStatus(row, nowMs = Date.now()) {
  if (row.status === 'pending' && nowMs - Date.parse(row.createdAt) > APPROVAL_TTL_MS) return 'expired';
  if (row.status === 'approved' && nowMs - Date.parse(row.decidedAt || '') > APPROVAL_TTL_MS) {
    return 'expired';
  }
  return row.status;
}

/**
 * 审批人是录入人；录入人缺失、已禁用或已删除时交给管理员，避免申请没人能批。
 * @param {any} member
 * @param {Array<{ username: string, disabled?: boolean, pending?: boolean }>} users
 * @returns {string} 审批人用户名（小写），空串表示由管理员审批
 */
export function approverOf(member, users) {
  const owner = lower(member?.addedBy);
  const ok = users.some((u) => lower(u.username) === owner && !u.disabled && !u.pending);
  return ok ? owner : '';
}

/** @param {any} member @param {Who} reviewer @param {any[]} users */
export function canReviewApproval(member, reviewer, users) {
  const approver = approverOf(member, users);
  return approver ? approver === lower(reviewer.username) : Boolean(reviewer.isAdmin);
}

/** 批准有效期从批准时起算，所以要往前多看一个 TTL 才能捞到仍可用的批准。 */
async function recentApprovals() {
  return listSwitchApprovals(new Date(Date.now() - 2 * APPROVAL_TTL_MS).toISOString());
}

/** @param {string} memberId @param {string} username */
async function latestApprovalOf(memberId, username) {
  const me = lower(username);
  return (await recentApprovals()).find((r) => r.memberId === memberId && lower(r.requester) === me) || null;
}

/**
 * 仍可用的批准（已批准、未过期、未用过）。
 * @param {string} memberId
 * @param {string} username
 */
export async function findUsableApproval(memberId, username) {
  const row = await latestApprovalOf(memberId, username);
  return row && effectiveApprovalStatus(row) === 'approved' ? row : null;
}

/**
 * 已有待审或可用的批准时直接返回，避免重复点出一堆申请。
 * @param {string} memberId
 * @param {string} username
 */
export async function requestSwitchApproval(memberId, username) {
  const existing = await latestApprovalOf(memberId, username);
  const status = existing && effectiveApprovalStatus(existing);
  if (existing && (status === 'pending' || status === 'approved')) return { row: existing, created: false };
  /** @type {ApprovalRow} */
  const row = {
    id: randomUUID(),
    memberId,
    requester: username,
    status: 'pending',
    createdAt: new Date().toISOString(),
  };
  await saveSwitchApproval(row);
  return { row, created: true };
}

/**
 * @param {string} id
 * @param {{ approve: boolean, reviewer: Who }} input
 */
export async function decideSwitchApproval(id, input) {
  const row = (await recentApprovals()).find((r) => r.id === id);
  if (!row || effectiveApprovalStatus(row) !== 'pending') {
    const err = new Error('该申请不存在或已处理');
    err.status = 404;
    throw err;
  }
  const [members, users] = await Promise.all([listMembers(), listPublicUsers()]);
  const member = members.find((m) => m.id === row.memberId);
  if (!member || !canReviewApproval(member, input.reviewer, users)) {
    const err = new Error('只有账号录入人可以审批');
    err.status = 403;
    throw err;
  }
  const next = {
    ...row,
    status: input.approve ? 'approved' : 'rejected',
    decidedBy: input.reviewer.username,
    decidedAt: new Date().toISOString(),
  };
  await saveSwitchApproval(next);
  return { row: next, member };
}

/** 切换成功后作废批准，下次再用要重新申请。 @param {string} id */
export async function markApprovalUsed(id) {
  const row = (await recentApprovals()).find((r) => r.id === id);
  if (!row || row.status !== 'approved') return;
  await saveSwitchApproval({ ...row, status: 'used', usedAt: new Date().toISOString() });
}

/**
 * 看板用：我发起的（每个账号最新一条）和待我审批的。
 * @param {Who} who
 */
export async function listApprovalsFor(who) {
  const [rows, members, users] = await Promise.all([recentApprovals(), listMembers(), listPublicUsers()]);
  const memberById = new Map(members.map((m) => [m.id, m]));
  const labelOf = (name) => {
    const u = users.find((x) => lower(x.username) === lower(name));
    return u?.alias || u?.username || name;
  };
  const me = lower(who.username);
  const nowMs = Date.now();
  const view = (r) => {
    const status = effectiveApprovalStatus(r, nowMs);
    const member = memberById.get(r.memberId);
    return {
      id: r.id,
      memberId: r.memberId,
      memberLabel: member?.displayName || member?.email || r.memberId,
      requester: r.requester,
      requesterLabel: labelOf(r.requester),
      status,
      createdAt: r.createdAt,
      decidedAt: r.decidedAt ?? null,
      decidedByLabel: r.decidedBy ? labelOf(r.decidedBy) : null,
      expiresAt:
        status === 'approved' ? new Date(Date.parse(r.decidedAt || '') + APPROVAL_TTL_MS).toISOString() : null,
    };
  };
  const seen = new Set();
  const mine = [];
  for (const r of rows) {
    if (lower(r.requester) !== me || seen.has(r.memberId)) continue;
    seen.add(r.memberId);
    mine.push(view(r));
  }
  const toReview = rows
    .filter((r) => effectiveApprovalStatus(r, nowMs) === 'pending')
    .filter((r) => {
      const member = memberById.get(r.memberId);
      return member && canReviewApproval(member, who, users);
    })
    .map(view);
  return { enabled: getSwitchApprovalEnabled(), mine, toReview };
}
