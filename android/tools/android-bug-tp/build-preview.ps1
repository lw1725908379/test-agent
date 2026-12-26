# 构建明确标记为预览的单文件启动器。不会复制会话、ADB 密钥、APK 或用户数据。
param(
    [Parameter(Mandatory=$true)][string]$NodeDirectory,
    [Parameter(Mandatory=$true)][string]$BuildRoot
)
$ErrorActionPreference='Stop'
$toolDir=$PSScriptRoot
$androidDir=Split-Path (Split-Path $toolDir -Parent) -Parent
$buildDir=Join-Path $BuildRoot ('bug-tp-build-'+[Guid]::NewGuid().ToString('N'))
$payload=Join-Path $buildDir 'payload'
New-Item -ItemType Directory -Path $payload | Out-Null
$targets=@('runtime','android/tools/android-bug-tp','android/docs/data')
foreach($target in $targets){New-Item -ItemType Directory -Force -Path (Join-Path $payload $target) | Out-Null}
foreach($name in @('node.exe','LICENSE')){Copy-Item -LiteralPath (Join-Path $NodeDirectory $name) -Destination (Join-Path $payload 'runtime')}
foreach($name in @('app.js','index.html','model.mjs','server.mjs','start.mjs','style.css')){Copy-Item -LiteralPath (Join-Path $toolDir $name) -Destination (Join-Path $payload 'android/tools/android-bug-tp')}
Copy-Item -LiteralPath (Join-Path $androidDir 'docs/data/miami-map-coordinates.json') -Destination (Join-Path $payload 'android/docs/data')
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip=Join-Path $buildDir 'payload.zip'
[System.IO.Compression.ZipFile]::CreateFromDirectory($payload,$zip,[System.IO.Compression.CompressionLevel]::Optimal,$false)
$output=Join-Path $toolDir 'dist'
New-Item -ItemType Directory -Force -Path $output | Out-Null
$exe=Join-Path $output 'Miami-Coordinates-PREVIEW.exe'
$compiler=Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
& $compiler /nologo /target:winexe /platform:x64 "/out:$exe" "/resource:$zip,payload.zip" /r:System.Windows.Forms.dll /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll (Join-Path $toolDir 'PreviewLauncher.cs')
if($LASTEXITCODE -ne 0){throw '预览启动器编译失败'}
Get-Item -LiteralPath $exe | Select-Object FullName,Length
