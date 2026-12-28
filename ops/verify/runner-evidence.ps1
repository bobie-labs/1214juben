$ErrorActionPreference = 'Stop'

function Get-RequiredEnv([string]$name) {
    $value = [Environment]::GetEnvironmentVariable($name)
    if ([string]::IsNullOrWhiteSpace($value)) { throw "Missing $name" }
    return $value.Trim()
}

function Get-Flag([string]$name) {
    $value = Get-RequiredEnv $name
    if ($value -cnotin @('true', 'false')) { throw "Unexpected $name" }
    return $value -ceq 'true'
}

function Assert-PlainDirectory([string]$path, [string]$label) {
    $full = [IO.Path]::GetFullPath($path)
    if (!(Test-Path -LiteralPath $full -PathType Container)) { throw "Missing $label" }
    $item = Get-Item -LiteralPath $full -Force
    if (!($item.PSIsContainer) -or (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)) {
        throw "Unexpected $label link"
    }
    $resolved = (Resolve-Path -LiteralPath $full).Path
    if ($resolved -ne $full) { throw "Unexpected $label path" }
    return $full
}

function Assert-NoReparsePointInChain([string]$path) {
    $cursor = [IO.Path]::GetFullPath($path)
    while (![string]::IsNullOrWhiteSpace($cursor)) {
        if (Test-Path -LiteralPath $cursor) {
            $item = Get-Item -LiteralPath $cursor -Force
            if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                throw 'Unexpected evidence path link'
            }
        }
        $parent = Split-Path -Parent $cursor
        if ([string]::IsNullOrWhiteSpace($parent) -or $parent -eq $cursor) { break }
        $cursor = $parent
    }
}

function Test-PathWithin([string]$candidate, [string]$container) {
    $candidatePath = [IO.Path]::GetFullPath($candidate)
    $containerPath = [IO.Path]::GetFullPath($container)
    if ($candidatePath -ieq $containerPath) { return $true }
    $prefix = $containerPath.TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
    return $candidatePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)
}

function Get-Sha256([string]$path) {
    $stream = [IO.File]::OpenRead($path)
    try {
        $sha = [Security.Cryptography.SHA256]::Create()
        try {
            $hash = $sha.ComputeHash($stream)
        } finally {
            $sha.Dispose()
        }
    } finally {
        $stream.Dispose()
    }
    return ([BitConverter]::ToString($hash)).Replace('-', '').ToLowerInvariant()
}

$workspace = Assert-PlainDirectory (Get-RequiredEnv 'GITHUB_WORKSPACE') 'workspace'
$evidenceRootRaw = Get-RequiredEnv 'EVIDENCE_ROOT'
if (![IO.Path]::IsPathRooted($evidenceRootRaw)) { throw 'Evidence root must be absolute' }
$evidenceRoot = [IO.Path]::GetFullPath($evidenceRootRaw)
if ((Test-PathWithin $evidenceRoot $workspace) -or (Test-PathWithin $workspace $evidenceRoot)) {
    throw 'Evidence root must be outside the checked-out workspace'
}

$runId = Get-RequiredEnv 'GITHUB_RUN_ID'
$runAttempt = Get-RequiredEnv 'GITHUB_RUN_ATTEMPT'
if ($runId -cnotmatch '^[0-9]+$' -or $runAttempt -cnotmatch '^[0-9]+$') {
    throw 'Unexpected evidence run context'
}
$candidate = Get-RequiredEnv 'CANDIDATE_COMMIT'
$rules = Get-RequiredEnv 'RULES_SHA'
if ($candidate -cnotmatch '^[0-9a-f]{40}$' -or $rules -cnotmatch '^[0-9a-f]{40}$') {
    throw 'Unexpected evidence commit context'
}
$release = Get-Flag 'RELEASE_MODE'
$deliver = Get-Flag 'DELIVER_MODE'
$season200 = Get-Flag 'JOURNEY_SEASON_200'
$result = Get-RequiredEnv 'EVIDENCE_RESULT'
if ($result -cnotin @('success', 'failure', 'cancelled')) { throw 'Unexpected evidence result' }

$outcomes = @{}
foreach ($name in @('windows', 'portable', 'installer', 'journeys')) {
    $outcome = Get-RequiredEnv ($name.ToUpperInvariant() + '_OUTCOME')
    if ($outcome -cnotin @('success', 'failure', 'cancelled', 'skipped')) {
        throw "Unexpected $name outcome"
    }
    $outcomes[$name] = $outcome
}
if (!$release -and $outcomes['installer'] -cne 'skipped') { throw 'Installer outcome must be skipped outside release mode' }

$prNumber = [Environment]::GetEnvironmentVariable('PR_NUMBER')
if ([string]::IsNullOrWhiteSpace($prNumber)) {
    $prNumber = $null
} else {
    $prNumber = $prNumber.Trim()
    if ($prNumber -cnotmatch '^[1-9][0-9]*$') { throw 'Unexpected PR number' }
}
if ($release -and $null -ne $prNumber) { throw 'Release mode must not include a PR number' }
if (!$release -and $null -eq $prNumber) { throw 'Missing PR number' }

