param(
    [Parameter(Mandatory = $true)][string]$InputPath,
    [Parameter(Mandatory = $true)][string]$OutDir,
    [int]$Width = 1600
)
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$alreadyRunning = $null -ne (Get-Process POWERPNT -ErrorAction SilentlyContinue)
$ppt = New-Object -ComObject PowerPoint.Application
$pres = $null
try {
    if (-not $alreadyRunning) {
        try { $ppt.Visible = $false } catch { }
    }
    # ReadOnly=true, Untitled=false, WithWindow=false: no UI for the deck itself.
    $pres = $ppt.Presentations.Open($InputPath, $true, $false, $false)
    $slideW = [double]$pres.PageSetup.SlideWidth
    $slideH = [double]$pres.PageSetup.SlideHeight
    $targetW = [int]$Width
    $targetH = [int][math]::Round($targetW * $slideH / $slideW)
    if ($targetH -le 0) { $targetH = [int][math]::Round($targetW * 9 / 16) }
    $pres.Export($OutDir, 'PNG', $targetW, $targetH)
    Write-Output ("OK {0}x{1}" -f $targetW, $targetH)
}
finally {
    if ($null -ne $pres) {
        try { $pres.Close() } catch { }
    }
    if (-not $alreadyRunning) {
        try { $ppt.Quit() } catch { }
    }
    [System.Runtime.InteropServices.Marshal]::ReleaseComObject($ppt) | Out-Null
}
