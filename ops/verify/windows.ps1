$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath $env:GITHUB_WORKSPACE).Path
if ($root -ne (Get-Location).Path -or $env:RUNNER_OS -ne 'Windows') { throw 'Unexpected workspace' }

function Assert-PlainDirectory([string]$path, [string]$label) {
    $full = [IO.Path]::GetFullPath($path)
    if (!(Test-Path -LiteralPath $full -PathType Container)) { throw "Missing $label" }
    $resolved = (Resolve-Path -LiteralPath $full).Path
    if ($resolved -ne $full -or ((Get-Item -LiteralPath $full).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Unexpected $label"
    }
    return $resolved
}

# https://static.rust-lang.org/dist/channel-rust-1.93.1.toml
$triple = 'x86_64-pc-windows-gnu'
$archives = [ordered]@{
    'rustc'      = '6c383eec797a57ed3ad513eea89eaf409ed8a7c5ee010ad06158093236bef080'
    'cargo'      = '6b228f43fa104def6da0772e44435a18ee7dc84e49e025fe9f42f232f7766a95'
    'rust-std'   = '89b1d14935beac2d0b13c790e259aec7a691d90b95d1b4c956763cdbb0b47403'
    'rust-mingw' = '1747f669f9dd4604a1efc0eef76f86d1782b571875559f2d298bd6ad65ea70b9'
    'llvm-tools' = '86a2bbb36571bd3002d923edb0a5f9c51fed58a72d6b1783441c5c99d8faf1ff'
}

# Own just this run's toolchain, Cargo downloads and build output inside repo tmp.
$tmp = [IO.Path]::GetFullPath((Join-Path $root 'tmp'))
if (!(Test-Path -LiteralPath $tmp -PathType Container)) {
    [void][IO.Directory]::CreateDirectory($tmp)
}
$tmp = Assert-PlainDirectory $tmp 'temp root'
if ($tmp -ne [IO.Path]::GetFullPath((Join-Path $root 'tmp'))) { throw 'Unexpected temp root' }
$workName = 'ci-' + [guid]::NewGuid().ToString('N').Substring(0,12)
$work = Join-Path $tmp $workName
if (Test-Path -LiteralPath $work) { throw 'Rust workspace already exists' }
[void][IO.Directory]::CreateDirectory($work)
$work = Assert-PlainDirectory $work 'Rust workspace'
if ((Split-Path -Parent $work) -ne $tmp -or (Split-Path -Leaf $work) -cne $workName) { throw 'Unexpected Rust workspace' }
$workMarker = Join-Path $work '.ci-owner'
$workOwner = [guid]::NewGuid().ToString('N')
[IO.File]::WriteAllText($workMarker, $workOwner)
$env:TEMP = $env:TMP = $env:TMPDIR = $work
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
    $out = Join-Path $work 'out'
    $env:CARGO_HOME = Join-Path $work 'cargo-home'
    $env:CARGO_TARGET_DIR = $out
    $env:CARGO_BUILD_TARGET_DIR = $out
    $env:CARGO_BUILD_BUILD_DIR = $out
    Remove-Item Env:CARGO_BUILD_TARGET -ErrorAction SilentlyContinue
    & "$work\bin\rustc.exe" --version --verbose
    if ($LASTEXITCODE) { throw 'Compiler unavailable' }
    & "$work\bin\cargo.exe" --version
    if ($LASTEXITCODE) { throw 'Cargo unavailable' }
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
    if ($null -ne $workOwner -and (Test-Path -LiteralPath $work)) {
        $safeTmp = Assert-PlainDirectory $tmp 'temp root'
        $safeWork = Assert-PlainDirectory $work 'Rust workspace'
        if ($safeTmp -ne [IO.Path]::GetFullPath((Join-Path $root 'tmp')) -or
            $safeWork -ne $work -or
            (Split-Path -Parent $safeWork) -ne $safeTmp -or
            (Split-Path -Leaf $safeWork) -cne $workName -or
            !(Test-Path -LiteralPath $workMarker -PathType Leaf)) {
            throw 'Unexpected Rust workspace cleanup destination'
        }
        $markerInfo = Get-Item -LiteralPath $workMarker
        if ($markerInfo.PSIsContainer -or ($markerInfo.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Unexpected Rust workspace ownership marker'
        }
        if (([IO.File]::ReadAllText($workMarker)).Trim() -cne $workOwner) {
            throw 'Unexpected Rust workspace ownership'
        }
        Remove-Item -LiteralPath $safeWork -Recurse -Force
        Write-Output 'Removed isolated Rust workspace'
    } elseif ($null -ne $workOwner) {
        Write-Output 'Isolated Rust workspace already absent'
    } else {
        Write-Output 'No isolated Rust workspace owned by this run'
    }
}
