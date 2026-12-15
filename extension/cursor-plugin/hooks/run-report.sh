#!/usr/bin/env bash
# 找 Node >=16 再跑上报脚本；找不到则静默退出（fail-open）。
# Windows 走同目录 run-report.cmd；hooks.json 双端各挂一条。
set -u
DIR="$(cd "$(dirname "$0")" && pwd)"

pick_node() {
  local c major
  # shellcheck disable=SC2046
  for c in \
    ${CTU_HOOK_NODE:+"$CTU_HOOK_NODE"} \
    "$(command -v node 2>/dev/null || true)" \
    "/Applications/Cursor.app/Contents/Resources/app/resources/helpers/node" \
    "$HOME/Applications/Cursor.app/Contents/Resources/app/resources/helpers/node" \
    /opt/homebrew/bin/node \
    /usr/local/bin/node \
    "$HOME"/.nvm/versions/node/*/bin/node
  do
    [ -n "${c:-}" ] && [ -x "$c" ] || continue
    major="$("$c" -p "process.versions.node.split('.')[0]" 2>/dev/null || true)"
    if [ "${major:-0}" -ge 16 ] 2>/dev/null; then
      printf '%s\n' "$c"
      return 0
    fi
  done
  return 1
}

NODE="$(pick_node)" || exit 0
exec "$NODE" "$DIR/ctu-hook-report.mjs"
