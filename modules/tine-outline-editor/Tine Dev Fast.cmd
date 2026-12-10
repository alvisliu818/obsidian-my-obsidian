@echo off
setlocal EnableExtensions
title Tine Dev Fast - Vite + prebuilt debug binary
set "TINE_DIR=%~dp0..\tine-upstream"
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
  echo Run "Tine Dev.cmd" once to compile Rust, then use this fast launcher.
  pause
  exit /b 1
)

if not exist "%VITE_JS%" (
  echo Vite is not installed.
  echo Run "Tine Dev.cmd" once to install dependencies.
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

echo Starting Vite...
powershell -NoProfile -Command "Start-Process -FilePath 'node' -ArgumentList @('%VITE_JS%','--port','%VITE_PORT%','--strictPort') -WorkingDirectory '%TINE_DIR%' -RedirectStandardOutput '%VITE_OUT%' -RedirectStandardError '%VITE_ERR%' -WindowStyle Hidden"

powershell -NoProfile -Command "$deadline = (Get-Date).AddSeconds(40); while ((Get-Date) -lt $deadline) { try { $r = Invoke-WebRequest -Uri 'http://localhost:%VITE_PORT%/' -UseBasicParsing -TimeoutSec 1; if ($r.StatusCode -ge 200) { exit 0 } } catch {}; Start-Sleep -Milliseconds 400 }; exit 1"
if errorlevel 1 (
  echo Vite did not become ready on port %VITE_PORT%.
  if exist "%VITE_ERR%" type "%VITE_ERR%"
  if exist "%VITE_OUT%" type "%VITE_OUT%"
  powershell -NoProfile -Command "$root = '%TINE_DIR%'; $c = Get-NetTCPConnection -LocalPort %VITE_PORT% -State Listen -ErrorAction SilentlyContinue; if ($c) { foreach ($x in $c) { $p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $x.OwningProcess) -ErrorAction SilentlyContinue; if ($p -and $p.CommandLine -like ('*' + $root + '\node_modules*vite*')) { Stop-Process -Id $x.OwningProcess -Force } } }"
  pause
  exit /b 1
)

echo Vite ready on http://localhost:%VITE_PORT%
echo Launching prebuilt Tine debug binary...
echo Close Tine to stop Vite and return here.
echo.

"%TINE_EXE%"
set "TINE_EXIT=%errorlevel%"

echo Stopping Vite...
powershell -NoProfile -Command "$root = '%TINE_DIR%'; $c = Get-NetTCPConnection -LocalPort %VITE_PORT% -State Listen -ErrorAction SilentlyContinue; if ($c) { foreach ($x in $c) { $p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $x.OwningProcess) -ErrorAction SilentlyContinue; if ($p -and $p.CommandLine -like ('*' + $root + '\node_modules*vite*')) { Stop-Process -Id $x.OwningProcess -Force } } }"

echo.
echo Tine Dev Fast exited, code %TINE_EXIT%.
pause
exit /b %TINE_EXIT%
