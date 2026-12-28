function Invoke-RustCurlDownload {
    param(
        [Parameter(Mandatory)][string]$Url,
        [Parameter(Mandatory)][string]$File,
        [bool]$Resume,
        [Parameter(Mandatory)][int]$MaxTimeSeconds
    )
    $opts = @('--fail','--silent','--show-error','--max-time',"$MaxTimeSeconds",'--output',$File)
    if ($Resume) {
        $opts += @('--continue-at','-')
    }
    curl.exe @opts $Url
    return $LASTEXITCODE
}

function Get-VerifiedRustArchive {
    param(
        [Parameter(Mandatory)][string]$Component,
        [Parameter(Mandatory)][string]$Url,
        [Parameter(Mandatory)][string]$File,
        [Parameter(Mandatory)][string]$Sha256,
        [int]$MaxAttempts = 4,
        [int]$MaxTimeSeconds = 240,
        [scriptblock]$Downloader = $null
    )
    if ($MaxAttempts -lt 1) { throw 'Invalid Rust archive retry budget' }
    if ($MaxTimeSeconds -lt 1) { throw 'Invalid Rust archive transfer timeout' }
    if ($Sha256 -cnotmatch '^[0-9a-fA-F]{64}$') {
        throw "Invalid Rust archive SHA256 for $Component"
    }
    $expected = $Sha256.ToLowerInvariant()
    $archiveLength = {
        param([string]$Path)
        if (!(Test-Path -LiteralPath $Path -PathType Leaf)) { return [long]0 }
        return [long](Get-Item -LiteralPath $Path).Length
    }
    $isVerified = {
        param([string]$Path, [string]$Digest)
        if (!(Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
        return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant() -eq $Digest
    }
    if (& $isVerified $File $expected) {
        return
    }
    $lastTransfer = $null
    for ($attempt = 1; $attempt -le $MaxAttempts; $attempt++) {
        $beforeLength = & $archiveLength $File
        $partial = $beforeLength -gt 0
        if ($null -eq $Downloader) {
            $transfer = Invoke-RustCurlDownload -Url $Url -File $File -Resume $partial -MaxTimeSeconds $MaxTimeSeconds
        } else {
            $request = [pscustomobject]@{
                Component = $Component
                Attempt = $attempt
                MaxAttempts = $MaxAttempts
                Url = $Url
                File = $File
                Resume = $partial
                MaxTimeSeconds = $MaxTimeSeconds
            }
            $transfer = & $Downloader $request
        }
        if ($null -eq $transfer) { throw "Unverified Rust component: $Component (missing transfer exit code)" }
        try {
            $transfer = [int]$transfer
        } catch {
            throw "Unverified Rust component: $Component (invalid transfer exit code)"
        }
        $lastTransfer = $transfer
        if ($transfer -notin 0,18,28,56) {
            throw "Unverified Rust component: $Component (curl exit $transfer)"
        }
        $afterLength = & $archiveLength $File
        if (& $isVerified $File $expected) {
            if ($transfer -ne 0) {
                Write-Warning "Transport $transfer ended for $Component. Full SHA256 matches manifest."
            }
            return
        }
        if ($transfer -eq 0) {
            throw "Unverified Rust component: $Component (curl exit 0 but SHA256 mismatch)"
        }
        if ($attempt -lt $MaxAttempts) {
            $continuation = if ($afterLength -gt 0) { "resuming at $afterLength bytes" } else { 'retrying from zero bytes' }
            Write-Warning "Transfer $transfer interrupted for $Component ($continuation). Retrying attempt $($attempt + 1) of $MaxAttempts."
        }
    }
    throw "Unverified Rust component: $Component (retry budget exhausted after $MaxAttempts attempts; last curl exit $lastTransfer)"
}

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
        $url = "https://static.rust-lang.org/dist/2026-02-12/$name.tar.gz"
        Get-VerifiedRustArchive -Component $pkg -Url $url -File $file -Sha256 $archives[$pkg]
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
