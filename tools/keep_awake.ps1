# Keeps Windows from sleeping while the E-001 batch file runs. Changes no power settings:
# the request ends when this process ends, when the flag file is deleted, or after 6 hours.
param([string]$Flag)
Add-Type -Namespace Win -Name Power -MemberDefinition '[System.Runtime.InteropServices.DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);'
# ES_CONTINUOUS (0x80000000) + ES_SYSTEM_REQUIRED (0x00000001)
[void][Win.Power]::SetThreadExecutionState(2147483649)
$deadline = (Get-Date).AddHours(6)
while ((Test-Path -LiteralPath $Flag) -and ((Get-Date) -lt $deadline)) { Start-Sleep -Seconds 20 }
[void][Win.Power]::SetThreadExecutionState(2147483648)
