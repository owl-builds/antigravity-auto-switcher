<#
.SYNOPSIS
    Извлекает описание релиза строго для одной версии (тега) из CHANGELOG.md.
.DESCRIPTION
    Поддерживает заголовки:
      - # AG+G Switcher vX.Y.Z
      - ## AG+G Switcher vX.Y.Z
      - ## vX.Y.Z
      - ## [X.Y.Z]
      - # vX.Y.Z / # [vX.Y.Z] / ## [vX.Y.Z] - YYYY-MM-DD и т.п.
    Убирает заголовок версии (чтобы не дублировался под названием релиза на GitHub),
    обрезает всё до следующего заголовка другой версии, удаляет хвостовой разделитель "---".
    Если секция не найдена — делает fallback на аннотацию тега (при fetch-depth: 0),
    а если её нет или она пуста — выставляет generate_notes=true.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$Tag,

    [string]$ChangelogPath = "CHANGELOG.md",

    [string]$OutputPath = "",

    [string]$GitHubOutput = ""
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8NoBom

function Remove-EdgeNoise {
    param(
        [string[]]$Lines,
        [string]$VersionEscaped
    )

    $list = New-Object System.Collections.Generic.List[string]
    if ($null -ne $Lines) {
        foreach ($l in $Lines) {
            [void]$list.Add([string]$l)
        }
    }

    # Убираем ведущие пустые строки, одиночные разделители и случайный повтор заголовка версии
    $dupHeaderRegex = "^(?:#{1,2}\s+)?(?:AG\+G\s+Switcher\s+)?(?:\[v?$VersionEscaped\]|v?$VersionEscaped)\s*$"
    while ($list.Count -gt 0) {
        $first = $list[0].Trim()
        if ($first -eq "" -or $first -match '^(?:-{3,}|\*{3,}|_{3,})$' -or $first -imatch $dupHeaderRegex) {
            $list.RemoveAt(0)
        } else {
            break
        }
    }

    # Убираем хвостовые пустые строки и завершающие горизонтальные разделители (внутренние сохраняем)
    while ($list.Count -gt 0) {
        $last = $list[$list.Count - 1].Trim()
        if ($last -eq "" -or $last -match '^(?:-{3,}|\*{3,}|_{3,})$') {
            $list.RemoveAt($list.Count - 1)
        } else {
            break
        }
    }

    return $list.ToArray()
}

function Write-GitHubOutputs {
    param(
        [string]$Path,
        [bool]$HasNotes,
        [string]$Source,
        [string]$BodyPath
    )
    if ([string]::IsNullOrWhiteSpace($Path)) {
        return
    }
    $hasStr = if ($HasNotes) { "true" } else { "false" }
    $genStr = if ($HasNotes) { "false" } else { "true" }
    $content = "has_notes=$hasStr`ngenerate_notes=$genStr`nsource=$Source`nbody_path=$BodyPath`n"
    [System.IO.File]::AppendAllText($Path, $content, $utf8NoBom)
}

$tagTrim = $Tag.Trim()
$ver = $tagTrim -replace '^[vV]', ''
if ([string]::IsNullOrWhiteSpace($ver)) {
    throw "Empty version derived from tag '$Tag'."
}
$verEsc = [regex]::Escape($ver)

# Паттерн заголовка версии (только уровни 1 и 2, чтобы не задеть внутренние ### подзаголовки)
$versionHeaderRegex = '^(?<hashes>#{1,2})\s+(?:AG\+G\s+Switcher\s+)?(?:\[[vV]?(?<bver>\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\]|[vV]?(?<pver>\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?))(?:\s|$|[-\u2013\u2014(:])'
# Дополнительный стоп-маркер для заголовка раздела Unreleased
$unreleasedHeaderRegex = '^#{1,2}\s+\[?Unreleased\]?(?:\s|$)'

$extractedLines = @()
$source = "none"

