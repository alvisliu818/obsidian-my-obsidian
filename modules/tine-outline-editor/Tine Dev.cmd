@echo off
setlocal
title Tine Dev - vendored 0.10.0-beta.2
set "TINE_DIR=%~dp0vendor\tine"
if not exist "%TINE_DIR%\package.json" (
  echo Vendored Tine source not found:
  echo   %TINE_DIR%
  echo Restore modules\tine-outline-editor\vendor\tine first.
  pause
  exit /b 1
)
cd /d "%TINE_DIR%" || (
  echo Could not enter:
  echo   %TINE_DIR%
  pause
  exit /b 1
)
where node >nul 2>nul || (
  echo Node.js was not found in PATH. Tine needs Node.js 22.13 or newer.
  pause
  exit /b 1
)
where npm >nul 2>nul || (
  echo npm was not found in PATH.
  pause
  exit /b 1
)

if /i "%~1"=="--check" (
  echo Tine source: %TINE_DIR%
  node -p "process.versions.node"
  if exist "node_modules\.bin\tauri.cmd" (
    call node_modules\.bin\tauri.cmd --version
  ) else (
    echo Tauri CLI not installed. Run without --check to install dependencies.
  )
  where cargo >nul 2>nul
  if errorlevel 1 (
    echo Cargo not found in PATH. Tauri dev will fail until Rust is installed.
  ) else (
    call cargo --version
  )
  exit /b 0
)

if not exist "node_modules\.bin\tauri.cmd" (
  echo Installing Tine dependencies...
  call npm ci
  if errorlevel 1 (
    echo npm ci failed.
    pause
    exit /b 1
  )
)

echo Starting Tine Dev...
echo Closing this window quits Tine Dev.
echo.

rem Free port 5181 if a stale vite from this vendored tree still holds it.
rem Only a node running this tree's vite.js is killed; anything else is left alone.
set "TINE_DEV_ROOT=%TINE_DIR%"
powershell -NoProfile -Command "$root = $env:TINE_DEV_ROOT; $c = Get-NetTCPConnection -LocalPort 5181 -State Listen -ErrorAction SilentlyContinue; if ($c) { foreach ($x in $c) { $p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $x.OwningProcess) -ErrorAction SilentlyContinue; if ($p -and $p.CommandLine -like ('*' + $root + '\node_modules*vite*')) { Stop-Process -Id $x.OwningProcess -Force; Write-Host 'Freed port 5181 from a stale vite.' } } }"

call node_modules\.bin\tauri.cmd dev --config src-tauri\tauri.dev.conf.json
echo.
echo Tine Dev exited, code %errorlevel%.
pause
