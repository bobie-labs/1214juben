#requires -Version 7.0
# Exercise the actual installer with an inert binary and no model or manuscript.
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$fixture = Join-Path $repo ('private/检查/入口-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($fixture)
try {
    git -C $fixture init -q -b main
    if ($LASTEXITCODE) { throw 'fixture init' }
    git -C $fixture config --local core.autocrlf false
    foreach ($folder in 'apps/desktop/ui','apps/desktop/planning','apps/desktop/agent','apps/desktop/local','apps/gateway/src','apps/research') {
        $path = Join-Path $fixture $folder
        [void][IO.Directory]::CreateDirectory($path)
        Set-Content -LiteralPath (Join-Path $path 'empty.mjs') -Value 'export {}'
    }
    $ops = Join-Path $fixture 'ops/preview'
    [void][IO.Directory]::CreateDirectory($ops)
    foreach ($file in 'prepare.ps1','verify-snapshot.mjs','open.ps1') {
        Copy-Item -LiteralPath (Join-Path $repo "ops/preview/$file") -Destination $ops
    }
    Set-Content -LiteralPath (Join-Path $ops 'workstation.mjs') -Value 'export {}'
    Set-Content -LiteralPath (Join-Path $fixture '.gitignore') -Value 'private/'
    git -C $fixture add .gitignore ops apps
    git -C $fixture -c user.name=Fixture -c user.email=fixture@example.invalid -c commit.gpgsign=false -c core.hooksPath=NUL commit -qm fixture
    if ($LASTEXITCODE) { throw 'fixture commit' }
    $head = git -C $fixture rev-parse HEAD
    $bin = Join-Path $fixture "private/runtime/$head"
    [void][IO.Directory]::CreateDirectory($bin)
    $sample = Join-Path $bin 'studio-local.exe'
    Set-Content -LiteralPath $sample -Value 'fixture'
    $hash = (Get-FileHash -LiteralPath $sample).Hash
    $prepare = Join-Path $ops 'prepare.ps1'
    $config = Join-Path $fixture 'private/本机工坊/workshop.json'
    & $prepare -Commit $head -Sha256 $hash
    if (!(Test-Path -LiteralPath $config -PathType Leaf)) { throw 'first setup' }
    if (!(Test-Path -LiteralPath (Join-Path $fixture "private/本机工坊/版本/$head/apps/desktop/planning/empty.mjs"))) { throw 'missing planning modules' }
    $expected = (Get-FileHash -LiteralPath $config).Hash
    & $prepare -Commit $head -Sha256 $hash -Models $sample
    if ($expected -ne (Get-FileHash -LiteralPath $config).Hash) { throw 'settings changed' }
    $entry = Join-Path $fixture 'private/漫剧工坊.lnk'
    $info = (New-Object -ComObject WScript.Shell).CreateShortcut($entry)
    if (!(Test-Path -LiteralPath $entry) -or $info.Arguments -notlike "*$head*open.ps1*") { throw 'shortcut mismatch' }
    Write-Output 'First setup, repeated setup, retained settings and shortcut verified'
} finally {
    $expectedParent = [IO.Path]::GetFullPath((Join-Path $repo 'private/检查'))
    $actual = (Resolve-Path -LiteralPath $fixture).Path
    if ($actual -ne [IO.Path]::GetFullPath($fixture) -or
        (Split-Path -Parent $actual) -ne $expectedParent -or
        (Split-Path -Leaf $actual) -notmatch '^入口-[0-9a-f]{32}$' -or
        (Get-Item -LiteralPath $actual).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw 'Unexpected fixture location'
    }
    Remove-Item -LiteralPath $actual -Recurse -Force
}
