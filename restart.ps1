# For Desktop shortcuts. "Restart Homebase": stops it, reinstalls packages (npm ci), starts the tray again.
# "Stop Homebase": the same file with -Stop. Only processes from this folder are touched, never another copy.
param([switch]$Stop)
$root = $PSScriptRoot

# The tray's command line names this folder's tray.ps1; the cmd that runs node names this folder's recorder.log.
Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe' OR Name = 'cmd.exe'" |
  Where-Object { $_.CommandLine -like "*$root\tray.ps1*" -or $_.CommandLine -like "*$root\recorder.log*" } |
  ForEach-Object { taskkill /PID $_.ProcessId /T /F | Out-Null }

if ($Stop) { Write-Host 'Homebase stopped.'; Start-Sleep 2; exit }

Push-Location $root
npm ci --no-fund --no-audit
$ok = $LASTEXITCODE -eq 0
Pop-Location
if (-not $ok) { Read-Host 'npm ci failed; Homebase was not started. Press Enter to close'; exit 1 }
Start-Process wscript.exe -ArgumentList "`"$root\start-recorder.vbs`""
Write-Host 'Homebase restarted.'
Start-Sleep 2
