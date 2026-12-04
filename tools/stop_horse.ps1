# Stops only the old pose job (python running tools\run_poses_horse.py). Leaves other processes alone.
Get-CimInstance Win32_Process |
  Where-Object { $_.CommandLine -like '*run_poses_horse.py*' -and $_.ProcessId -ne $PID } |
  ForEach-Object { Write-Output ("stopping pid " + $_.ProcessId); Stop-Process -Id $_.ProcessId -Force }
Write-Output "stop script done"
