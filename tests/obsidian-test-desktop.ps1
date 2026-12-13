# Launch the Obsidian TEST vault (E:\HOME\Local\logseq-e2e-vault) on its own
# Windows virtual desktop and NEVER switch the user's current desktop.
#
#   pwsh -File tests/obsidian-test-desktop.ps1            # status only
#   pwsh -File tests/obsidian-test-desktop.ps1 -Open      # ensure desktop + window
#   pwsh -File tests/obsidian-test-desktop.ps1 -Close     # close only the test instance
#
# The window is identified by the vault name in its title, so a running main
# vault instance is never touched. ASCII only (Windows PowerShell 5.1 reads
# BOM-less files as GBK).

param(
    [switch]$Open,
    [switch]$Close
)

$ErrorActionPreference = "Stop"

$TestVault = "E:\HOME\Local\logseq-e2e-vault"
$ProfileDir = "E:\HOME\Local\logseq-e2e-obsidian-profile"
$DesktopName = "obsidian-tine-test"
$ObsidianExe = "D:\programs\Obsidian\Obsidian.exe"
$CdpPort = 9261

try {
    Import-Module VirtualDesktop -ErrorAction Stop
} catch {
    $candidates = @(
        (Join-Path $env:USERPROFILE "Documents\PowerShell\Modules\VirtualDesktop\*\VirtualDesktop.psd1"),
        (Join-Path $env:USERPROFILE "Documents\WindowsPowerShell\Modules\VirtualDesktop\*\VirtualDesktop.psd1")
    )
    $manifest = Get-ChildItem -Path $candidates -ErrorAction SilentlyContinue |
        Sort-Object FullName -Descending | Select-Object -First 1
    if (-not $manifest) { throw }
    Import-Module $manifest.FullName -ErrorAction Stop
}

function Get-CurrentIndex {
    return [VirtualDesktop.Desktop]::FromDesktop([VirtualDesktop.Desktop]::Current)
}

function Get-TestDesktop {
    $count = [VirtualDesktop.Desktop]::Count
    for ($i = 0; $i -lt $count; $i++) {
        $d = [VirtualDesktop.Desktop]::FromIndex($i)
        if ([VirtualDesktop.Desktop]::DesktopNameFromDesktop($d) -eq $DesktopName) { return $d }
    }
    return $null
}

if (-not ("TineObsWin" -as [type])) {
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public class TineObsWin {
    public delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);

    public static long[] FindByTitle(string titlePart) {
        var pids = new HashSet<uint>();
        foreach (var p in Process.GetProcessesByName("Obsidian")) pids.Add((uint)p.Id);
        var list = new List<long>();
        EnumWindows((h, l) => {
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            if (!pids.Contains(pid)) return true;
            var sb = new StringBuilder(512);
            GetWindowText(h, sb, 512);
            if (IsWindowVisible(h) && sb.ToString().Contains(titlePart)) list.Add(h.ToInt64());
            return true;
        }, IntPtr.Zero);
        return list.ToArray();
    }
}
'@
}

function Get-TestWindows {
    return @([TineObsWin]::FindByTitle("logseq-e2e-vault"))
}

$currentBefore = Get-CurrentIndex
$desktop = Get-TestDesktop
$windows = Get-TestWindows

Write-Host ("[desktop] count={0} current={1}" -f [VirtualDesktop.Desktop]::Count, $currentBefore)
Write-Host ("[desktop] {0} = {1}" -f $DesktopName, $(if ($desktop) { "index " + [VirtualDesktop.Desktop]::FromDesktop($desktop) } else { "NOT FOUND" }))
Write-Host ("[window ] test vault windows = {0}" -f $windows.Count)

if ($Close) {
    $conn = Get-NetTCPConnection -LocalPort $CdpPort -State Listen -ErrorAction SilentlyContinue
    if ($conn) {
        foreach ($owner in ($conn | Select-Object -ExpandProperty OwningProcess -Unique)) {
            try { Stop-Process -Id $owner -Force -ErrorAction SilentlyContinue } catch { }
        }
    }
    Write-Host "[close] test instance stopped"
}

if ($Open) {
    if (-not $desktop) {
        $desktop = [VirtualDesktop.Desktop]::Create()
        try { Set-DesktopName -Desktop $desktop -Name $DesktopName } catch { }
        Write-Host ("[desktop] created {0}" -f $DesktopName)
    }
    if ($windows.Count -eq 0) {
        Write-Host "[window ] launching test vault (may blink briefly on the current desktop)"
        Start-Process -FilePath $ObsidianExe -ArgumentList @(
            "--user-data-dir=`"$ProfileDir`"",
            "--remote-debugging-port=$CdpPort"
        )
        for ($i = 0; $i -lt 120; $i++) {
            Start-Sleep -Milliseconds 500
            $windows = Get-TestWindows
            if ($windows.Count -gt 0) { break }
        }
    }
    foreach ($h in $windows) {
        try { $desktop.MoveWindow([IntPtr]$h) } catch { Write-Host ("[window ] move failed: {0}" -f $_.Exception.Message) }
    }
    Start-Sleep -Milliseconds 400
    Write-Host ("[window ] moved {0} window(s) to {1}" -f $windows.Count, $DesktopName)
}

$currentAfter = Get-CurrentIndex
if ($currentAfter -ne $currentBefore) {
    Write-Host ("[FAIL] current desktop changed {0} -> {1}" -f $currentBefore, $currentAfter)
    exit 1
}
Write-Host ("[ok] current desktop unchanged = {0}" -f $currentAfter)
exit 0
