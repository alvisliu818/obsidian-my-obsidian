# 生成 .tinelink 文件类型图标（多尺寸 ICO，PNG 压缩条目）。
# 用法：pwsh -File assets/make-tinelink-icon.ps1
Add-Type -AssemblyName System.Drawing

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$outIco = Join-Path $PSScriptRoot 'tinelink.ico'
$outPreview = Join-Path $root '.cache\tinelink-icon-preview.png'

function New-RoundedPath([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $p = [System.Drawing.Drawing2D.GraphicsPath]::new()
  $d = $r * 2
  $p.AddArc($x, $y, $d, $d, 180, 90)
  $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $p.CloseFigure()
  return $p
}

function New-IconBitmap([int]$size) {
  $bmp = [System.Drawing.Bitmap]::new($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.Clear([System.Drawing.Color]::Transparent)

  $pad = $size * 0.03
  $body = $size - 2 * $pad
  $radius = $size * 0.22
  $path = New-RoundedPath $pad $pad $body $body $radius
  $rect = [System.Drawing.RectangleF]::new($pad, $pad, $body, $body)
  $brush = [System.Drawing.Drawing2D.LinearGradientBrush]::new(
    $rect,
    [System.Drawing.Color]::FromArgb(255, 255, 154, 77),
    [System.Drawing.Color]::FromArgb(255, 224, 78, 32),
    [System.Drawing.Drawing2D.LinearGradientMode]::ForwardDiagonal)
  $g.FillPath($brush, $path)

  # 顶部高光（用裁剪区域实现，避免圆角路径在半高时自交）
  $state = $g.Save()
  $g.SetClip($path)
  $gloss = [System.Drawing.Drawing2D.LinearGradientBrush]::new(
    [System.Drawing.RectangleF]::new(0, 0, $size, $size * 0.55),
    [System.Drawing.Color]::FromArgb(54, 255, 255, 255),
    [System.Drawing.Color]::FromArgb(0, 255, 255, 255),
    [System.Drawing.Drawing2D.LinearGradientMode]::Vertical)
  $g.FillRectangle($gloss, 0, 0, $size, $size * 0.55)
  $g.Restore($state)

  # 白色链环：两个相交圆环
  $stroke = [Math]::Max(1.6, $size * 0.075)
  $pen = [System.Drawing.Pen]::new([System.Drawing.Color]::White, $stroke)
  $pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
  $r = $size * 0.175
  $cy = $size * 0.5
  $g.DrawEllipse($pen, [float]($size * 0.42 - $r), [float]($cy - $r), [float]($r * 2), [float]($r * 2))
  $g.DrawEllipse($pen, [float]($size * 0.58 - $r), [float]($cy - $r), [float]($r * 2), [float]($r * 2))

  $pen.Dispose(); $brush.Dispose(); $gloss.Dispose(); $path.Dispose(); $g.Dispose()
  return $bmp
}

$sizes = @(16, 20, 24, 32, 40, 48, 64, 128, 256)
$images = @()
foreach ($s in $sizes) {
  $bmp = New-IconBitmap $s
  $ms = [System.IO.MemoryStream]::new()
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $images += , @{ Size = $s; Data = $ms.ToArray() }
  if ($s -eq 256) { $bmp.Save($outPreview, [System.Drawing.Imaging.ImageFormat]::Png) }
  $bmp.Dispose(); $ms.Dispose()
}

$fs = [System.IO.File]::Create($outIco)
$bw = [System.IO.BinaryWriter]::new($fs)
$bw.Write([UInt16]0)        # reserved
$bw.Write([UInt16]1)        # type = icon
$bw.Write([UInt16]$images.Count)
$offset = 6 + 16 * $images.Count
foreach ($img in $images) {
  $dim = if ($img.Size -ge 256) { 0 } else { $img.Size }
  $bw.Write([Byte]$dim)
  $bw.Write([Byte]$dim)
  $bw.Write([Byte]0)        # palette
  $bw.Write([Byte]0)        # reserved
  $bw.Write([UInt16]1)      # color planes
  $bw.Write([UInt16]32)     # bpp
  $bw.Write([UInt32]$img.Data.Length)
  $bw.Write([UInt32]$offset)
  $offset += $img.Data.Length
}
foreach ($img in $images) { $bw.Write($img.Data) }
$bw.Flush(); $bw.Dispose(); $fs.Dispose()

Write-Output ("wrote {0} ({1} bytes, {2} sizes)" -f $outIco, (Get-Item $outIco).Length, $images.Count)