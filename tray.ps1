# System tray controller for the doorbell recorder: runs `node record.js` hidden and offers Open / Start / Restart / Stop / Quit.
Add-Type -AssemblyName System.Windows.Forms, System.Drawing

$root = $PSScriptRoot
$port = (Get-Content (Join-Path $root 'config.json') -Raw | ConvertFrom-Json).port
$url = "http://localhost:$port"
$log = Join-Path $root 'recorder.log'

# One tray at a time.
$mutex = New-Object System.Threading.Mutex($false, 'Local\RingRecorderTray')
if (-not $mutex.WaitOne(0)) { exit }

function New-DotIcon($color) {
  $bmp = New-Object System.Drawing.Bitmap 32, 32
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.FillEllipse((New-Object System.Drawing.SolidBrush $color), 3, 3, 26, 26)
  $g.Dispose()
  [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
}
$iconOn = New-DotIcon ([System.Drawing.Color]::FromArgb(46, 160, 67))
$iconOff = New-DotIcon ([System.Drawing.Color]::Gray)

$script:proc = $null
$script:stopRequested = $false

function Test-Running { $script:proc -and -not $script:proc.HasExited }

function Test-PortInUse {
  try { $c = New-Object System.Net.Sockets.TcpClient; $c.Connect('127.0.0.1', $port); $c.Close(); $true } catch { $false }
}

function Update-State {
  $running = Test-Running
  $tray.Icon = if ($running) { $iconOn } else { $iconOff }
  $tray.Text = if ($running) { 'Doorbell recorder: running' } else { 'Doorbell recorder: stopped' }
  $status.Text = if ($running) { 'Running' } else { 'Stopped' }
  $start.Enabled = -not $running
  $restart.Enabled = $running
  $stop.Enabled = $running
}

function Start-Recorder {
  if (Test-Running) { return }
  if (Test-PortInUse) {
    $tray.ShowBalloonTip(5000, 'Doorbell recorder', "Port $port is already in use. Another recorder may be running.", 'Warning')
    return
  }
  $script:stopRequested = $false
  $script:proc = Start-Process cmd.exe -ArgumentList '/c', "node record.js > `"$log`" 2>&1" -WorkingDirectory $root -WindowStyle Hidden -PassThru
  Update-State
}

function Stop-Recorder {
  if (-not (Test-Running)) { return }
  $script:stopRequested = $true
  Start-Process taskkill -ArgumentList '/PID', $script:proc.Id, '/T', '/F' -WindowStyle Hidden -Wait
  $script:proc.WaitForExit(5000) | Out-Null
  Update-State
}

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$status = $menu.Items.Add('Stopped'); $status.Enabled = $false
$menu.Items.Add('-') | Out-Null
$menu.Items.Add('Open doorbell').add_Click({ Start-Process $url })
$start = $menu.Items.Add('Start'); $start.add_Click({ Start-Recorder })
$restart = $menu.Items.Add('Restart'); $restart.add_Click({ Stop-Recorder; Start-Recorder })
$stop = $menu.Items.Add('Stop'); $stop.add_Click({ Stop-Recorder })
$menu.Items.Add('-') | Out-Null
$menu.Items.Add('Quit (stops recorder)').add_Click({
  Stop-Recorder
  $tray.Visible = $false
  [System.Windows.Forms.Application]::Exit()
})

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.ContextMenuStrip = $menu
$tray.add_DoubleClick({ Start-Process $url })
$tray.Visible = $true

# Notice a recorder that died on its own (not via Stop).
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 2000
$timer.add_Tick({
  $wasRunning = $tray.Text -like '*running'
  if ($wasRunning -and -not (Test-Running) -and -not $script:stopRequested) {
    $tray.ShowBalloonTip(5000, 'Doorbell recorder', 'The recorder stopped unexpectedly. See recorder.log.', 'Error')
  }
  Update-State
})
$timer.Start()

Start-Recorder
Update-State
[System.Windows.Forms.Application]::Run()
$mutex.ReleaseMutex()
