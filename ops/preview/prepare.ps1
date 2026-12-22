#requires -Version 7.0
# Local owner preview only. Run from the integrated main checkout.
param(
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{40}$')][string]$Commit,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$Sha256,
    [string]$Models
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$tree = git -C $repo rev-parse "${Commit}^{tree}"
if ($LASTEXITCODE -ne 0 -or $tree -cne (git -C $repo rev-parse 'HEAD^{tree}') -or
        (git -C $repo branch --show-current) -cne 'main' -or (git -C $repo status --porcelain)) {
    throw '请从与受验提交内容一致、干净的主线准备入口。'
}
$private = Join-Path $repo 'private'
$bin = Join-Path $private "runtime/$Commit/studio-local.exe"
if ((Get-FileHash -LiteralPath $bin).Hash -ne $Sha256) { throw '作品库校验失败。' }
$base = Join-Path $private '本机工坊'
$versions = Join-Path $base '版本'
$snapshot = Join-Path $versions $Commit
$config = Join-Path $base 'workshop.json'
if ($Models) { $Models = (Resolve-Path -LiteralPath $Models).Path }
[void][IO.Directory]::CreateDirectory($versions)
$scratch = Join-Path $versions ([guid]::NewGuid().ToString('N'))
[void](New-Item -ItemType Directory -Path $scratch)
$sources = @('apps/desktop/ui','apps/desktop/planning','apps/desktop/agent','apps/desktop/local','apps/gateway/src','apps/research','ops/preview')
if (Test-Path -LiteralPath $snapshot) {
    $build = Get-Content -LiteralPath (Join-Path $snapshot 'build.json') -Raw | ConvertFrom-Json
    if ($build.commit -cne $Commit -or $build.sha256 -ne $Sha256 -or
            (Get-FileHash -LiteralPath (Join-Path $snapshot 'studio-local.exe')).Hash -ne $Sha256) {
        throw '已有的程序与受验版本不一致。'
    }
    & node.exe (Join-Path $PSScriptRoot 'verify-snapshot.mjs') $repo $snapshot $Commit @sources
    if ($LASTEXITCODE -ne 0) { throw '已有的入口与受验源码不一致，保留原目录。' }
} else {
    $zip = Join-Path $scratch 'source.tar'
    $bundle = Join-Path $scratch 'snapshot'
    [void](New-Item -ItemType Directory -Path $bundle)
    git -C $repo archive --format=tar "--output=$zip" $Commit -- @sources
    if ($LASTEXITCODE -ne 0) { throw '取受验源码失败。' }
    tar.exe -xf $zip -C $bundle
    if ($LASTEXITCODE -ne 0) { throw '取出源码失败。' }
    Remove-Item -LiteralPath $zip
    Copy-Item -LiteralPath $bin -Destination $bundle
    @{commit=$Commit;sha256=$Sha256.ToLowerInvariant()} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $bundle 'build.json') -Encoding utf8NoBOM
    & node.exe --input-type=module -e "await import((await import('node:url')).pathToFileURL(process.argv[1]))" (Join-Path $bundle 'ops/preview/workstation.mjs')
    if ($LASTEXITCODE -ne 0) { throw '请检查 Node.js 版本和工坊目录。' }
    [IO.Directory]::Move($bundle, $snapshot)
}
if (!(Test-Path -LiteralPath $config)) {
    $settings = @{research=(Join-Path $repo 'data/research')}
    if ($Models) { $settings.models = $Models }
    $newConfig = Join-Path $scratch 'workshop.json'
    $settings | ConvertTo-Json | Set-Content -LiteralPath $newConfig -Encoding utf8NoBOM
    [IO.File]::Move($newConfig, $config)
}
$shortcut = Join-Path $scratch 'launch.lnk'
$link = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
$link.TargetPath = Join-Path $PSHOME 'pwsh.exe'
$link.WorkingDirectory = $snapshot
$link.Arguments = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -File "' + (Join-Path $snapshot 'ops/preview/open.ps1') + '"'
$link.Description = '漫剧工坊 · 本机预览 ' + $Commit.Substring(0,8)
$link.Save()
$entry = Join-Path $private '漫剧工坊.lnk'
[IO.File]::Move($shortcut, $entry, $true)
[IO.Directory]::Delete($scratch, $false)
Write-Output $entry
