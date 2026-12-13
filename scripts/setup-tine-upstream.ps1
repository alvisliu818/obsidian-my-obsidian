# modules/tine-upstream 现随主仓跟踪（不再嵌套独立 .git）。
# 本脚本只校验源码是否存在并按需安装依赖；不再 clone / checkout。
param(
    [string]$Upstream = "",
    [string]$Commit = "",
    [switch]$Install
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$target = Join-Path $repoRoot "modules\tine-upstream"
$cargoToml = Join-Path $target "crates\tine-store\Cargo.toml"

if (-not (Test-Path -LiteralPath $cargoToml)) {
    throw "Tine 源码缺失：$cargoToml（随主仓跟踪，请检查工作树是否完整）"
}
if ($Commit) {
    throw "modules/tine-upstream 已随主仓跟踪，不再支持 -Commit；请直接切换主仓版本"
}

if ($Install) {
    Push-Location $target
    try {
        pnpm install --frozen-lockfile
        if ($LASTEXITCODE -ne 0) { throw "pnpm install 失败" }
    } finally {
        Pop-Location
    }
}

Write-Output "tine-upstream source ready: $target"
