param(
  [string]$Run = "E001_A_720_nohint",
  [string]$SetupLog = "setup_a.log"
)
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$logs = Join-Path $root "experiments\E-001\logs"
$clip = $Run.Split("_")[1]
$side = ($Run.Split("_")[2]) -replace "[^0-9]", ""
$start = Get-Date
$host.UI.RawUI.WindowTitle = "Progress: $Run"
function Bar($frac, $w) {
  if ($frac -gt 1) { $frac = 1 }
  $n = [int][math]::Floor($frac * $w)
  return "[" + ("#" * $n) + ("-" * ($w - $n)) + "]"
}
while ($true) {
  $total = 0
  $sl = Join-Path $logs $SetupLog
  if (Test-Path $sl) {
    $m = Select-String -Path $sl -Pattern ("clip" + $clip + "_" + $side + "p\.mp4: .* (\d+) frames") | Select-Object -Last 1
    if ($m) { $total = [int]$m.Matches[0].Groups[1].Value }
  }
  $done = 0
  $out = Join-Path $root ("out\E001\" + $Run)
  if (Test-Path $out) {
    $d = Get-ChildItem -Path $out -Directory -Filter "*alpha_exr" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($d) { $done = (Get-ChildItem -Path $d.FullName -Filter "*.exr" -ErrorAction SilentlyContinue | Measure-Object).Count }
  }
  $el = (Get-Date) - $start
  Clear-Host
  Write-Host "E-001 $Run" -ForegroundColor Cyan
  Write-Host ("Watching since " + $start.ToString("HH:mm:ss") + "   elapsed " + $el.ToString("hh\:mm\:ss"))
  Write-Host ""
  if ($total -gt 0) {
    $f = $done / $total
    Write-Host ("Frames written: " + $done + " / " + $total + "   " + (Bar $f 40) + ("  {0:P0}" -f $f))
  } else {
    Write-Host "Frames written: waiting for clip info..."
  }
  Write-Host "(Frames only start appearing in the last phase; the early phases show 0.)" -ForegroundColor DarkGray
  Write-Host ""
  $rl = Join-Path $logs ($Run + ".log")
  Write-Host "Latest model output:" -ForegroundColor Yellow
  if (Test-Path $rl) { Get-Content $rl -Tail 4 -ErrorAction SilentlyContinue | ForEach-Object { Write-Host ("  " + $_) } } else { Write-Host "  (not started)" }
  Write-Host ""
  Write-Host "Script log:" -ForegroundColor Yellow
  if (Test-Path $sl) { Get-Content $sl -Tail 3 -ErrorAction SilentlyContinue | ForEach-Object { Write-Host ("  " + $_) } }
  Write-Host ""
  try {
    $g = & nvidia-smi --query-gpu=utilization.gpu,memory.used,memory.total,temperature.gpu --format=csv,noheader 2>$null
    if ($g) { Write-Host ("GPU util, VRAM used, VRAM total, temp: " + $g) -ForegroundColor Green }
  } catch {}
  $flag = Join-Path $root "out\_run.flag"
  if (-not (Test-Path $flag) -and (Test-Path $sl) -and ((Get-Content $sl -Tail 1) -match "end, exit code")) {
    Write-Host ""
    Write-Host "Finished. Close this window." -ForegroundColor Cyan
    break
  }
  Start-Sleep -Seconds 5
}
