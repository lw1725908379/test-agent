$ErrorActionPreference = 'Stop'
$workspace = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$nodePath = (Get-Command node.exe -ErrorAction Stop).Source
$script = Join-Path $PSScriptRoot 'reload-when-idle.mjs'
$proc = Start-Process -FilePath $nodePath -ArgumentList @("`"$script`"") -WorkingDirectory $workspace -WindowStyle Hidden -PassThru
Write-Output "Idle reload monitor started: $($proc.Id)."
