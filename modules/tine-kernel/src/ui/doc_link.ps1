# Tine 内核 · 链接文件窗口（由 tine-kernel.exe 拉起，不单独使用）
#
# -Mode doc   : 「链接已有笔记 / 新建笔记」两个页签，生成 <笔记>.tinelink
# -Mode block : 左选笔记、右选块，生成 <笔记>--<块 id>.tinelink
# 数据全部走内核 HTTP 面（tine.linkfile.*），与插件里看到的清单同一口径。

param(
    [Parameter(Mandatory = $true)][string]$Base,
    [string]$Token = "",
    [string]$Vault = "",
    [ValidateSet("doc", "block")][string]$Mode = "doc",
    [int]$Tab = 1,
    [string]$Snapshot = ""
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
try { [System.Windows.Forms.Application]::SetHighDpiMode(1) } catch { }

Add-Type -Namespace TineK -Name Native -MemberDefinition @'
[DllImport("user32.dll", CharSet = CharSet.Unicode)]
public static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, string lParam);
'@

$script:Headers = @{}
if ($Token) { $script:Headers["x-kernel-token"] = $Token }
$script:Pages = @()
$script:Blocks = @()
$script:Dirs = @()
$script:Query = ""
$script:Typing = $false
$script:SelectedPage = $null
$script:SelectedBlock = $null
# 默认停在「新建笔记」：笔记清单要解析整个库，首次拉取有明显卡顿，
# 只有用户真的切到「链接已有笔记」时才加载（见 Ensure-Pages）。
$script:PagesLoaded = $false
$script:DirBoxRef = $null

# 窗口没有控制台，出问题时只能靠这份日志（放在 %LOCALAPPDATA%\TineKernelUi）。
$script:LogPath = Join-Path $env:LOCALAPPDATA "TineKernelUi\doc-link.log"
function Write-Log {
    param([string]$Text)
    try {
        $line = "{0} {1}{2}" -f (Get-Date -Format "HH:mm:ss.fff"), $Text, [Environment]::NewLine
        [System.IO.File]::AppendAllText($script:LogPath, $line, [System.Text.Encoding]::UTF8)
    } catch { }
}

