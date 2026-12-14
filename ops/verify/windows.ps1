$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath $env:GITHUB_WORKSPACE).Path
if ($root -ne (Get-Location).Path -or $env:RUNNER_OS -ne 'Windows') { throw 'Unexpected workspace' }

# https://static.rust-lang.org/dist/channel-rust-1.93.1.toml
$triple = 'x86_64-pc-windows-gnu'
$archives = [ordered]@{
    'rustc'      = '6c383eec797a57ed3ad513eea89eaf409ed8a7c5ee010ad06158093236bef080'
    'cargo'      = '6b228f43fa104def6da0772e44435a18ee7dc84e49e025fe9f42f232f7766a95'
    'rust-std'   = '89b1d14935beac2d0b13c790e259aec7a691d90b95d1b4c956763cdbb0b47403'
    'rust-mingw' = '1747f669f9dd4604a1efc0eef76f86d1782b571875559f2d298bd6ad65ea70b9'
    'llvm-tools' = '86a2bbb36571bd3002d923edb0a5f9c51fed58a72d6b1783441c5c99d8faf1ff'
}

# Own just this run's toolchain, Cargo downloads and build output.
$work = Join-Path $root ('ci-' + [guid]::NewGuid().ToString('N').Substring(0,12))
New-Item -ItemType Directory -Path $work | Out-Null
try {
    foreach ($pkg in $archives.Keys) {
        $name = "$pkg-1.93.1-$triple"
        $file = Join-Path $work "$pkg.tar.gz"
        Write-Output "Fetching $name"
        $url = "https://static.rust-lang.org/dist/2026-02-12/$name.tar.gz"
        $opts = @('--fail','--silent','--show-error','--max-time','240','--output',$file)
        curl.exe @opts $url
        $transfer = $LASTEXITCODE
        if ($transfer -in 18,56 -and (Test-Path -LiteralPath $file -PathType Leaf) -and
            (Get-Item -LiteralPath $file).Length -gt 0 -and
            (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $archives[$pkg]) {
            Write-Warning "Transfer $transfer interrupted for $pkg. Resuming partial archive once."
            curl.exe @opts --continue-at - $url
            $transfer = $LASTEXITCODE
        }
        if ($transfer -notin 0,18,56 -or !(Test-Path -LiteralPath $file -PathType Leaf) -or
            (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $archives[$pkg]) {
            throw "Unverified Rust component: $pkg"
        }
        if ($transfer) { Write-Warning "Transport $transfer ended early for $pkg. Full SHA256 matches manifest." }
        tar.exe -xzf $file -C $work --strip-components 2
        if ($LASTEXITCODE) { throw "Cannot extract $pkg" }
    }

    # GNU dlltool also needs as.exe. LLVM's multi-call binary selects its
    # integrated dlltool driver by executable name (llvm-ar.cpp, dlltoolDriverMain).
    $tools = Join-Path $work "lib\rustlib\$triple\bin"
    Copy-Item -LiteralPath "$tools\llvm-ar.exe" -Destination "$tools\llvm-dlltool.exe"
    $env:Path = "$work\bin;$tools;$env:Path"
    $env:RUSTFLAGS = '-C dlltool=llvm-dlltool.exe'
    $env:TEMP = $env:TMP = $work
    $env:CARGO_HOME = Join-Path $work 'cargo-home'
    $env:CARGO_TARGET_DIR = Join-Path $work 'out'
    & "$work\bin\rustc.exe" --version --verbose
    if ($LASTEXITCODE) { throw 'Compiler unavailable' }
    & "$work\bin\cargo.exe" --version
    if ($LASTEXITCODE) { throw 'Cargo unavailable' }
    node ops/verify/check.mjs
    if ($LASTEXITCODE) { throw 'Workspace checks failed' }
    $preview = Join-Path $root $env:PREVIEW_DIR
    New-Item -ItemType Directory -Path $preview | Out-Null
    Copy-Item -LiteralPath "$work\out\debug\studio-local.exe" -Destination $preview
} finally {
    if ((Resolve-Path -LiteralPath $work).Path -ne $work -or (Split-Path -Parent $work) -ne $root -or
        (Get-Item -LiteralPath $work).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw 'Unexpected cleanup destination'
    }
    Remove-Item -LiteralPath $work -Recurse -Force
    Write-Output 'Removed isolated Rust workspace'
}