if (Test-Path -LiteralPath $ChangelogPath -PathType Leaf) {
    $allLines = [System.IO.File]::ReadAllLines((Resolve-Path -LiteralPath $ChangelogPath).Path, [System.Text.Encoding]::UTF8)

    $startIdx = -1
    $inFence = $false

    for ($i = 0; $i -lt $allLines.Length; $i++) {
        $line = $allLines[$i]
        if ($line -match '^\s*(?:```|~~~)') {
            $inFence = -not $inFence
            continue
        }
        if ($inFence) { continue }

        if ($line -match $versionHeaderRegex) {
            $foundVer = if ($Matches['bver']) { $Matches['bver'] } else { $Matches['pver'] }
            if ($foundVer -ieq $ver) {
                $startIdx = $i
                break
            }
        }
    }

    if ($startIdx -ge 0) {
        $rawBody = New-Object System.Collections.Generic.List[string]
        $inFence = $false

        for ($i = $startIdx + 1; $i -lt $allLines.Length; $i++) {
            $line = $allLines[$i]
            if ($line -match '^\s*(?:```|~~~)') {
                $inFence = -not $inFence
                [void]$rawBody.Add($line)
                continue
            }
            if (-not $inFence) {
                if ($line -match $versionHeaderRegex -or $line -match $unreleasedHeaderRegex) {
                    break
                }
            }
            [void]$rawBody.Add($line)
        }

        $cleaned = @(Remove-EdgeNoise -Lines $rawBody.ToArray() -VersionEscaped $verEsc)
        if ($cleaned.Length -gt 0) {
            $extractedLines = $cleaned
            $source = "changelog"
        }
    }
}

# Fallback 1: аннотация текущего тега (только если это annotated tag, а не lightweight)
if ($extractedLines.Length -eq 0) {
    $gitCmd = Get-Command git -ErrorAction SilentlyContinue
    if ($null -ne $gitCmd) {
        $prevEAP = $ErrorActionPreference
        try {
            # В Windows PowerShell 5.1 stderr от нативных команд при Stop превращается в исключение
            $ErrorActionPreference = "Continue"
            $objType = (& git cat-file -t "refs/tags/$tagTrim" 2>$null)
            if ($LASTEXITCODE -eq 0 -and ($objType | Out-String).Trim() -eq "tag") {
                $tagContents = @(& git for-each-ref "refs/tags/$tagTrim" --format="%(contents)" 2>$null)
                if ($LASTEXITCODE -eq 0 -and $tagContents.Length -gt 0) {
                    $cleanedTag = @(Remove-EdgeNoise -Lines $tagContents -VersionEscaped $verEsc)
                    if ($cleanedTag.Length -gt 0) {
                        $extractedLines = $cleanedTag
                        $source = "tag_annotation"
                    }
                }
            }
        } finally {
            $ErrorActionPreference = $prevEAP
        }
    }
}

# Fallback 2: GitHub auto-generated release notes
$hasNotes = $extractedLines.Length -gt 0
if (-not $hasNotes) {
    $source = "github_generated"
}

$finalText = if ($hasNotes) { ($extractedLines -join "`n") + "`n" } else { "" }

if (-not [string]::IsNullOrWhiteSpace($OutputPath)) {
    $outDir = Split-Path -Parent $OutputPath
    if (-not [string]::IsNullOrWhiteSpace($outDir) -and -not (Test-Path -LiteralPath $outDir)) {
        [void](New-Item -ItemType Directory -Path $outDir -Force)
    }
    [System.IO.File]::WriteAllText($OutputPath, $finalText, $utf8NoBom)
    Write-GitHubOutputs -Path $GitHubOutput -HasNotes $hasNotes -Source $source -BodyPath $OutputPath
    Write-Host "Release notes for $tagTrim -> source=$source, lines=$($extractedLines.Length), output=$OutputPath"
} else {
    Write-GitHubOutputs -Path $GitHubOutput -HasNotes $hasNotes -Source $source -BodyPath ""
    if ($hasNotes) {
        [Console]::Out.Write($finalText)
    } else {
        Write-Warning "No release notes section or tag annotation found for $tagTrim (fallback: generate_release_notes=true)."
    }
}
