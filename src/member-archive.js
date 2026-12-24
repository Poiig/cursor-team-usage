/**
 * 归档账号与套餐探测口径：归档/Free 只问订阅，不拉用量。
 */

import { isFreePlan } from '../public/shared.js';
import { isCursorAuthFailure } from './cursor-api.js';

/** @param {any} member */
export function isArchivedMember(member) {
  return Boolean(member?.archived);
}

/**
 * 探测结果是否算付费订阅（Free / unknown 不算）。
 * @param {{ planName?: string | null, membershipType?: string | null } | null | undefined} probe
 */
export function isPaidSubscription(probe) {
  const membershipType = String(probe?.membershipType || '')
    .trim()
    .toLowerCase();
  const planName = String(probe?.planName || '').trim();
  if (!membershipType && !planName) return false;
  if (membershipType === 'unknown' && !planName) return false;
  return !isFreePlan({ planName, membershipType });
}

/**
 * 归档号、以及未归档的 Free：只探测订阅，避免给死号/Free 打用量接口。
 * @param {any} member
 */
export function shouldProbeSubscriptionOnly(member) {
  return isArchivedMember(member) || isFreePlan(member);
}

/**
 * 票据失效的在册账号不再自动/全量拉用量；换票后 lastError 会清掉。
 * 归档号仍要探测，因为票据可能已恢复。
 * @param {any} member
 */
export function shouldSkipUsageRefresh(member) {
  if (!member || isArchivedMember(member) || isFreePlan(member)) return false;
  return Boolean(member.lastError && isCursorAuthFailure({ message: member.lastError }));
}

/**
 * 归档号从票据失效或 Free 恢复成订阅时重新入池展示。
 * 管理员手动归档的正常订阅号不会因为探测成功就自动取消归档。
 * @param {any} member
 * @param {{ planName?: string | null, membershipType?: string | null }} probe
 */
export function shouldReviveArchived(member, probe) {
  if (!isArchivedMember(member) || !isPaidSubscription(probe)) return false;
  return Boolean(member.lastError) || isFreePlan(member);
}
