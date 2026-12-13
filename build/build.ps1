param(
    [string]$NodeExe = ''
)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$distRoot = Join-Path $root 'dist'
$app = Join-Path $distRoot 'AG+G Switcher'
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'

if ([string]::IsNullOrWhiteSpace($NodeExe)) {
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($cmd) { $NodeExe = $cmd.Source }
    else { $NodeExe = 'C:\Program Files\nodejs\node.exe' }
}

if (!(Test-Path $NodeExe)) { throw "node.exe not found: $NodeExe" }
if (!(Test-Path $csc)) { throw "csc.exe not found: $csc" }

$verObj = Get-Content (Join-Path $root 'version.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$version = [string]$verObj.version
if ([string]::IsNullOrWhiteSpace($version)) { throw 'version.json has empty version' }

if (Test-Path $distRoot) { Remove-Item $distRoot -Recurse -Force }
New-Item -ItemType Directory -Path (Join-Path $app 'app') -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $app 'runtime') -Force | Out-Null

Copy-Item $NodeExe (Join-Path $app 'runtime\node.exe')

$appFiles = @(
    'agg_switcher.js',
    'shared_store.js',
    'ag_module.js',
    'ag_ui.js',
    'gemini_module.js',
    'gemini_ui.js',
    'gemini_patch.js',
    'ctx_compressor.js',
    'cred.ps1',
    'version.json'
)

foreach ($f in $appFiles) {
    $src = Join-Path $root $f
    if (!(Test-Path $src)) { throw "Required file missing: $src" }
    Copy-Item $src (Join-Path $app ("app\" + $f))
}

Copy-Item (Join-Path $root 'restore_gemini.bat') (Join-Path $app 'restore_gemini.bat')
Copy-Item (Join-Path $root 'stop_agg_switcher.vbs') (Join-Path $app 'stop_agg_switcher.vbs')
Copy-Item (Join-Path $PSScriptRoot 'README-dist.txt') (Join-Path $app 'README.txt')
Copy-Item (Join-Path $root 'assets\icon.ico') (Join-Path $app 'app.ico')

$exe = Join-Path $app 'AG+G Switcher.exe'
& $csc /nologo /target:winexe /optimize+ /codepage:65001 "/out:$exe" "/win32icon:$(Join-Path $app 'app.ico')" `
    /reference:System.dll /reference:System.Windows.Forms.dll /reference:System.Drawing.dll `
    (Join-Path $PSScriptRoot 'launcher.cs')
if ($LASTEXITCODE -ne 0 -or !(Test-Path $exe)) { throw 'csc failed' }

$zip = Join-Path $root ("AG+G Switcher-v{0}-portable.zip" -f $version)
if (Test-Path $zip) { Remove-Item $zip -Force }
Compress-Archive -Path $app -DestinationPath $zip -CompressionLevel Optimal

Write-Host ("OK: {0} ({1:N1} MB)" -f $zip, ((Get-Item $zip).Length / 1MB))
