# 重建 modules/tine-kernel/vendor/tine：浅克隆 + 稀疏检出。
# 只取内核编译需要的 crate 与两份 JSON；不复制整个上游工作树。
# 上游工作仓库位于 E:\HOME\Code\tine（仓库根目录，不再有 tine\tine 旧路径）。
param(
    [string]$Upstream = "E:\HOME\Code\tine",
    [string]$Commit = "ec5b6c7943bf7f3ef6a59643b45762eefa1c08b4"
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$target = Join-Path $repoRoot "modules\tine-kernel\vendor\tine"

if (-not (Test-Path -LiteralPath $Upstream)) {
    throw "Tine 上游仓库不存在：$Upstream"
}

if (Test-Path $target) {
    $item = Get-Item $target -Force
    if ($item.LinkType -eq "Junction") {
        cmd /c rmdir "$target"
    } else {
        Remove-Item -Recurse -Force $target
    }
}

New-Item -ItemType Directory -Force $target | Out-Null
Push-Location $target
try {
    git init -q
    git remote add origin "file:///$($Upstream -replace '\\','/')"
    # 浅拉指定 commit：只要这一个快照，不下载整段历史
    git -c protocol.file.allow=always fetch --depth 1 origin $Commit
    git checkout -q FETCH_HEAD
    # 上游夹具里有超过 MAX_PATH 的文件名
    git config core.longpaths true
    git -c core.longpaths=true checkout -f FETCH_HEAD
    git sparse-checkout set --no-cone `
        "/Cargo.toml" "/Cargo.lock" "/rust-toolchain*" "/crates/" `
        "/src-tauri/external-link-schemes.json" "/fixtures/html-sanitize-policy.json"
    Write-Output "vendor/tine ready at $Commit"
} finally {
    Pop-Location
}
