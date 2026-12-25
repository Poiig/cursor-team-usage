/**
 * IDE 每日首次上报后，本机自检 Hook 并把结论送回看板。
 * 服务端只清洗落库，不根据上报次数决定要不要查。
 */

/**
 * 客户端结论清洗后才能进插件状态，避免把任意长文本写进库。
 * @param {{ ok?: unknown, reason?: unknown, detail?: unknown, source?: unknown }} input
 */
export function cleanHookVerify(input) {
  const reason = String(input?.reason || '')
    .trim()
    .slice(0, 80);
  if (!reason) return null;
  const detail = String(input?.detail || '')
    .replace(/[\r\n]/g, ' ')
    .trim()
    .slice(0, 240);
  const sourceRaw = String(input?.source || '')
    .trim()
    .slice(0, 20);
  const source = sourceRaw === 'hook' || sourceRaw === 'ide' ? sourceRaw : null;
  return {
    at: new Date().toISOString(),
    ok: input?.ok === true,
    reason,
    detail: detail || null,
    source,
  };
}
