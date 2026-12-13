# Tine Dev Fast supervisor
#
# Owns this run's lifetime: Vite and the Tine desktop process are started inside
# one Windows Job Object with JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE.
#   - Close the Tine window: normal return, the job handle closes, Vite stops.
#   - Close the console window / Ctrl+C / kill this process: the kernel releases
#     the job handle, so Tine and Vite are terminated together.
# Either direction leaves no orphan process behind.
#
# Keep this file ASCII-only: it is started by Windows PowerShell 5.1, which reads
# BOM-less .ps1 files with the ANSI code page.

[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$TreeRoot,
  [Parameter(Mandatory = $true)][string]$ExePath,
  [Parameter(Mandatory = $true)][string]$ViteJs,
  [int]$VitePort = 5181,
  [string]$ViteOut = '',
  [string]$ViteErr = ''
)

$ErrorActionPreference = 'Stop'

# The job is configured entirely in C#: mutating a nested struct field from
# PowerShell would only touch a boxed copy and silently leave LimitFlags at 0.
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class TineJobObject
{
    private const int JobObjectExtendedLimitInformation = 9;
    private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr hJob, int infoClass, IntPtr lpJobObjectInfo, uint cbJobObjectInfoLength);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr hObject);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, int dwProcessId);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IO_COUNTERS
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    public static IntPtr CreateKillOnCloseJob()
    {
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero)
            throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateJobObject failed");

        var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;

        int size = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
        IntPtr buffer = Marshal.AllocHGlobal(size);
        try
        {
            Marshal.StructureToPtr(info, buffer, false);
            if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, buffer, (uint)size))
            {
                int error = Marshal.GetLastWin32Error();
                CloseHandle(job);
                throw new Win32Exception(error, "SetInformationJobObject failed");
            }
        }
        finally
        {
            Marshal.FreeHGlobal(buffer);
        }
        return job;
    }

    public static void Close(IntPtr job)
    {
        if (job != IntPtr.Zero)
            CloseHandle(job);
    }

    // Explicit assignment by PID. Job inheritance from the parent is not relied
    // on: under an outer job (IDE terminal, sandbox, CI) children may break away
    // silently, so every child is attached right after it starts.
    public static bool AssignProcessId(IntPtr job, int processId)
    {
        IntPtr process = OpenProcess(0x0100 | 0x0001, false, processId); // SET_QUOTA | TERMINATE
        if (process == IntPtr.Zero)
            return false;
        try
        {
            return AssignProcessToJobObject(job, process);
        }
        finally
        {
            CloseHandle(process);
        }
    }
}
'@

function Wait-ViteReady([int]$Port, [int]$TimeoutSeconds) {
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    try {
      $response = Invoke-WebRequest -Uri ("http://localhost:{0}/" -f $Port) -UseBasicParsing -TimeoutSec 1
      if ($response.StatusCode -ge 200) { return $true }
    } catch {
    }
    Start-Sleep -Milliseconds 400
  }
  return $false
}

$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCommand) {
  Write-Host 'Node.js was not found in PATH. Tine needs Node.js 22.13 or newer.'
  exit 1
}
$nodeExe = $nodeCommand.Source

# Both children are attached to the job explicitly right after they start, so
# closing the console takes Vite and Tine down with it.
$job = [TineJobObject]::CreateKillOnCloseJob()
try {
  $viteArgs = @{ FilePath = $nodeExe; ArgumentList = @($ViteJs, '--port', "$VitePort", '--strictPort'); WorkingDirectory = $TreeRoot; PassThru = $true; WindowStyle = 'Hidden' }
  if ($ViteOut) { $viteArgs['RedirectStandardOutput'] = $ViteOut }
  if ($ViteErr) { $viteArgs['RedirectStandardError'] = $ViteErr }
  $vite = Start-Process @viteArgs
  if (-not [TineJobObject]::AssignProcessId($job, $vite.Id)) {
    Write-Warning ("Could not attach Vite (PID {0}) to the job." -f $vite.Id)
  }
  Write-Host ("Vite started (PID {0}) on port {1}." -f $vite.Id, $VitePort)

  if (-not (Wait-ViteReady $VitePort 40)) {
    Write-Host ("Vite did not become ready on port {0}." -f $VitePort)
    if ($ViteErr -and (Test-Path $ViteErr)) { Get-Content $ViteErr }
    if ($ViteOut -and (Test-Path $ViteOut)) { Get-Content $ViteOut }
    exit 1
  }
  Write-Host ("Vite ready on http://localhost:{0}" -f $VitePort)

  # Node may re-exec through a shim, so attach whoever actually owns the port.
  $listeners = Get-NetTCPConnection -LocalPort $VitePort -State Listen -ErrorAction SilentlyContinue
  foreach ($listener in $listeners) {
    if ($listener.OwningProcess -eq $vite.Id) { continue }
    $owner = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $listener.OwningProcess) -ErrorAction SilentlyContinue
    if (-not $owner -or $owner.CommandLine -notlike ('*' + $TreeRoot + '\node_modules*vite*')) { continue }
    [TineJobObject]::AssignProcessId($job, [int]$listener.OwningProcess) | Out-Null
  }

  Write-Host 'Launching prebuilt Tine debug binary...'
  Write-Host 'Close Tine to stop Vite, or close this window to stop Tine and Vite together.'
  Write-Host ''

  # The debug binary is a console-subsystem exe (main.rs keeps the console in
  # debug builds so logs stay readable). Launched through the shell it would get
  # a second black console next to this window, so start it in this console and
  # let its stdout/stderr land here.
  $app = Start-Process -FilePath $ExePath -WorkingDirectory $TreeRoot -NoNewWindow -PassThru
  if (-not [TineJobObject]::AssignProcessId($job, $app.Id)) {
    Write-Warning ("Could not attach Tine (PID {0}) to the job." -f $app.Id)
  }
  $app.WaitForExit()
  exit $app.ExitCode
} finally {
  # Closing the handle triggers KILL_ON_JOB_CLOSE: Vite, WebView2 children and
  # any leftover Tine process are terminated with it.
  [TineJobObject]::Close($job)
}
