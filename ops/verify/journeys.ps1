$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($env:GITHUB_RUN_ID) -or
    [string]::IsNullOrWhiteSpace($env:GITHUB_RUN_ATTEMPT) -or
    $env:GITHUB_RUN_ID -cnotmatch '^[0-9]+$' -or
    $env:GITHUB_RUN_ATTEMPT -cnotmatch '^[0-9]+$') {
    throw 'Unexpected workflow run context'
}
$dir = (Resolve-Path -LiteralPath $env:PREVIEW_DIR).Path
$root = (Resolve-Path -LiteralPath $env:GITHUB_WORKSPACE).Path
if ($dir -ne (Join-Path $root "target\preview-$env:GITHUB_RUN_ID-$env:GITHUB_RUN_ATTEMPT")) {
    throw 'Use only this workflow run directory'
}
foreach ($path in @((Join-Path $root 'target'), $dir)) {
    if (!(Test-Path -LiteralPath $path -PathType Container) -or
        ((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Unexpected journey workspace link'
    }
}
$env:TEMP = $env:TMP = $env:TMPDIR = $dir
$env:npm_config_cache = Join-Path $dir 'npm-cache'
$env:PLAYWRIGHT_BROWSERS_PATH = Join-Path $dir 'browsers'
# Keep the dependency, any browser download and temporary browser profiles inside the disposable tree.
Copy-Item -LiteralPath 'tests/journeys/package.json','tests/journeys/package-lock.json' -Destination $dir
npm.cmd ci --prefix $dir --ignore-scripts --no-audit --no-fund --include=dev
if ($LASTEXITCODE) { throw 'Journey dependency unavailable' }
node "$dir/node_modules/playwright-core/cli.js" install --only-shell chromium
if ($LASTEXITCODE) { throw 'Pinned browser unavailable' }
node tests/journeys/writing.mjs $dir
if ($LASTEXITCODE) { throw 'Window journey failed' }
if ($env:JOURNEY_SEASON_200 -eq 'true') {
    $failed = @()
    node tests/journeys/season-200.mjs (Join-Path $dir 'studio-local.exe')
    if ($LASTEXITCODE) { $failed += 'Season 200 journey failed' }
    node tests/journeys/season-1000.mjs (Join-Path $dir 'studio-local.exe')
    if ($LASTEXITCODE) { $failed += 'Season 1000 journey failed' }
    if ($failed.Count) { throw ($failed -join '; ') }
}