$version = $null
if ($release) {
    $version = Get-RequiredEnv 'RELEASE_VERSION'
    if ($version -cnotmatch '^[A-Za-z0-9._-]+$') { throw 'Unexpected release version' }
}

$owner = [Environment]::GetEnvironmentVariable('PREVIEW_OWNER')
if ([string]::IsNullOrWhiteSpace($owner)) {
    $owner = $null
} else {
    $owner = $owner.Trim()
    if ($owner -cnotmatch '^[0-9a-f]{32}$') { throw 'Unexpected preview owner' }
}

$previewName = "preview-$runId-$runAttempt"
$previewRel = "target/$previewName"
$previewDir = Get-RequiredEnv 'PREVIEW_DIR'
if ($previewDir -cnotin @("target/$previewName", "target\$previewName")) { throw 'Unexpected preview directory' }

Assert-NoReparsePointInChain $evidenceRoot
if (!(Test-Path -LiteralPath $evidenceRoot)) {
    [void][IO.Directory]::CreateDirectory($evidenceRoot)
}
$evidenceRoot = Assert-PlainDirectory $evidenceRoot 'evidence root'
$runName = "run-$runId-$runAttempt"
$runDir = [IO.Path]::GetFullPath((Join-Path $evidenceRoot $runName))
if (Test-Path -LiteralPath $runDir) { throw 'Runner evidence directory already exists' }
[void][IO.Directory]::CreateDirectory($runDir)
$runDir = Assert-PlainDirectory $runDir 'runner evidence run'
if ((Split-Path -Parent $runDir) -ne $evidenceRoot -or (Split-Path -Leaf $runDir) -cne $runName) {
    throw 'Unexpected runner evidence directory'
}

$now = [DateTime]::UtcNow
$culture = [Globalization.CultureInfo]::InvariantCulture
$recordedAt = $now.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", $culture)
$expiresAt = $now.AddDays(3).ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", $culture)

function New-EvidenceSubdirectory([string]$path) {
    [void][IO.Directory]::CreateDirectory($path)
    return Assert-PlainDirectory $path 'evidence output directory'
}

$notes = @()
$sources = @()
$missing = @()
$previewPresent = $false

