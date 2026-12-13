@echo off
setlocal EnableExtensions
title Tine Dev Fast - Vite + prebuilt debug binary
for %%I in ("%~dp0.") do set "TINE_DIR=%%~fI"
set "TINE_EXE=%TINE_DIR%\target\debug\tine.exe"
set "VITE_JS=%TINE_DIR%\node_modules\vite\bin\vite.js"
set "VITE_PORT=5181"
set "VITE_OUT=%TEMP%\tine-dev-fast-vite.out.log"
set "VITE_ERR=%TEMP%\tine-dev-fast-vite.err.log"

if not exist "%TINE_DIR%\package.json" (
  echo Tine fork source not found:
  echo   %TINE_DIR%
  echo Clone the Tine fork into modules\tine-upstream first.
  pause
  exit /b 1
)

if not exist "%TINE_EXE%" (
  echo Prebuilt debug binary not found:
  echo   %TINE_EXE%
  echo Run "pnpm install --frozen-lockfile" and
  echo "node_modules\.bin\tauri.cmd dev --config src-tauri\tauri.dev.conf.json"
  echo once to compile Rust, then use this fast launcher.
  pause
  exit /b 1
)

if not exist "%VITE_JS%" (
  echo Vite is not installed.
  echo Run "pnpm install --frozen-lockfile" once in this source tree.
  pause
  exit /b 1
)

where node >nul 2>nul || (
  echo Node.js was not found in PATH. Tine needs Node.js 22.13 or newer.
  pause
  exit /b 1
)

if /i "%~1"=="--check" (
  echo Tine source: %TINE_DIR%
  echo Debug binary: %TINE_EXE%
  call "%TINE_EXE%" --version
  where node
  node -p "process.versions.node"
  node "%VITE_JS%" --version
  powershell -NoProfile -Command "$c = Get-NetTCPConnection -LocalPort %VITE_PORT% -State Listen -ErrorAction SilentlyContinue; if ($c) { 'Port %VITE_PORT%: in use' } else { 'Port %VITE_PORT%: free' }"
  exit /b 0
)

cd /d "%TINE_DIR%" || (
  echo Could not enter:
  echo   %TINE_DIR%
  pause
  exit /b 1
)

echo Stopping a stale Vite from this tree...
powershell -NoProfile -Command "$root = '%TINE_DIR%'; $c = Get-NetTCPConnection -LocalPort %VITE_PORT% -State Listen -ErrorAction SilentlyContinue; if ($c) { foreach ($x in $c) { $p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $x.OwningProcess) -ErrorAction SilentlyContinue; if ($p -and $p.CommandLine -like ('*' + $root + '\node_modules*vite*')) { Stop-Process -Id $x.OwningProcess -Force; Write-Host 'Freed port %VITE_PORT% from a stale vite.' } } }"

echo Starting Vite and Tine under one job object...
echo Close Tine to stop Vite, or close this window to stop Tine and Vite together.
echo.

powershell -NoProfile -ExecutionPolicy Bypass -File "%TINE_DIR%\scripts\tine-dev-fast-supervise.ps1" -TreeRoot "%TINE_DIR%" -ExePath "%TINE_EXE%" -ViteJs "%VITE_JS%" -VitePort %VITE_PORT% -ViteOut "%VITE_OUT%" -ViteErr "%VITE_ERR%"
set "TINE_EXIT=%errorlevel%"

rem A normal Tine close takes this window with it; only a failure waits for a key.
if not "%TINE_EXIT%"=="0" (
  echo.
  echo Tine Dev Fast exited, code %TINE_EXIT%.
  pause
)
exit /b %TINE_EXIT%
