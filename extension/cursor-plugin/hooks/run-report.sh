#!/usr/bin/env bash
# 找 Node >=16 再跑上报脚本；找不到则静默退出（fail-open）。
# Windows 走同目录 run-report.cmd；安装包 hooks.json 在扩展改写前仍会双挂，
# Git Bash 能跑通本脚本，必须在这里让路，否则同一次打开会连报两次。
set -u

# Git Bash / MSYS 的 uname 不是 Linux；WSL 远程窗口仍是 Linux，不能按 /proc/version 一刀切。
case "$(uname -s 2>/dev/null || true)" in
  MINGW*|MSYS*|CYGWIN*) exit 0 ;;
esac
# Windows 宿主把盘符路径交给 bash 时，同样交给 cmd 入口。
case "${CURSOR_PLUGIN_ROOT:-}" in
  [A-Za-z]:*) exit 0 ;;
esac

DIR="$(cd "$(dirname "$0")" && pwd)"

has_sqlite() {
  "$1" -e "require('node:sqlite')" >/dev/null 2>&1
}

# PATH 上的 cursor 常是软链，不解开就推不出 helper Node。
resolve_bin() {
  local p="$1" t
  while [ -L "$p" ]; do
    t="$(readlink "$p" 2>/dev/null || true)"
    [ -n "$t" ] || break
    case "$t" in
      /*) p="$t" ;;
      *) p="$(dirname "$p")/$t" ;;
    esac
  done
  printf '%s\n' "$p"
}

helper_from_cursor() {
  local bin dir helper
  bin="$(resolve_bin "$1")"
  dir="$(dirname "$bin")"
  for helper in \
    "$dir/../resources/helpers/node" \
    "$dir/resources/app/resources/helpers/node"
  do
    if [ -x "$helper" ]; then
      printf '%s\n' "$helper"
      return 0
    fi
  done
  return 1
}

pick_node() {
  local c major cursor_bin helper fallback
  fallback=""
  # helper Node 自带 node:sqlite；PATH 上的 Node 20 读不了 state.vscdb，不能优先。
  # shellcheck disable=SC2046
  for c in \
    ${CTU_HOOK_NODE:+"$CTU_HOOK_NODE"} \
    "/Applications/Cursor.app/Contents/Resources/app/resources/helpers/node" \
    "$HOME/Applications/Cursor.app/Contents/Resources/app/resources/helpers/node"
  do
    [ -n "${c:-}" ] && [ -x "$c" ] || continue
    major="$("$c" -p "process.versions.node.split('.')[0]" 2>/dev/null || true)"
    if [ "${major:-0}" -ge 16 ] 2>/dev/null; then
      printf '%s\n' "$c"
      return 0
    fi
  done
  cursor_bin="$(command -v cursor 2>/dev/null || true)"
  if [ -n "$cursor_bin" ]; then
    helper="$(helper_from_cursor "$cursor_bin" || true)"
    if [ -n "$helper" ] && [ -x "$helper" ]; then
      helper="$(cd "$(dirname "$helper")" && pwd)/$(basename "$helper")"
      printf '%s\n' "$helper"
      return 0
    fi
  fi
  # shellcheck disable=SC2046
  for c in \
    "$(command -v node 2>/dev/null || true)" \
    /opt/homebrew/bin/node \
    /usr/local/bin/node \
    "$HOME"/.nvm/versions/node/*/bin/node
  do
    [ -n "${c:-}" ] && [ -x "$c" ] || continue
    major="$("$c" -p "process.versions.node.split('.')[0]" 2>/dev/null || true)"
    [ "${major:-0}" -ge 16 ] 2>/dev/null || continue
    if has_sqlite "$c"; then
      printf '%s\n' "$c"
      return 0
    fi
    [ -n "$fallback" ] || fallback="$c"
  done
  # 没有能读库的 Node 时仍启动脚本，让它自己找 helper 并打日志。
  if [ -n "$fallback" ]; then
    printf '%s\n' "$fallback"
    return 0
  fi
  return 1
}

CACHE_FILE="$HOME/.cursor/ctu-presence/hook-node"
pick_cached() {
  local c
  [ -f "$CACHE_FILE" ] || return 1
  c="$(tr -d '\r' < "$CACHE_FILE" 2>/dev/null || true)"
  [ -n "$c" ] && [ -x "$c" ] || return 1
  printf '%s\n' "$c"
}

if [ -n "${CTU_HOOK_NODE:-}" ]; then
  NODE="$(pick_node)" || exit 0
else
  NODE="$(pick_cached || true)"
  if [ -z "$NODE" ]; then
    NODE="$(pick_node)" || exit 0
  fi
fi
mkdir -p "$(dirname "$CACHE_FILE")"
printf '%s\n' "$NODE" > "$CACHE_FILE"
exec "$NODE" "$DIR/ctu-hook-report.mjs"
