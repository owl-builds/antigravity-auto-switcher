param(
    [string]$NodeExe = '',
    [switch]$Release
)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$distRoot = Join-Path $root 'dist'
$stage = Join-Path $distRoot 'stage'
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
New-Item -ItemType Directory -Path (Join-Path $stage 'app') -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $stage 'runtime') -Force | Out-Null

Copy-Item $NodeExe (Join-Path $stage 'runtime\node.exe')

$srcDir = Join-Path $root 'src'
$srcFiles = @(
    'agg_switcher.js',
    'shared_store.js',
    'updater.js',
    'ag_module.js',
    'ag_ui.js',
    'quota_estimator.js',
    'gemini_module.js',
    'gemini_ui.js',
    'gemini_patch.js',
    'ctx_compressor.js',
    'cred.ps1'
)

foreach ($f in $srcFiles) {
    $src = Join-Path $srcDir $f
    if (!(Test-Path $src)) { throw "Required file missing: $src" }
    Copy-Item $src (Join-Path $stage ("app\" + $f))
}
Copy-Item (Join-Path $root 'version.json') (Join-Path $stage 'app\version.json')

# Упаковываем runtime + app в сжатый встроенный ресурс payload.zip
$payloadZip = Join-Path $distRoot 'payload.zip'
Compress-Archive -Path (Join-Path $stage 'app'), (Join-Path $stage 'runtime') -DestinationPath $payloadZip -CompressionLevel Optimal

$versionTxt = Join-Path $distRoot 'version.txt'
[System.IO.File]::WriteAllText($versionTxt, $version, [System.Text.Encoding]::UTF8)

# Уникальный buildId по SHA256-хешу payload.zip — гарантирует перераспаковку при любой правке кода
$hashHex = (Get-FileHash -Path $payloadZip -Algorithm SHA256).Hash.Substring(0, 10).ToLower()
$buildIdTxt = Join-Path $distRoot 'buildid.txt'
[System.IO.File]::WriteAllText($buildIdTxt, ($version + '-' + $hashHex), [System.Text.Encoding]::UTF8)

# Дата и время локальной сборки для dev-бейджа; в релизе и GitHub Actions — пустая строка
$isRelease = $Release.IsPresent -or ($env:GITHUB_ACTIONS -eq 'true')
$buildDate = if ($isRelease) { '' } else { (Get-Date).ToString('dd.MM HH:mm') }
$buildDateTxt = Join-Path $distRoot 'builddate.txt'
[System.IO.File]::WriteAllText($buildDateTxt, $buildDate, (New-Object System.Text.UTF8Encoding($false)))

# Компилируем один самодостаточный портативный AG+G Switcher.exe
$exeOut = Join-Path $root 'AG+G Switcher.exe'
if (Test-Path $exeOut) { Remove-Item $exeOut -Force }

$iconPath = Join-Path $root 'assets\icon.ico'
& $csc /nologo /target:winexe /optimize+ /codepage:65001 "/out:$exeOut" "/win32icon:$iconPath" `
    "/resource:$payloadZip,AGGPAYLOAD" "/resource:$versionTxt,AGGVERSION" "/resource:$buildIdTxt,AGGBUILDID" "/resource:$buildDateTxt,AGGBUILDDATE" `
    /reference:System.dll /reference:System.Drawing.dll /reference:System.Windows.Forms.dll `
    /reference:System.IO.Compression.dll /reference:System.IO.Compression.FileSystem.dll `
    (Join-Path $PSScriptRoot 'launcher.cs')
if ($LASTEXITCODE -ne 0 -or !(Test-Path $exeOut)) { throw 'csc failed' }

# Чистим промежуточные файлы сборки
Remove-Item $distRoot -Recurse -Force

Write-Host ("OK: {0} ({1:N1} MB)" -f $exeOut, ((Get-Item $exeOut).Length / 1MB))
