# Runs a PowerShell script in the logged-on (RDP) desktop session and waits for it.
# Usage: run-interactive.ps1 -Script C:\docker-agent-test\x.ps1 [-TimeoutSec 120]
param([string]$Script, [int]$TimeoutSec = 120)
$name = 'docker-agent-desktop-interactive-run'
$out = "$Script.out.txt"
Remove-Item $out -ErrorAction SilentlyContinue
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command `"& '$Script' *> '$out'`""
$principal = New-ScheduledTaskPrincipal -UserId "$env:COMPUTERNAME\$env:USERNAME" -LogonType Interactive -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Seconds ($TimeoutSec + 30))
Register-ScheduledTask -TaskName $name -Action $action -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $name
Start-Sleep 2
$deadline = (Get-Date).AddSeconds($TimeoutSec)
while ((Get-ScheduledTask -TaskName $name).State -eq 'Running' -and (Get-Date) -lt $deadline) { Start-Sleep 1 }
if ((Get-ScheduledTask -TaskName $name).State -eq 'Running') { 'TIMEOUT'; Stop-ScheduledTask -TaskName $name }
Unregister-ScheduledTask -TaskName $name -Confirm:$false
if (Test-Path $out) { Get-Content $out }
