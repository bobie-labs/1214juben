function Initialize-IsolatedRust([string]$Work) {
    # https://static.rust-lang.org/dist/channel-rust-1.93.1.toml
    $triple = 'x86_64-pc-windows-gnu'
    $archives = [ordered]@{
        'rustc'      = '6c383eec797a57ed3ad513eea89eaf409ed8a7c5ee010ad06158093236bef080'
        'cargo'      = '6b228f43fa104def6da0772e44435a18ee7dc84e49e025fe9f42f232f7766a95'
        'rust-std'   = '89b1d14935beac2d0b13c790e259aec7a691d90b95d1b4c956763cdbb0b47403'
        'rust-mingw' = '1747f669f9dd4604a1efc0eef76f86d1782b571875559f2d298bd6ad65ea70b9'
        'llvm-tools' = '86a2bbb36571bd3002d923edb0a5f9c51fed58a72d6b1783441c5c99d8faf1ff'
    }
    foreach ($pkg in $archives.Keys) {
        $name = "$pkg-1.93.1-$triple"
        $file = Join-Path $Work "$pkg.tar.gz"
        Write-Output "Fetching $name"
        $url = "https://rsproxy.cn/dist/2026-02-12/$name.tar.gz"
        $opts = @('--fail','--silent','--show-error','--location','--retry','2','--retry-delay','2','--max-time','240','--output',$file)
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
        tar.exe -xzf $file -C $Work --strip-components 2
        if ($LASTEXITCODE) { throw "Cannot extract $pkg" }
    }

    # GNU dlltool also needs as.exe. LLVM's multi-call binary selects its
    # integrated dlltool driver by executable name (llvm-ar.cpp, dlltoolDriverMain).
    $tools = Join-Path $Work "lib\rustlib\$triple\bin"
    Copy-Item -LiteralPath "$tools\llvm-ar.exe" -Destination "$tools\llvm-dlltool.exe"
    $env:Path = "$Work\bin;$tools;$env:Path"
    $env:RUSTFLAGS = '-C dlltool=llvm-dlltool.exe'
    $out = Join-Path $Work 'out'
    $env:CARGO_HOME = Join-Path $Work 'cargo-home'
    $env:CARGO_TARGET_DIR = $out
    $env:CARGO_BUILD_TARGET_DIR = $out
    $env:CARGO_BUILD_BUILD_DIR = $out
    Remove-Item Env:CARGO_BUILD_TARGET -ErrorAction SilentlyContinue
    & "$Work\bin\rustc.exe" --version --verbose
    if ($LASTEXITCODE) { throw 'Compiler unavailable' }
    & "$Work\bin\cargo.exe" --version
    if ($LASTEXITCODE) { throw 'Cargo unavailable' }
}