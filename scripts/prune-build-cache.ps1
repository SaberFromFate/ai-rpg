# Prunes stale Rust link artifacts that Cargo never removes on Windows.
#
# Every link of the desktop crate leaves a fresh hashed directory under
# target/debug/build/ai-rpg/ with ai_rpg_lib.lib (~1.1 GB), .pdb and .o files.
# Cargo keeps all old copies forever, so the directory grows by ~1.1 GB per
# build. Keeping only the newest copy preserves incremental builds while
# reclaiming tens of gigabytes.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/prune-build-cache.ps1
#   powershell ... -File scripts/prune-build-cache.ps1 -Keep 2
#   powershell ... -File scripts/prune-build-cache.ps1 -WhatIf

param(
    [string]$TargetRoot = "$PSScriptRoot\..\apps\desktop\src-tauri\target",
    [int]$Keep = 1,
    # Delete target/debug/incremental entirely when it grows past this size.
    [double]$IncrementalMaxGb = 4,
    [switch]$WhatIf
)

$ErrorActionPreference = 'Stop'

$resolved = Resolve-Path -LiteralPath $TargetRoot -ErrorAction SilentlyContinue
if (-not $resolved) {
    Write-Host "Build cache not found: $TargetRoot"
    exit 0
}
$root = $resolved.Path

function Get-DirBytes([string]$path) {
    if (-not (Test-Path -LiteralPath $path)) { return 0 }
    $sum = (Get-ChildItem -LiteralPath $path -Recurse -File -ErrorAction SilentlyContinue |
        Measure-Object -Sum Length).Sum
    if ($null -eq $sum) { return 0 }
    return [int64]$sum
}

$before = Get-DirBytes $root
$removed = [int64]0

# 1. Old per-build link outputs: keep the newest $Keep directories.
$crateBuild = Join-Path $root 'debug\build\ai-rpg'
if (Test-Path -LiteralPath $crateBuild) {
    $dirs = Get-ChildItem -LiteralPath $crateBuild -Directory |
        Sort-Object LastWriteTime -Descending
    $stale = $dirs | Select-Object -Skip $Keep
    foreach ($dir in $stale) {
        $size = Get-DirBytes $dir.FullName
        if ($WhatIf) {
            Write-Host ("would remove {0} ({1:N1} GB)" -f $dir.Name, ($size / 1GB))
        } else {
            Remove-Item -LiteralPath $dir.FullName -Recurse -Force -ErrorAction SilentlyContinue
            Write-Host ("removed {0} ({1:N1} GB)" -f $dir.Name, ($size / 1GB))
        }
        $removed += $size
    }
    Write-Host ("link outputs: kept {0} of {1} directories" -f ([math]::Min($Keep, $dirs.Count)), $dirs.Count)
}

# 2. Incremental compilation cache: delete whole directory when it is large.
$incremental = Join-Path $root 'debug\incremental'
$incrementalSize = Get-DirBytes $incremental
if ($incrementalSize -gt ($IncrementalMaxGb * 1GB)) {
    if ($WhatIf) {
        Write-Host ("would remove incremental ({0:N1} GB)" -f ($incrementalSize / 1GB))
    } else {
        Remove-Item -LiteralPath $incremental -Recurse -Force -ErrorAction SilentlyContinue
        Write-Host ("removed incremental ({0:N1} GB)" -f ($incrementalSize / 1GB))
    }
    $removed += $incrementalSize
}

if ($WhatIf) {
    Write-Host ("target: {0:N1} GB, would free {1:N1} GB" -f ($before / 1GB), ($removed / 1GB))
} else {
    $after = Get-DirBytes $root
    Write-Host ("target: {0:N1} GB -> {1:N1} GB (freed {2:N1} GB)" -f ($before / 1GB), ($after / 1GB), (($before - $after) / 1GB))
}
