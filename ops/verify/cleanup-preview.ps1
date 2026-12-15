$ErrorActionPreference = 'Stop'
$owner = $env:PREVIEW_OWNER
if ([string]::IsNullOrWhiteSpace($owner)) {
    Write-Output 'No preview workspace owned by this run'
    exit 0
}
if ($owner -cnotmatch '^[0-9a-f]{32}$') {
    throw 'Unexpected preview owner'
}
if ([string]::IsNullOrWhiteSpace($env:GITHUB_WORKSPACE)) {
    throw 'Missing preview cleanup context'
}
if ([string]::IsNullOrWhiteSpace($env:GITHUB_RUN_ID) -or
    [string]::IsNullOrWhiteSpace($env:GITHUB_RUN_ATTEMPT) -or
    $env:GITHUB_RUN_ID -cnotmatch '^[0-9]+$' -or
    $env:GITHUB_RUN_ATTEMPT -cnotmatch '^[0-9]+$') {
    throw 'Unexpected preview run context'
}
$root = (Resolve-Path -LiteralPath $env:GITHUB_WORKSPACE).Path
$target = [IO.Path]::GetFullPath((Join-Path $root 'target'))
$previewName = "preview-$env:GITHUB_RUN_ID-$env:GITHUB_RUN_ATTEMPT"
$expected = [IO.Path]::GetFullPath((Join-Path $target $previewName))
if (!(Test-Path -LiteralPath $expected)) {
    Write-Output 'Owned preview workspace already absent'
    exit 0
}
if (!(Test-Path -LiteralPath $expected -PathType Container)) {
    throw 'Unexpected preview path'
}
$resolvedTarget = (Resolve-Path -LiteralPath $target).Path
$resolved = (Resolve-Path -LiteralPath $expected).Path
if ($resolvedTarget -ne $target -or $resolved -ne $expected -or
    (Split-Path -Parent $resolvedTarget) -ne $root -or
    (Split-Path -Parent $resolved) -ne $resolvedTarget) {
    throw 'Unexpected preview path'
}
foreach ($path in @($resolvedTarget, $resolved)) {
    $item = Get-Item -LiteralPath $path
    if (!($item.PSIsContainer) -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Unexpected preview link'
    }
}
$marker = Join-Path $resolved '.preview-owner'
if (!(Test-Path -LiteralPath $marker -PathType Leaf)) {
    throw 'Preview ownership marker missing'
}
$item = Get-Item -LiteralPath $marker
if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Unexpected preview marker link'
}
if (([IO.File]::ReadAllText($marker)).Trim() -cne $owner) {
    throw 'Unexpected preview owner'
}
Remove-Item -LiteralPath $resolved -Recurse -Force
Write-Output 'Removed isolated preview workspace'
