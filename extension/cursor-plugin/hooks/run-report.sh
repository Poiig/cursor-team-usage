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
