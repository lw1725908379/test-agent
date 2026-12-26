$ErrorActionPreference = 'Stop'
$workspace = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$nodePath = (Get-Command node.exe -ErrorAction Stop).Source
$daemon = Join-Path $PSScriptRoot 'daemon.mjs'
$proc = Start-Process -FilePath $nodePath -ArgumentList @("`"$daemon`"") -WorkingDirectory $workspace -WindowStyle Hidden -PassThru
Write-Output "Watchdog process started: $($proc.Id). Check status with node android/watchdog/control.mjs status."
