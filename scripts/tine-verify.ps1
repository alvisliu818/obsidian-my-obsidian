# Tine 内核自检：上游工作树 → 编译 → 冒烟。
# 用法：
#   pwsh -File scripts/tine-verify.ps1 [-RebuildUpstream] [-Vault "<库路径>"]
param(
    [switch]$RebuildUpstream,
    [string]$Vault = "E:\HOME\Local\logseq-e2e-vault"
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$upstream = Join-Path $repoRoot "..\..\tine\crates\tine-store\Cargo.toml"
$exe = Join-Path $repoRoot "..\..\tine\.obsidian-build\tine-kernel-target\release\tine-kernel.exe"
$results = @()

function Step($name, [scriptblock]$action) {
    $t0 = Get-Date
    try {
        & $action
        $ms = [math]::Round(((Get-Date) - $t0).TotalSeconds, 1)
        $script:results += [pscustomobject]@{ Step = $name; Ok = $true; Detail = "${ms}s" }
    } catch {
        $script:results += [pscustomobject]@{ Step = $name; Ok = $false; Detail = "$($_.Exception.Message)" }
    }
}

Step "upstream" {
    if ($RebuildUpstream -or -not (Test-Path $upstream)) {
        & (Get-Process -Id $PID).Path -NoProfile -File (Join-Path $repoRoot "scripts\setup-tine-upstream.ps1") | Out-Null
    }
}

Step "cargo" {
    Push-Location (Join-Path $repoRoot "modules\tine-kernel")
    try {
        $log = & cargo build --release 2>&1
        if ($LASTEXITCODE -ne 0) {
            $tail = ($log | Select-Object -Last 3) -join " / "
            throw "cargo build 失败: $tail"
        }
    } finally {
        Pop-Location
    }
}

Step "smoke" {
    $log = & node (Join-Path $repoRoot "tests\tine-kernel-smoke.mjs") $Vault 2>&1
    $code = $LASTEXITCODE
    $log | ForEach-Object { Write-Output "  $_" }
    if ($code -ne 0) { throw "冒烟失败 (exit $code)" }
}

Write-Output ""
$results | Format-Table -AutoSize
$failed = $results | Where-Object { -not $_.Ok }
if ($failed.Count) {
    Write-Output "自检未通过：$($failed.Step -join ', ')"
    exit 1
}
Write-Output "自检通过：$($results.Count) 步，内核 $(Split-Path -Leaf $exe)"
