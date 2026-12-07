# 每 N 分钟截一次当前主屏，按 frame_001.jpg, frame_002.jpg... 存到指定目录
# 用法:
#   powershell -ExecutionPolicy Bypass -File .\screen_capture.ps1
#   powershell -ExecutionPolicy Bypass -File .\screen_capture.ps1 -OutDir "E:\yanshi" -IntervalMinutes 0.5

param(
    [string]$OutDir = "E:\yanshi",
    [double]$IntervalMinutes = 0.5,
    [ValidateSet("Primary", "Virtual")]
    [string]$Screen = "Primary"
)

$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

function Get-NextFrameIndex {
    param([string]$Dir)
    $max = 0
    Get-ChildItem -Path $Dir -Filter "frame_*.jpg" -File -ErrorAction SilentlyContinue | ForEach-Object {
        if ($_.BaseName -match '^frame_(\d+)$') {
            $n = [int]$Matches[1]
            if ($n -gt $max) { $max = $n }
        }
    }
    return $max + 1
}

function Capture-Screen {
    param(
        [string]$Path,
        [string]$Mode
    )

    if ($Mode -eq "Virtual") {
        $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
    } else {
        $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    }

    $bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    try {
        $graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
        $encoder = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() |
            Where-Object { $_.MimeType -eq "image/jpeg" }
        $encoderParams = New-Object System.Drawing.Imaging.EncoderParameters 1
        $encoderParams.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter (
            [System.Drawing.Imaging.Encoder]::Quality, 90L
        )
        $bitmap.Save($Path, $encoder, $encoderParams)
    }
    finally {
        $graphics.Dispose()
        $bitmap.Dispose()
        if ($encoderParams) { $encoderParams.Dispose() }
    }
}

if (-not (Test-Path -LiteralPath $OutDir)) {
    New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
}

$intervalMs = [Math]::Max(1, [int]($IntervalMinutes * 60 * 1000))
$index = Get-NextFrameIndex -Dir $OutDir

Write-Host "输出目录: $OutDir"
Write-Host "间隔: $IntervalMinutes 分钟 ($intervalMs ms)"
Write-Host "屏幕: $Screen"
Write-Host "起始序号: $index"
Write-Host "按 Ctrl+C 停止"
Write-Host ""

while ($true) {
    $name = "frame_{0:D3}.jpg" -f $index
    $path = Join-Path $OutDir $name
    $ts = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    try {
        Capture-Screen -Path $path -Mode $Screen
        Write-Host "[$ts] 已保存 $name"
        $index++
    }
    catch {
        Write-Host "[$ts] 截图失败: $($_.Exception.Message)" -ForegroundColor Red
    }
    Start-Sleep -Milliseconds $intervalMs
}
