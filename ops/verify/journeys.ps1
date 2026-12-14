$ErrorActionPreference = 'Stop'
$dir = (Resolve-Path -LiteralPath $env:PREVIEW_DIR).Path
$root = (Resolve-Path -LiteralPath $env:GITHUB_WORKSPACE).Path
if ($dir -ne (Join-Path $root "target\preview-$env:GITHUB_RUN_ID-$env:GITHUB_RUN_ATTEMPT")) {
    throw 'Use only this workflow run directory'
}
$env:TEMP = $env:TMP = $dir
$env:npm_config_cache = Join-Path $dir 'npm-cache'
$env:PLAYWRIGHT_BROWSERS_PATH = Join-Path $dir 'browsers'
# Keep the dependency, any browser download and temporary browser profiles inside the disposable tree.
Copy-Item -LiteralPath 'tests/journeys/package.json','tests/journeys/package-lock.json' -Destination $dir
npm.cmd ci --prefix $dir --ignore-scripts --no-audit --no-fund --include=dev
if ($LASTEXITCODE) { throw 'Journey dependency unavailable' }
$env:STUDIO_BROWSER = $null
foreach ($base in @(${env:ProgramFiles(x86)}, $env:ProgramFiles, $env:LOCALAPPDATA)) {
    if (Test-Path -LiteralPath (Join-Path $base 'Microsoft\Edge\Application\msedge.exe')) {
        $env:STUDIO_BROWSER = 'msedge'
        break
    }
    if (Test-Path -LiteralPath (Join-Path $base 'Google\Chrome\Application\chrome.exe')) {
        $env:STUDIO_BROWSER = 'chrome'
    }
}
if (!$env:STUDIO_BROWSER) {
    node "$dir/node_modules/playwright-core/cli.js" install --only-shell chromium
    if ($LASTEXITCODE) { throw 'No browser available' }
}
node tests/journeys/writing.mjs $dir
if ($LASTEXITCODE) { throw 'Window journey failed' }
