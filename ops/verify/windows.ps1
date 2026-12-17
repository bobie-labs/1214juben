$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath $env:GITHUB_WORKSPACE).Path
if ($root -ne (Get-Location).Path -or $env:RUNNER_OS -ne 'Windows') { throw 'Unexpected workspace' }

. "$PSScriptRoot\ci-workspace.ps1"
. "$PSScriptRoot\toolchain.ps1"

# Own just this run's toolchain, Cargo downloads and build output inside repo tmp.
$workspace = New-IsolatedWork -Root $root -Label 'Rust workspace'
$work = $workspace.Path
$env:TEMP = $env:TMP = $env:TMPDIR = $work
try {
    Initialize-IsolatedRust -Work $work
    node ops/verify/check.mjs
    if ($LASTEXITCODE) { throw 'Workspace checks failed' }
    if ([string]::IsNullOrWhiteSpace($env:PREVIEW_DIR)) { throw 'Missing preview directory' }
    if ([string]::IsNullOrWhiteSpace($env:GITHUB_RUN_ID) -or
        [string]::IsNullOrWhiteSpace($env:GITHUB_RUN_ATTEMPT) -or
        $env:GITHUB_RUN_ID -cnotmatch '^[0-9]+$' -or
        $env:GITHUB_RUN_ATTEMPT -cnotmatch '^[0-9]+$') { throw 'Unexpected preview context' }
    if ([string]::IsNullOrWhiteSpace($env:GITHUB_ENV)) { throw 'Missing GitHub env file' }
    $previewName = "preview-$env:GITHUB_RUN_ID-$env:GITHUB_RUN_ATTEMPT"
    if ($env:PREVIEW_DIR -cnotin @("target/$previewName", "target\$previewName")) { throw 'Unexpected preview directory' }
    $target = [IO.Path]::GetFullPath((Join-Path $root 'target'))
    if (!(Test-Path -LiteralPath $target -PathType Container)) {
        [void][IO.Directory]::CreateDirectory($target)
    }
    $target = Assert-PlainDirectory $target 'preview parent'
    $preview = Join-Path $target $previewName
    if (Test-Path -LiteralPath $preview) { throw 'Preview workspace already exists' }
    [void][IO.Directory]::CreateDirectory($preview)
    $preview = Assert-PlainDirectory $preview 'preview workspace'
    if ((Split-Path -Parent $preview) -ne $target -or (Split-Path -Leaf $preview) -cne $previewName) { throw 'Unexpected preview workspace' }
    $previewMarker = Join-Path $preview '.preview-owner'
    $previewOwner = [guid]::NewGuid().ToString('N')
    [IO.File]::WriteAllText($previewMarker, $previewOwner)
    [IO.File]::AppendAllText($env:GITHUB_ENV, "PREVIEW_OWNER=$previewOwner`n", [Text.Encoding]::ASCII)
    Copy-Item -LiteralPath "$work\out\debug\studio-local.exe" -Destination $preview
} finally {
    Remove-IsolatedWork -Root $root -Workspace $workspace -Label 'Rust workspace'
}
