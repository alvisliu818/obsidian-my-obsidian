# 安装 pre-push 钩子：推送前跑 scripts/tine-verify.ps1，失败就拦住推送。
# 只写本地 hooks 目录（不进版本库）；已有钩子（如 git-lfs）会被保留并串在后面。
# 幂等：已经装过就直接退出。
$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$hookPath = (& git -C $repoRoot rev-parse --git-path hooks/pre-push).Trim()
if (-not [System.IO.Path]::IsPathRooted($hookPath)) {
    $hookPath = Join-Path $repoRoot $hookPath
}

if ((Test-Path $hookPath) -and (Select-String -Path $hookPath -Pattern "tine kernel self-check" -Quiet)) {
    Write-Output "already installed: $hookPath"
    exit 0
}

$head = @'
#!/bin/sh
# tine kernel self-check (installed by scripts/install-tine-hooks.ps1)
root=$(git rev-parse --show-toplevel 2>/dev/null) || exit 0
log=$(mktemp)
pwsh -NoProfile -File "$root/scripts/tine-verify.ps1" >"$log" 2>&1
status=$?
if [ $status -ne 0 ]; then
  cat "$log"
  echo "tine-verify failed: push blocked"
  rm -f "$log"
  exit 1
fi
rm -f "$log"

# --- original hook below ---
'@

$body = ""
if (Test-Path $hookPath) {
    $existing = Get-Content -Raw $hookPath
    Copy-Item $hookPath "$hookPath.pre-tine" -Force
    # 去掉原 shebang，剩下的原样串在后面
    $body = (($existing -split "`n" | Select-Object -Skip 1) -join "`n")
}

New-Item -ItemType Directory -Force (Split-Path -Parent $hookPath) | Out-Null
Set-Content -Path $hookPath -Value ($head + $body) -NoNewline -Encoding utf8
Write-Output "installed: $hookPath"
