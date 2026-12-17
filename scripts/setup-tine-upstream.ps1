# 初始化 E:\HOME\Code\tine：Tine fork 工作树（在 obsidian-my-obsidian 仓外）。
# 默认只克隆/校验；依赖安装传 -Install，固定到某个 commit 传 -Commit。
# tine-kernel 与 tine-outline-editor 通过相对路径直接引用它；.obsidian-build/ 放内核与前端构建产物。
param(
    [string]$Upstream = "ssh://git@github.com/alvisliu818/tine.git",
    [string]$Commit = "",
    [switch]$Install
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$target = Join-Path $repoRoot "..\..\tine"

if (-not (Test-Path -LiteralPath $target)) {
    git clone --depth 1 --branch master $Upstream $target
    if ($LASTEXITCODE -ne 0) { throw "git clone 失败：$Upstream" }
} elseif (-not (Test-Path -LiteralPath (Join-Path $target ".git"))) {
    throw "目录已存在但不是 Git 工作树：$target"
} else {
    Write-Output "tine-upstream already exists: $target"
}

# 上游夹具里有超过 MAX_PATH 的文件名
git -C $target config core.longpaths true

# 仓外构建产物目录（.obsidian-build/）不进入 fork 的 git 状态
$exclude = Join-Path $target ".git\info\exclude"
if (-not (Select-String -LiteralPath $exclude -Pattern '^\.obsidian-build/$' -Quiet -ErrorAction SilentlyContinue)) {
    Add-Content -LiteralPath $exclude -Value ".obsidian-build/"
}

if ($Commit) {
    git -C $target fetch --depth 1 origin $Commit
    if ($LASTEXITCODE -ne 0) { throw "git fetch 失败：$Commit" }
    git -C $target checkout -q --detach FETCH_HEAD
    if ($LASTEXITCODE -ne 0) { throw "git checkout 失败：$Commit" }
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

Write-Output "tine-upstream ready: $(git -C $target log -1 --format='%h %s')"
