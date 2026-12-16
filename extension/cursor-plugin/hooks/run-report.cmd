@echo off
REM Prefer Cursor helpers node.exe, else PATH node. Missing node -> exit 0 (fail-open).
setlocal EnableExtensions
set "DIR=%~dp0"
set "SCRIPT=%DIR%ctu-hook-report.mjs"
set "NODE="

if defined CTU_HOOK_NODE if exist "%CTU_HOOK_NODE%" set "NODE=%CTU_HOOK_NODE%"

if not defined NODE if exist "%LOCALAPPDATA%\Programs\cursor\resources\app\resources\helpers\node.exe" set "NODE=%LOCALAPPDATA%\Programs\cursor\resources\app\resources\helpers\node.exe"
if not defined NODE if exist "%LOCALAPPDATA%\Programs\Cursor\resources\app\resources\helpers\node.exe" set "NODE=%LOCALAPPDATA%\Programs\Cursor\resources\app\resources\helpers\node.exe"
if not defined NODE if exist "%ProgramW6432%\Cursor\resources\app\resources\helpers\node.exe" set "NODE=%ProgramW6432%\Cursor\resources\app\resources\helpers\node.exe"
if not defined NODE if exist "%ProgramFiles%\Cursor\resources\app\resources\helpers\node.exe" set "NODE=%ProgramFiles%\Cursor\resources\app\resources\helpers\node.exe"
if not defined NODE if exist "%ProgramFiles(x86)%\Cursor\resources\app\resources\helpers\node.exe" set "NODE=%ProgramFiles(x86)%\Cursor\resources\app\resources\helpers\node.exe"

if not defined NODE (
  where node >nul 2>&1 || exit /b 0
  for /f "delims=" %%I in ('where node 2^>nul') do (
    set "NODE=%%I"
    goto got_node
  )
)

:got_node
if not defined NODE exit /b 0

"%NODE%" "%SCRIPT%"
exit /b 0
