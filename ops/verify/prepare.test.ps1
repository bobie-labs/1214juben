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
    $head = (git -C $fixture rev-parse HEAD).Trim()
    $prepare = Join-Path $ops 'prepare.ps1'
    $config = Join-Path $fixture 'private/本机工坊/workshop.json'
    $entry = Join-Path $fixture 'private/漫剧工坊.lnk'
    $snapshot = Join-Path $fixture "private/本机工坊/版本/$head"

    function New-Bundle([string]$name, [string]$commit, [string]$content, [string]$runId = '9001', [string]$workflowSha = $commit) {
        $dir = Join-Path $fixture "private/检查/$name"
        [void][IO.Directory]::CreateDirectory($dir)
        $exe = Join-Path $dir 'studio-local.exe'
        Set-Content -LiteralPath $exe -Value $content -NoNewline
        $hash = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLowerInvariant()
        $manifest = [ordered]@{commit=$commit;sha256=$hash;run_id=$runId;run_attempt='1';workflow_sha=$workflowSha}
        $manifestPath = Join-Path $dir 'build.json'
        [IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
        return @{Dir=$dir;Exe=$exe;Hash=$hash;Manifest=$manifestPath}
    }
    function Expect-Failure([scriptblock]$action, [string]$label) {
        try { $null = & $action } catch { return }
        throw "$label did not fail"
    }
    function Shortcut-Hash() {
        return (Get-FileHash -LiteralPath $entry -Algorithm SHA256).Hash
    }
    function Shortcut-Arguments() {
        return (New-Object -ComObject WScript.Shell).CreateShortcut($entry).Arguments
    }

    $bundle = New-Bundle 'bundle' $head 'fixture'
    & $prepare -Bundle $bundle.Dir
    if (!(Test-Path -LiteralPath $config -PathType Leaf)) { throw 'first setup' }
    if (!(Test-Path -LiteralPath (Join-Path $snapshot 'apps/desktop/planning/empty.mjs'))) { throw 'missing planning modules' }
    $saved = Get-Content -LiteralPath (Join-Path $snapshot 'build.json') -Raw | ConvertFrom-Json
    if ($saved.commit -cne $head -or $saved.sha256 -cne $bundle.Hash -or $saved.run_id -cne '9001' -or $saved.workflow_sha -cne $head) {
        throw 'snapshot manifest mismatch'
    }
    $expected = (Get-FileHash -LiteralPath $config).Hash
    & $prepare -Bundle $bundle.Dir -Models $bundle.Exe
    if ($expected -ne (Get-FileHash -LiteralPath $config).Hash) { throw 'settings changed' }
    if (!(Test-Path -LiteralPath $entry) -or (Shortcut-Arguments) -notlike "*$head*open.ps1*") { throw 'shortcut mismatch' }
    $goodShortcut = Shortcut-Hash

    $missing = New-Bundle 'missing' $head 'fixture'
    Remove-Item -LiteralPath $missing.Manifest
    Expect-Failure { & $prepare -Bundle $missing.Dir } 'missing manifest'
    if ((Shortcut-Hash) -ne $goodShortcut) { throw 'shortcut changed on missing manifest' }

    $noExe = New-Bundle 'no-exe' $head 'fixture'
    Remove-Item -LiteralPath $noExe.Exe
    Expect-Failure { & $prepare -Bundle $noExe.Dir } 'missing executable'
    if ((Shortcut-Hash) -ne $goodShortcut) { throw 'shortcut changed on missing executable' }

    $invalid = New-Bundle 'invalid-manifest' $head 'fixture'
    $raw = Get-Content -LiteralPath $invalid.Manifest -Raw | ConvertFrom-Json
    $raw.run_id = 'not-a-run'
    [IO.File]::WriteAllText($invalid.Manifest, ($raw | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
    Expect-Failure { & $prepare -Bundle $invalid.Dir } 'invalid manifest'
    if ((Shortcut-Hash) -ne $goodShortcut) { throw 'shortcut changed on invalid manifest' }

    $foreign = New-Bundle 'foreign-workflow' $head 'fixture' '9001' ('f' * 40)
    Expect-Failure { & $prepare -Bundle $foreign.Dir } 'workflow sha mismatch'
    if ((Shortcut-Hash) -ne $goodShortcut) { throw 'shortcut changed on workflow sha mismatch' }

    $tampered = New-Bundle 'tampered-exe' $head 'fixture'
    Set-Content -LiteralPath $tampered.Exe -Value 'tampered' -NoNewline
    Expect-Failure { & $prepare -Bundle $tampered.Dir } 'tampered bundle executable'
    if ((Shortcut-Hash) -ne $goodShortcut) { throw 'shortcut changed on tampered executable' }

    Set-Content -LiteralPath (Join-Path $snapshot 'apps/desktop/planning/empty.mjs') -Value 'export { tampered }'
    Expect-Failure { & $prepare -Bundle $bundle.Dir 2>$null } 'tampered source snapshot'
    if ((Shortcut-Hash) -ne $goodShortcut) { throw 'shortcut changed on tampered source snapshot' }
    Set-Content -LiteralPath (Join-Path $snapshot 'apps/desktop/planning/empty.mjs') -Value 'export {}'

    Set-Content -LiteralPath (Join-Path $snapshot 'build.json') -Value '{"commit":"broken"}' -NoNewline
    Expect-Failure { & $prepare -Bundle $bundle.Dir } 'tampered snapshot manifest'
    if ((Shortcut-Hash) -ne $goodShortcut) { throw 'shortcut changed on tampered snapshot manifest' }
    Copy-Item -LiteralPath $bundle.Manifest -Destination (Join-Path $snapshot 'build.json') -Force

    Set-Content -LiteralPath (Join-Path $snapshot 'studio-local.exe') -Value 'changed' -NoNewline
    Expect-Failure { & $prepare -Bundle $bundle.Dir } 'tampered snapshot executable'
    if ((Shortcut-Hash) -ne $goodShortcut) { throw 'shortcut changed on tampered snapshot executable' }
    Copy-Item -LiteralPath $bundle.Exe -Destination (Join-Path $snapshot 'studio-local.exe') -Force

    Set-Content -LiteralPath (Join-Path $fixture 'apps/desktop/planning/empty.mjs') -Value 'export { }'
    git -C $fixture add apps/desktop/planning/empty.mjs
    git -C $fixture -c user.name=Fixture -c user.email=fixture@example.invalid -c commit.gpgsign=false -c core.hooksPath=NUL commit -qm advance
    if ($LASTEXITCODE) { throw 'fixture advance' }
    $next = (git -C $fixture rev-parse HEAD).Trim()
    $oldBundle = New-Bundle 'old-bundle' $head 'fixture'
    Expect-Failure { & $prepare -Bundle $oldBundle.Dir } 'commit tree mismatch'
    if ((Shortcut-Hash) -ne $goodShortcut) { throw 'shortcut changed on commit mismatch' }

    $nextBundle = New-Bundle 'next-bundle' $next 'next-fixture'
    & $prepare -Bundle $nextBundle.Dir
    if ((Shortcut-Arguments) -notlike "*$next*open.ps1*") { throw 'shortcut not updated for next version' }
    $nextShortcut = Shortcut-Hash

    $broken = New-Bundle 'broken-upgrade' $next 'different-content'
    Expect-Failure { & $prepare -Bundle $broken.Dir } 'failed upgrade'
    if ((Shortcut-Hash) -ne $nextShortcut -or (Shortcut-Arguments) -notlike "*$next*open.ps1*") {
        throw 'failed upgrade replaced the previous shortcut'
    }
    Write-Output 'RuntimeBundle manifest, snapshot checks, first setup, repeated setup and shortcut safety verified'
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