function Invoke-Kernel {
    param([string]$Op, [hashtable]$Payload)
    $json = if ($null -eq $Payload) { "{}" } else { $Payload | ConvertTo-Json -Depth 8 -Compress }
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
    try {
        $reply = Invoke-RestMethod -Uri "$Base/api/$Op" -Method Post -Headers $script:Headers `
            -ContentType "application/json; charset=utf-8" -Body $bytes -TimeoutSec 30
    } catch {
        throw "内核请求失败：$($_.Exception.Message)"
    }
    if (-not $reply.ok) { throw [string]$reply.error }
    Write-Log "op $Op ok"
    return $reply.data
}

$font = New-Object System.Drawing.Font("Microsoft YaHei UI", 9)
$fontSmall = New-Object System.Drawing.Font("Microsoft YaHei UI", 8.5)

$form = New-Object System.Windows.Forms.Form
$form.Font = $font
$form.StartPosition = "CenterScreen"
$form.TopMost = $true
$form.MinimizeBox = $false
$form.MaximizeBox = $false
$form.AutoScaleMode = "Dpi"
if ($Mode -eq "block") {
    $form.Text = "链接到笔记里的块"
    $form.ClientSize = New-Object System.Drawing.Size(880, 560)
    $form.MinimumSize = New-Object System.Drawing.Size(780, 480)
} else {
    $form.Text = "生成文档链接文件"
    $form.ClientSize = New-Object System.Drawing.Size(780, 540)
    $form.MinimumSize = New-Object System.Drawing.Size(680, 440)
}

# ── 控件：先放主区域，再放贴边面板（WinForms 按 z 序逆序布局）─────────────
$main = New-Object System.Windows.Forms.Panel
$main.Dock = "Fill"
$main.Padding = New-Object System.Windows.Forms.Padding(12, 8, 12, 4)
$form.Controls.Add($main)

$bottom = New-Object System.Windows.Forms.Panel
$bottom.Dock = "Bottom"
$bottom.Height = 54
$bottom.Padding = New-Object System.Windows.Forms.Padding(14, 10, 12, 10)
$form.Controls.Add($bottom)

$status = New-Object System.Windows.Forms.Label
$status.AutoSize = $false
$status.Dock = "Fill"
$status.TextAlign = "MiddleLeft"
$status.ForeColor = [System.Drawing.Color]::FromArgb(90, 90, 90)
$status.Text = if ($Mode -eq "block") { "正在读取库内笔记…" } else { "填标题后点「创建并复制链接」" }
$bottom.Controls.Add($status)

$close = New-Object System.Windows.Forms.Button
$close.Text = "关闭"
$close.Width = 76
$close.Height = 30
$close.Dock = "Right"
$bottom.Controls.Add($close)

$primary = New-Object System.Windows.Forms.Button
$primary.Text = if ($Mode -eq "block") { "生成块链接文件" } else { "复制链接文件" }
$primary.Width = 132
$primary.Height = 30
$primary.Dock = "Right"
$primary.Enabled = $false
$bottom.Controls.Add($primary)

function Set-Status {
    param([string]$Text, [string]$Kind = "info")
    $status.Text = $Text
    switch ($Kind) {
        "ok" { $status.ForeColor = [System.Drawing.Color]::FromArgb(20, 120, 60) }
        "warn" { $status.ForeColor = [System.Drawing.Color]::FromArgb(180, 90, 0) }
        "error" { $status.ForeColor = [System.Drawing.Color]::FromArgb(190, 40, 40) }
        default { $status.ForeColor = [System.Drawing.Color]::FromArgb(90, 90, 90) }
    }
    [System.Windows.Forms.Application]::DoEvents()
}

function New-List {
    param([string[]]$Columns, [int[]]$Widths)
    $view = New-Object System.Windows.Forms.ListView
    $view.View = "Details"
    $view.FullRowSelect = $true
    $view.MultiSelect = $false
    $view.HideSelection = $false
    $view.GridLines = $false
    $view.HeaderStyle = "Nonclickable"
    for ($i = 0; $i -lt $Columns.Count; $i++) {
        $null = $view.Columns.Add($Columns[$i], $Widths[$i])
    }
    return $view
}

function Add-Cue {
    param($Box, [string]$Text)
    try { [void][TineK.Native]::SendMessage($Box.Handle, 0x1501, [IntPtr]0, $Text) } catch { }
}

function Fill-Pages {
    param($View)
    $View.BeginUpdate()
    $View.Items.Clear()
    foreach ($page in $script:Pages) {
        $item = New-Object System.Windows.Forms.ListViewItem([string]$page.title)
        $null = $item.SubItems.Add([string]$page.dir)
        $item.Tag = $page
        $null = $View.Items.Add($item)
    }
    $View.EndUpdate()
    Write-Log ("fill pages items={0} of pages={1}" -f $View.Items.Count, $script:Pages.Count)
    if ($View.Items.Count -gt 0) { $View.Items[0].Selected = $true }
}

function Load-Pages {
    Set-Status "正在读取库内笔记…"
    $data = Invoke-Kernel "tine.linkfile.pages" @{ query = $script:Query; limit = 500 }
    $script:Pages = @($data.pages)
    $script:PagesLoaded = $true
    if ($null -ne $data.dirs) { $script:Dirs = @($data.dirs) }
    if ($script:DirBoxRef -and $script:DirBoxRef.Items.Count -eq 0) {
        foreach ($dir in $script:Dirs) { $null = $script:DirBoxRef.Items.Add([string]$dir) }
    }
    if ($script:Query) {
        Set-Status ("共 {0} 篇笔记（按 {1} 筛选）" -f $script:Pages.Count, $script:Query)
    } else {
        Set-Status ("共 {0} 篇笔记" -f $script:Pages.Count)
    }
}

# 惰性加载：只有切到「链接已有笔记」时才拉清单，避免打开窗口就卡住。
# 用户在同一窗口内反复切页签只加载一次；新建笔记后清空 PagesLoaded 让它下次刷新。
function Ensure-Pages {
    param($View)
    if ($script:PagesLoaded) { return }
    Load-Pages
    Fill-Pages $View
}

function Load-Blocks {
    param([string]$PagePath)
    $script:Blocks = @()
    $blockView.BeginUpdate()
    $blockView.Items.Clear()
    $blockView.EndUpdate()
    if (-not $PagePath) { return }
    Set-Status "正在解析页面里的块…"
    $data = Invoke-Kernel "tine.linkfile.blocks" @{ page = $PagePath }
    $script:Blocks = @($data.blocks)
    $blockView.BeginUpdate()
    foreach ($block in $script:Blocks) {
        $preview = [string]$block.text
        if ($preview.Length -gt 120) { $preview = $preview.Substring(0, 120) + "…" }
        $item = New-Object System.Windows.Forms.ListViewItem($preview)
        $null = $item.SubItems.Add([string]$block.kind)
        $null = $item.SubItems.Add([string]$block.line)
        $item.Tag = $block
        $null = $blockView.Items.Add($item)
    }
    $blockView.EndUpdate()
    if ($blockView.Items.Count -gt 0) {
        $blockView.Items[0].Selected = $true
        $script:SelectedBlock = $blockView.Items[0].Tag
    }
    Set-Status ("{0}：{1} 个块" -f (Split-Path $PagePath -Leaf), $script:Blocks.Count)
}

# 复制的是「文件」而不是路径文本：粘贴到资源管理器/思源笔记附件目录会落一个
# .tinelink 文件（CF_HDROP），与思源 tray-doc-link.ps1 的 Set-Clipboard -Path 一致。
function Copy-FileToClipboard {
    param([string]$File)
    for ($attempt = 0; $attempt -lt 3; $attempt++) {
        try {
            Set-Clipboard -Path $File
            return $true
        } catch {
            Start-Sleep -Milliseconds 220
        }
    }
    return $false
}

function New-LinkFile {
    param([string]$Page, [string]$Block = "", [string]$BlockText = "")
    if (-not $Page) { Set-Status "先选一篇笔记" "warn"; return }
    $payload = @{ page = $Page; record = $true }
    if ($Block) {
        $payload.block = $Block
        if ($BlockText) { $payload.text = $BlockText }
    }
    $primary.Enabled = $false
    try {
        Set-Status "正在生成链接文件…"
        $data = Invoke-Kernel "tine.linkfile.create" $payload
        # path 是库内相对路径，Set-Clipboard 需要绝对路径；内核同时回 abs。
        $file = if ($data.abs) { [string]$data.abs } else { [string]$data.path }
        $copied = Copy-FileToClipboard $file
        $message = if ($copied) {
            "已生成并复制链接文件：{0}（到目标文件夹 Ctrl+V 粘贴）" -f $file
        } else {
            "已生成：{0}（复制文件失败，可手动拖出）" -f $file
        }
        if ($data.recordError) { $message += "（页面只读，属性未更新）" }
        Set-Status $message $(if ($data.recordError -or -not $copied) { "warn" } else { "ok" })
    } catch {
        Set-Status $_.Exception.Message "error"
    } finally {
        $primary.Enabled = $true
    }
}

function Start-Debounce {
    param($Box)
    $script:Query = $Box.Text
    $script:Debounce.Stop()
    $script:Debounce.Start()
}

# ── doc 模式：两个页签 ─────────────────────────────────────────────────
if ($Mode -ne "block") {
    $tabs = New-Object System.Windows.Forms.TabControl
    $tabs.Dock = "Fill"
    $main.Controls.Add($tabs)

    $tabLink = New-Object System.Windows.Forms.TabPage
    $tabLink.Text = "链接已有笔记"
    $tabLink.Padding = New-Object System.Windows.Forms.Padding(10, 10, 10, 8)
    $tabLink.UseVisualStyleBackColor = $true
    $tabs.Controls.Add($tabLink)

    $pageView = New-List @("笔记", "文件夹") @(420, 250)
    $pageView.Dock = "Fill"
    $tabLink.Controls.Add($pageView)

    $gap = New-Object System.Windows.Forms.Panel
    $gap.Dock = "Top"
    $gap.Height = 8
    $tabLink.Controls.Add($gap)

    $search = New-Object System.Windows.Forms.TextBox
    $search.Dock = "Top"
    $tabLink.Controls.Add($search)

    $tabNew = New-Object System.Windows.Forms.TabPage
    $tabNew.Text = "新建笔记"
    $tabNew.Padding = New-Object System.Windows.Forms.Padding(18, 16, 18, 14)
    $tabNew.UseVisualStyleBackColor = $true
    $tabs.Controls.Add($tabNew)

    $dirLabel = New-Object System.Windows.Forms.Label
    $dirLabel.Text = "放在哪个文件夹（可留空＝库根目录）"
    $dirLabel.AutoSize = $true
    $dirLabel.Location = New-Object System.Drawing.Point(18, 18)
    $tabNew.Controls.Add($dirLabel)

    $dirBox = New-Object System.Windows.Forms.ComboBox
    $dirBox.Location = New-Object System.Drawing.Point(18, 44)
    $dirBox.Width = 480
    $dirBox.DropDownStyle = "DropDown"
    $dirBox.Sorted = $true
    $tabNew.Controls.Add($dirBox)
    $script:DirBoxRef = $dirBox

    $titleLabel = New-Object System.Windows.Forms.Label
    $titleLabel.Text = "笔记标题"
    $titleLabel.AutoSize = $true
    $titleLabel.Location = New-Object System.Drawing.Point(18, 84)
    $tabNew.Controls.Add($titleLabel)

    $titleBox = New-Object System.Windows.Forms.TextBox
    $titleBox.Location = New-Object System.Drawing.Point(18, 110)
    $titleBox.Width = 480
    $tabNew.Controls.Add($titleBox)

    $hint = New-Object System.Windows.Forms.Label
    $hint.AutoSize = $false
    $hint.Size = New-Object System.Drawing.Size(620, 54)
    $hint.Location = New-Object System.Drawing.Point(18, 152)
    $hint.Font = $fontSmall
    $hint.ForeColor = [System.Drawing.Color]::FromArgb(110, 110, 110)
    $hint.Text = "先建一篇空白 Markdown，再在它旁边生成同名的 .tinelink 链接文件，并把这个链接文件复制到剪贴板；到目标文件夹 Ctrl+V 粘贴即可。"
    $tabNew.Controls.Add($hint)

    $createBtn = New-Object System.Windows.Forms.Button
    $createBtn.Text = "创建并复制链接"
    $createBtn.Width = 146
    $createBtn.Height = 30
    $createBtn.Location = New-Object System.Drawing.Point(18, 216)
    $tabNew.Controls.Add($createBtn)

    $script:Debounce = New-Object System.Windows.Forms.Timer
    $script:Debounce.Interval = 220
    $script:Debounce.Add_Tick({
            $script:Debounce.Stop()
            $script:Typing = $false
            try {
                Load-Pages
                Fill-Pages $pageView
                $script:SelectedPage = $null
                $primary.Enabled = $false
            } catch { Set-Status $_.Exception.Message "error" }
        })

    $search.Add_TextChanged({ Start-Debounce $search })
    $pageView.Add_SelectedIndexChanged({
            if ($pageView.SelectedItems.Count -eq 0) { return }
            $script:SelectedPage = $pageView.SelectedItems[0].Tag
            $primary.Enabled = $true
        })
    $pageView.Add_DoubleClick({
            if ($script:SelectedPage) { New-LinkFile ([string]$script:SelectedPage.path) }
        })
    $pageView.Add_KeyDown({
            param($sender, $event)
            if ($event.KeyCode -eq "Return" -and $script:SelectedPage) {
                $event.Handled = $true
                New-LinkFile ([string]$script:SelectedPage.path)
            }
        })
    $primary.Add_Click({
            if ($script:SelectedPage) { New-LinkFile ([string]$script:SelectedPage.path) }
            else { Set-Status "先选一篇笔记" "warn" }
        })
    $createBtn.Add_Click({
            $folder = [string]$dirBox.Text
            $title = $titleBox.Text
            if (-not $title.Trim()) { Set-Status "先写一个标题" "warn"; return }
            try {
                Set-Status "正在新建笔记…"
                $made = Invoke-Kernel "tine.linkfile.newPage" @{ folder = $folder; title = $title }
                $titleBox.Text = ""
                # 清单里现在多了一篇新笔记；等用户切到「链接已有笔记」时再刷新，
                # 不在创建这一步同步整库清单（那会卡住窗口）。
                $script:PagesLoaded = $false
                New-LinkFile ([string]$made.path)
            } catch { Set-Status $_.Exception.Message "error" }
        })
    $tabs.Add_SelectedIndexChanged({
            if ($tabs.SelectedIndex -eq 0) {
                try {
                    Ensure-Pages $pageView
                    if ($pageView.Items.Count -gt 0 -and -not $script:SelectedPage) {
                        $script:SelectedPage = $pageView.Items[0].Tag
                    }
                    $primary.Enabled = ($null -ne $script:SelectedPage)
                } catch { Set-Status $_.Exception.Message "error" }
            } else {
                $primary.Enabled = $false
                Set-Status "填标题后点「创建并复制链接」"
            }
        })
} else {
    # ── block 模式：左笔记、右块 ───────────────────────────────────────
    $split = New-Object System.Windows.Forms.SplitContainer
    $split.Dock = "Fill"
    $split.SplitterWidth = 6
    $main.Controls.Add($split)
    $split.Panel1.Padding = New-Object System.Windows.Forms.Padding(0, 30, 4, 0)
    $split.Panel2.Padding = New-Object System.Windows.Forms.Padding(4, 30, 0, 0)

    $pageView = New-List @("笔记", "文件夹") @(190, 90)
    $pageView.Dock = "Fill"
    $split.Panel1.Controls.Add($pageView)

    $blockView = New-List @("块", "类型", "行") @(360, 66, 44)
    $blockView.Dock = "Fill"
    $split.Panel2.Controls.Add($blockView)

    $search = New-Object System.Windows.Forms.TextBox
    $search.Dock = "Top"
    $split.Panel1.Controls.Add($search)

    $blockSearch = New-Object System.Windows.Forms.TextBox
    $blockSearch.Dock = "Top"
    $split.Panel2.Controls.Add($blockSearch)

    $script:Debounce = New-Object System.Windows.Forms.Timer
    $script:Debounce.Interval = 220
    $script:Debounce.Add_Tick({
            $script:Debounce.Stop()
            $script:Typing = $false
            try {
                Load-Pages
                $split.BeginInit()
                Fill-Pages $pageView
                $split.EndInit()
                $primary.Enabled = $false
            } catch { Set-Status $_.Exception.Message "error" }
        })

    $search.Add_TextChanged({ Start-Debounce $search })
    $blockSearch.Add_TextChanged({
            $needle = $blockSearch.Text.Trim()
            foreach ($item in $blockView.Items) {
                $hay = [string]$item.Text
                $item.ForeColor = if (-not $needle -or $hay.Contains($needle)) {
                    [System.Drawing.Color]::Black
                } else { [System.Drawing.Color]::FromArgb(170, 170, 170) }
            }
        })
    $pageView.Add_SelectedIndexChanged({
            if ($pageView.SelectedItems.Count -eq 0) { return }
            $script:SelectedPage = $pageView.SelectedItems[0].Tag
            try { Load-Blocks ([string]$script:SelectedPage.path) } catch { Set-Status $_.Exception.Message "error" }
        })
    $blockView.Add_SelectedIndexChanged({
            if ($blockView.SelectedItems.Count -eq 0) { return }
            $script:SelectedBlock = $blockView.SelectedItems[0].Tag
            $primary.Enabled = $true
        })
    $blockView.Add_DoubleClick({
            if ($script:SelectedPage -and $script:SelectedBlock) {
                New-LinkFile ([string]$script:SelectedPage.path) ([string]$script:SelectedBlock.id) ([string]$script:SelectedBlock.text)
            }
        })
    $blockView.Add_KeyDown({
            param($sender, $event)
            if ($event.KeyCode -eq "Return" -and $script:SelectedPage -and $script:SelectedBlock) {
                $event.Handled = $true
                New-LinkFile ([string]$script:SelectedPage.path) ([string]$script:SelectedBlock.id) ([string]$script:SelectedBlock.text)
            }
        })
    $primary.Add_Click({
            if ($script:SelectedPage -and $script:SelectedBlock) {
                New-LinkFile ([string]$script:SelectedPage.path) ([string]$script:SelectedBlock.id) ([string]$script:SelectedBlock.text)
            } else { Set-Status "先选一篇笔记，再选一个块" "warn" }
        })
}

$close.Add_Click({ $form.Close() })

$form.Add_Shown({
        Add-Cue $search "搜索笔记标题或路径…"
        if ($Mode -eq "block") {
            Add-Cue $blockSearch "在当前笔记里搜块…"
            $split.SplitterDistance = 300
        }
        try {
            if ($Mode -eq "block") {
                Load-Pages
                Fill-Pages $pageView
                if ($blockView.Items.Count -eq 0 -and $pageView.Items.Count -gt 0) {
                    $script:SelectedPage = $pageView.Items[0].Tag
                    Load-Blocks ([string]$script:SelectedPage.path)
                }
                $search.Focus() | Out-Null
            } elseif ($Tab -eq 0) {
                # 只有明确要求「链接已有笔记」时才在打开窗口时拉清单。
                $tabs.SelectedIndex = 0
                Ensure-Pages $pageView
                $primary.Enabled = ($null -ne $script:SelectedPage)
                $search.Focus() | Out-Null
            } else {
                # 默认「新建笔记」：不碰整库清单，窗口立刻可用。
                $tabs.SelectedIndex = 1
                $primary.Enabled = $false
                Set-Status "填标题后点「创建并复制链接」"
                $titleBox.Focus() | Out-Null
            }
        } catch {
            Write-Log ("shown error: {0}" -f $_.Exception.Message)
            Set-Status $_.Exception.Message "error"
        }
        if ($Snapshot) {
            $script:ShotTimer = New-Object System.Windows.Forms.Timer
            $script:ShotTimer.Interval = 1100
            $script:ShotTimer.Add_Tick({
                    $script:ShotTimer.Stop()
                    try {
                        $bmp = New-Object System.Drawing.Bitmap($form.Width, $form.Height)
                        $form.DrawToBitmap($bmp, (New-Object System.Drawing.Rectangle(0, 0, $form.Width, $form.Height)))
                        $bmp.Save($Snapshot, [System.Drawing.Imaging.ImageFormat]::Png)
                        $bmp.Dispose()
                    } catch { }
                    $form.Close()
                })
            $script:ShotTimer.Start()
        }
    })

[void]$form.ShowDialog()