<#
.SYNOPSIS
    从 .docx 中提取内嵌的 Word / PowerPoint 文件。

.DESCRIPTION
    .docx 是一个 ZIP 容器。现代 Word 会把内嵌的 Office 文件直接放在
    word/embeddings/ 下，例如：

        word/embeddings/Microsoft_Word_Document.docx
        word/embeddings/Microsoft_PowerPoint_Presentation.pptx

    本脚本只使用 .NET 自带的 ZIP 能力，不需要安装 Microsoft Office，
    也不会启动 Word 或修改原文档。

.PARAMETER InputFile
    输入的 .docx 或 .docm 文件。

.PARAMETER OutputFolder
    输出目录。省略时使用输入文件旁边的 <文件名>_embedded。

.EXAMPLE
    .\extract-embedded-office.ps1 "D:\文档\host.docx"

.EXAMPLE
    .\extract-embedded-office.ps1 "D:\文档\host.docx" -OutputFolder "D:\提取结果"
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$InputFile,

    [Parameter(Position = 1)]
    [string]$OutputFolder
)

$ErrorActionPreference = 'Stop'
try {
    # Windows PowerShell 5.1 在中文系统下默认按 GBK 写出 stdout；Shell Commands
    # 固定按 UTF-8 解码，不设置会导致通知里的中文乱码。
    [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
} catch {
    # 无控制台宿主（极少数情况）忽略即可。
}
Add-Type -AssemblyName System.IO.Compression.FileSystem | Out-Null

function Get-OoxmlSuffix {
    param([byte[]]$Bytes)

    $stream = $null
    $archive = $null
    try {
        $stream = [System.IO.MemoryStream]::new($Bytes)
        $archive = [System.IO.Compression.ZipArchive]::new(
            $stream,
            [System.IO.Compression.ZipArchiveMode]::Read
        )
        $names = @($archive.Entries | ForEach-Object { $_.FullName })

        if ($names -contains 'word/document.xml') {
            if ($names -contains 'word/vbaProject.bin') { return '.docm' }
            return '.docx'
        }
        if ($names -contains 'ppt/presentation.xml') {
            if ($names -contains 'ppt/vbaProject.bin') { return '.pptm' }
            return '.pptx'
        }
        return $null
    }
    catch {
        return $null
    }
    finally {
        if ($null -ne $archive) { $archive.Dispose() }
        if ($null -ne $stream) { $stream.Dispose() }
    }
}

function ConvertTo-SafeName {
    param([string]$Name)

    $safe = [regex]::Replace($Name, '[<>:"/\\|?*\x00-\x1F]', '_').Trim().TrimEnd('.')
    if ([string]::IsNullOrWhiteSpace($safe)) { return 'embedded' }
    return $safe
}

function Get-OutputName {
    param(
        [string]$EntryName,
        [string]$Suffix
    )

    $base = ($EntryName -split '/')[-1]
    $oldSuffix = [System.IO.Path]::GetExtension($base)
    $stem = if ($oldSuffix) { $base.Substring(0, $base.Length - $oldSuffix.Length) } else { $base }
    return "$(ConvertTo-SafeName $stem)$Suffix"
}

function Get-UniquePath {
    param(
        [string]$Directory,
        [string]$FileName
    )

    $candidate = Join-Path -Path $Directory -ChildPath $FileName
    if (-not (Test-Path -LiteralPath $candidate)) { return $candidate }

    $stem = [System.IO.Path]::GetFileNameWithoutExtension($FileName)
    $suffix = [System.IO.Path]::GetExtension($FileName)
    $index = 1
    while ($true) {
        $candidate = Join-Path -Path $Directory -ChildPath "$stem-$index$suffix"
        if (-not (Test-Path -LiteralPath $candidate)) { return $candidate }
        $index++
    }
}

function Get-EmbeddedKind {
    param(
        [string]$EntryName,
        [byte[]]$Bytes
    )

    $extension = [System.IO.Path]::GetExtension($EntryName).ToLowerInvariant()

    # 旧版 .doc/.ppt 如果直接作为附件存放，原样复制。
    if ($extension -in @('.doc', '.ppt')) {
        return [pscustomobject]@{ Suffix = $extension; Reason = $null }
    }

    $detected = Get-OoxmlSuffix -Bytes $Bytes
    if ($detected) {
        return [pscustomobject]@{ Suffix = $detected; Reason = $null }
    }

    if ($extension -in @('.docx', '.docm', '.pptx', '.pptm')) {
        return [pscustomobject]@{
            Suffix = $null
            Reason = '扩展名像 Office 文件，但内容不是有效的 OOXML 包'
        }
    }
    if ($extension -eq '.bin') {
        return [pscustomobject]@{
            Suffix = $null
            Reason = '旧版 OLE 二进制对象，需用 Word 打开后另存'
        }
    }
    return [pscustomobject]@{ Suffix = $null; Reason = '不是 Word/PowerPoint 文件' }
}

try {
    $inputPath = (Resolve-Path -LiteralPath $InputFile).Path
    if (-not (Test-Path -LiteralPath $inputPath -PathType Leaf)) {
        throw "找不到输入文件：$InputFile"
    }

    $inputExtension = [System.IO.Path]::GetExtension($inputPath).ToLowerInvariant()
    if ($inputExtension -notin @('.docx', '.docm')) {
        throw '只支持 .docx/.docm；旧版 .doc 请先用 Word 另存为 .docx'
    }

    if ([string]::IsNullOrWhiteSpace($OutputFolder)) {
        $OutputFolder = Join-Path `
            -Path (Split-Path -Parent $inputPath) `
            -ChildPath ("{0}_embedded" -f [System.IO.Path]::GetFileNameWithoutExtension($inputPath))
    }
    $OutputFolder = [System.IO.Path]::GetFullPath($OutputFolder)
    New-Item -ItemType Directory -Force -Path $OutputFolder | Out-Null

    Write-Output "输入：$inputPath"
    Write-Output "输出：$OutputFolder"

    $extracted = 0
    $skipped = [System.Collections.Generic.List[object]]::new()

    $zip = [System.IO.Compression.ZipFile]::OpenRead($inputPath)
    try {
        $entries = @(
            $zip.Entries | Where-Object {
                $_.FullName.StartsWith('word/embeddings/', [System.StringComparison]::OrdinalIgnoreCase) -and
                $_.Name -ne ''
            }
        )

        if ($entries.Count -eq 0) {
            Write-Output '没有找到 word/embeddings/ 下的嵌入对象。'
        }
        else {
            foreach ($entry in $entries) {
                $memory = $null
                try {
                    $entryStream = $entry.Open()
                    $memory = [System.IO.MemoryStream]::new()
                    try {
                        $entryStream.CopyTo($memory)
                    }
                    finally {
                        $entryStream.Dispose()
                    }
                    $bytes = $memory.ToArray()
                }
                catch {
                    $skipped.Add([pscustomobject]@{
                        Name   = $entry.FullName
                        Reason = "读取失败：$($_.Exception.Message)"
                    })
                    continue
                }
                finally {
                    if ($null -ne $memory) { $memory.Dispose() }
                }

                $kind = Get-EmbeddedKind -EntryName $entry.FullName -Bytes $bytes
                if (-not $kind.Suffix) {
                    $skipped.Add([pscustomobject]@{
                        Name   = $entry.FullName
                        Reason = $kind.Reason
                    })
                    continue
                }

                $fileName = Get-OutputName -EntryName $entry.FullName -Suffix $kind.Suffix
                $destination = Get-UniquePath -Directory $OutputFolder -FileName $fileName
                [System.IO.File]::WriteAllBytes($destination, $bytes)
                $extracted++
                Write-Output "提取：$destination"
            }
        }
    }
    finally {
        $zip.Dispose()
    }

    Write-Output ''
    Write-Output "完成：提取了 $extracted 个文件到 $OutputFolder"
    if ($skipped.Count -gt 0) {
        Write-Output "跳过 $($skipped.Count) 个非目标对象："
        foreach ($item in $skipped) {
            Write-Output "  - $($item.Name)：$($item.Reason)"
        }
    }

    if ($extracted -eq 0) { exit 2 }
    exit 0
}
catch {
    Write-Error "错误：$($_.Exception.Message)"
    exit 1
}
