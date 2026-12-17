$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath $env:GITHUB_WORKSPACE).Path
if ($root -ne (Get-Location).Path -or $env:RUNNER_OS -ne 'Windows') { throw 'Unexpected workspace' }

. "$PSScriptRoot\ci-workspace.ps1"
. "$PSScriptRoot\toolchain.ps1"

# Own just this run's source export, toolchain, Cargo downloads and build output inside repo tmp.
$workspace = New-IsolatedWork -Root $root -Label 'Rust workspace'
$work = $workspace.Path
$env:TEMP = $env:TMP = $env:TMPDIR = $work
try {
    Initialize-IsolatedRust -Work $work
    $archive = Join-Path $work 'source.zip'
    git archive --format=zip "--output=$archive" HEAD
    if ($LASTEXITCODE) { throw 'Cannot export source archive' }
    $package = Join-Path $work 'package'
    [void][IO.Directory]::CreateDirectory($package)
    $package = Assert-PlainDirectory $package 'source package'
    $archiveInfo = Get-Item -LiteralPath $archive
    if ($archiveInfo.PSIsContainer -or ($archiveInfo.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Unexpected source archive'
    }
    Expand-Archive -LiteralPath $archive -DestinationPath $package
    if (@(Get-ChildItem -LiteralPath $package -Recurse -Force -Filter '.git').Count -gt 0) {
        throw 'Source package contains .git'
    }
    Push-Location -LiteralPath $package
    try {
        node ops/verify/source.mjs
        if ($LASTEXITCODE) { throw "Source package verification failed ($LASTEXITCODE)" }
        $deliveries = @(Get-ChildItem -LiteralPath (Join-Path $package 'tmp') -Directory -Filter 'source-*' |
            Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'provenance.json') -PathType Leaf })
        if ($deliveries.Count -ne 1) { throw 'Missing source package delivery directory' }
        $provenance = Join-Path $deliveries[0].FullName 'provenance.json'
        $provenanceInfo = Get-Item -LiteralPath $provenance
        if ($provenanceInfo.PSIsContainer -or ($provenanceInfo.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Unexpected source package provenance'
        }
        Write-Output 'Source package provenance:'
        Write-Output ([IO.File]::ReadAllText($provenance))
    } finally {
        Pop-Location
    }
} finally {
    Remove-IsolatedWork -Root $root -Workspace $workspace -Label 'Rust workspace'
}