if ($null -eq $owner) {
    $notes += 'preview workspace was not owned by this run'
} else {
    try {
        $target = Assert-PlainDirectory (Join-Path $workspace 'target') 'preview parent'
        if ((Split-Path -Parent $target) -ne $workspace -or (Split-Path -Leaf $target) -cne 'target') {
            throw 'Unexpected preview parent'
        }
        $preview = Assert-PlainDirectory (Join-Path $target $previewName) 'preview workspace'
        if ((Split-Path -Parent $preview) -ne $target -or (Split-Path -Leaf $preview) -cne $previewName) {
            throw 'Unexpected preview workspace'
        }
        $marker = Join-Path $preview '.preview-owner'
        if (!(Test-Path -LiteralPath $marker -PathType Leaf)) { throw 'Preview ownership marker missing' }
        $markerItem = Get-Item -LiteralPath $marker -Force
        if ($markerItem.PSIsContainer -or (($markerItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)) {
            throw 'Unexpected preview marker link'
        }
        if (([IO.File]::ReadAllText($marker)).Trim() -cne $owner) { throw 'Unexpected preview owner' }
        $previewPresent = $true

        $buildPath = Join-Path $preview 'build.json'
        if (Test-Path -LiteralPath $buildPath -PathType Leaf) {
            $item = Get-Item -LiteralPath $buildPath -Force
            if ($item.PSIsContainer -or (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)) {
                throw 'Unexpected build.json link'
            }
            $sources += [pscustomobject]@{ Kind = 'build'; Source = 'build.json'; FullPath = $item.FullName }
        }
        $programPath = Join-Path $preview 'studio-local.exe'
        if (Test-Path -LiteralPath $programPath -PathType Leaf) {
            $item = Get-Item -LiteralPath $programPath -Force
            if ($item.PSIsContainer -or (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)) {
                throw 'Unexpected studio-local link'
            }
            $sources += [pscustomobject]@{ Kind = 'program'; Source = 'studio-local.exe'; FullPath = $item.FullName }
        }
        $screens = Join-Path $preview 'screens'
        if (Test-Path -LiteralPath $screens) {
            $screens = Assert-PlainDirectory $screens 'preview screens'
            if ((Split-Path -Parent $screens) -ne $preview -or (Split-Path -Leaf $screens) -cne 'screens') {
                throw 'Unexpected preview screens'
            }
            foreach ($file in @(Get-ChildItem -LiteralPath $screens -File -Filter '*.png' | Sort-Object Name)) {
                if (($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                    throw 'Unexpected screenshot link'
                }
                $sources += [pscustomobject]@{ Kind = 'screen'; Source = "screens/$($file.Name)"; FullPath = $file.FullName }
            }
        }
        if ($release) {
            foreach ($file in @(Get-ChildItem -LiteralPath $preview -File -Filter '*-Setup.zip' | Sort-Object Name)) {
                if (($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                    throw 'Unexpected installer link'
                }
                $sources += [pscustomobject]@{ Kind = 'installer'; Source = $file.Name; FullPath = $file.FullName }
            }
        }
    } catch {
        $notes += "preview evidence rejected: $($_.Exception.Message)"
        $sources = @()
        $previewPresent = $false
    }
}

$expected = @('studio-local.exe', 'build.json')
if ($deliver) { $expected += 'screens/*.png' }
if ($release) { $expected += '*-Setup.zip' }
foreach ($label in $expected) {
    $present = switch ($label) {
        'screens/*.png' { @($sources | Where-Object { $_.Kind -eq 'screen' }).Count -gt 0 }
        '*-Setup.zip' { @($sources | Where-Object { $_.Kind -eq 'installer' }).Count -gt 0 }
        'studio-local.exe' { @($sources | Where-Object { $_.Kind -eq 'program' }).Count -gt 0 }
        'build.json' { @($sources | Where-Object { $_.Kind -eq 'build' }).Count -gt 0 }
    }
    if (!$previewPresent -or !$present) { $missing += $label }
}

$files = @()
foreach ($source in $sources) {
    $sourceHash = Get-Sha256 $source.FullPath
    if ($sourceHash -cnotmatch '^[0-9a-f]{64}$') { throw "Unexpected digest for $($source.Source)" }
    $storedRel = $null
    if ($source.Kind -eq 'build') {
        $storedRel = 'build.json'
    } elseif ($source.Kind -eq 'program' -and ($release -or $deliver)) {
        $storedRel = 'files/studio-local.exe'
    } elseif ($source.Kind -eq 'screen' -and $deliver) {
        $storedRel = "screens/$([IO.Path]::GetFileName($source.FullPath))"
    } elseif ($source.Kind -eq 'installer' -and $release) {
        $storedRel = "files/$([IO.Path]::GetFileName($source.FullPath))"
    }
    if ($null -ne $storedRel) {
        $storedPath = [IO.Path]::GetFullPath((Join-Path $runDir $storedRel))
        $parentDir = Split-Path -Parent $storedPath
        if (!(Test-Path -LiteralPath $parentDir)) { [void](New-EvidenceSubdirectory $parentDir) }
        [IO.File]::Copy($source.FullPath, $storedPath, $false)
        $copiedHash = Get-Sha256 $storedPath
        if ($copiedHash -cne $sourceHash) { throw "Copied evidence digest mismatch: $($source.Source)" }
        $storedRel = $storedRel.Replace('\', '/')
    }
    $bytes = [int64](Get-Item -LiteralPath $source.FullPath -Force).Length
    $files += [ordered]@{
        source = $source.Source
        bytes = $bytes
        sha256 = $sourceHash
        stored = $storedRel
    }
}

$commands = @(
    [ordered]@{ name = 'windows'; command = './ops/verify/windows.ps1'; outcome = $outcomes['windows'] },
    [ordered]@{ name = 'portable'; command = "node ops/verify/portable.mjs $previewRel/studio-local.exe"; outcome = $outcomes['portable'] }
)
if ($release) {
    $commands += [ordered]@{
        name = 'installer'
        command = "node ops/release/release.mjs build-installer --runtime-bundle $previewRel --version $version --commit $candidate --output $previewRel/1214juben-$version-Setup.zip"
        outcome = $outcomes['installer']
    }
}
$commands += [ordered]@{ name = 'journeys'; command = './ops/verify/journeys.ps1'; outcome = $outcomes['journeys'] }

$manifest = [ordered]@{
    schema = 'runner-evidence/v1'
    candidate_commit = $candidate
    rules_sha = $rules
    run_id = $runId
    run_attempt = $runAttempt
    release = $release
    deliver = $deliver
    season200 = $season200
    pr_number = $prNumber
    result = $result
    recorded_at = $recordedAt
    retention_days = 3
    expires_at = $expiresAt
    preview_present = $previewPresent
    commands = @($commands)
    missing = @($missing)
    notes = @($notes)
    files = @($files)
}
$utf8 = [Text.UTF8Encoding]::new($false)
$manifestPath = Join-Path $runDir 'manifest.json'
[IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 8), $utf8)
$manifestHash = Get-Sha256 $manifestPath
$sidecarPath = Join-Path $runDir 'manifest.sha256'
[IO.File]::WriteAllText($sidecarPath, "$manifestHash  manifest.json`n", $utf8)
Write-Output "Runner evidence: path=$runDir manifest=manifest.json sha256=$manifestHash sidecar=manifest.sha256 result=$result retention_days=3 expires_at=$expiresAt"
if ($missing.Count -gt 0) {
    Write-Output ("Runner evidence missing: " + ($missing -join ', '))
}
if ($result -ceq 'success' -and $missing.Count -gt 0) {
    throw ("Missing required evidence: " + ($missing -join ', '))
}
