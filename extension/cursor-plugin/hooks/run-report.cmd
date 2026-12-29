@echo off
REM 优先 Cursor helper Node（自带 node:sqlite）；没有 helper 才用能读库的本机 Node。找不到则 exit 0。
setlocal EnableExtensions EnableDelayedExpansion
set "DIR=%~dp0"
set "SCRIPT=%DIR%ctu-hook-report.mjs"
set "NODE="
set "PS=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
set "NODE_CACHE=%USERPROFILE%\.cursor\ctu-presence\hook-node.txt"

if defined CTU_HOOK_NODE if exist "%CTU_HOOK_NODE%" set "NODE=%CTU_HOOK_NODE%"

if not defined NODE if exist "%NODE_CACHE%" (
  set /p NODE=<"%NODE_CACHE%"
  if defined NODE if not exist "!NODE!" set "NODE="
)

if not defined NODE if exist "%LOCALAPPDATA%\Programs\cursor\resources\app\resources\helpers\node.exe" set "NODE=%LOCALAPPDATA%\Programs\cursor\resources\app\resources\helpers\node.exe"
if not defined NODE if exist "%LOCALAPPDATA%\Programs\Cursor\resources\app\resources\helpers\node.exe" set "NODE=%LOCALAPPDATA%\Programs\Cursor\resources\app\resources\helpers\node.exe"
if not defined NODE if exist "%ProgramW6432%\Cursor\resources\app\resources\helpers\node.exe" set "NODE=%ProgramW6432%\Cursor\resources\app\resources\helpers\node.exe"
if not defined NODE if exist "%ProgramFiles%\Cursor\resources\app\resources\helpers\node.exe" set "NODE=%ProgramFiles%\Cursor\resources\app\resources\helpers\node.exe"
if not defined NODE if exist "%ProgramFiles(x86)%\Cursor\resources\app\resources\helpers\node.exe" set "NODE=%ProgramFiles(x86)%\Cursor\resources\app\resources\helpers\node.exe"

REM 自定义目录（如 D:\cursor）不在上面列表里；Hook 触发时 Cursor 正在跑，用进程路径反推。
if not defined NODE (
  for /f "usebackq delims=" %%P in (`"%PS%" -NoProfile -NonInteractive -Command "Get-Process -Name Cursor -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Path" 2^>nul`) do (
    if exist "%%~dpPresources\app\resources\helpers\node.exe" set "NODE=%%~dpPresources\app\resources\helpers\node.exe"
  )
)
if not defined NODE (
  for /f "delims=" %%I in ('where cursor 2^>nul') do (
    if exist "%%~dpI..\resources\helpers\node.exe" (
      set "NODE=%%~dpI..\resources\helpers\node.exe"
      goto after_where_cursor
    )
    if exist "%%~dpIresources\app\resources\helpers\node.exe" (
      set "NODE=%%~dpIresources\app\resources\helpers\node.exe"
      goto after_where_cursor
    )
  )
)
:after_where_cursor

REM 本机 Node 20 没有 node:sqlite；有 22+ 且能读库才用。都没有时仍启动 PATH Node，让脚本自己找 helper。
if not defined NODE (
  where node >nul 2>&1 || exit /b 0
  for /f "delims=" %%I in ('where node 2^>nul') do (
    "%%I" -e "require('node:sqlite')" >nul 2>&1 && (
      set "NODE=%%I"
      goto got_node
    )
  )
  for /f "delims=" %%I in ('where node 2^>nul') do (
    set "NODE=%%I"
    goto got_node
  )
)

:got_node
if not defined NODE exit /b 0

if not exist "%USERPROFILE%\.cursor\ctu-presence" mkdir "%USERPROFILE%\.cursor\ctu-presence"
>"%NODE_CACHE%" echo(!NODE!

"!NODE!" "%SCRIPT%"
exit /b 0
