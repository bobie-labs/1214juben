# Install or upgrade 1214juben from an extracted installer package.
# Requires Windows PowerShell 5.1 or PowerShell 7+.
param(
    [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA '1214juben'),
    [string]$DataRoot = '',
    [switch]$NoSelfCheck,
    [switch]$Help
)
$ErrorActionPreference = 'Stop'
if ($Help) {
    Write-Output 'Usage: Install.ps1 [-InstallRoot <dir>] [-DataRoot <dir>] [-NoSelfCheck]'
    exit 0
}
$package = $PSScriptRoot
$manifestPath = Join-Path $package 'installer.json'
$buildPath = Join-Path $package 'build.json'
$exePath = Join-Path $package 'studio-local.exe'

function Fail([string]$Code, [string]$Message) {
    throw (New-Object System.Exception("[${Code}] ${Message}"))
}

function Sha256([string]$Path) {
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

# Windows 路径比较口径：文件系统不区分大小写，末尾分隔符也不影响指向同一个目录。
# 作品库目录的比较必须用同一口径，否则同一个目录换个写法就会被当成换目录。
function CanonicalPath([string]$Path) {
    $full = [IO.Path]::GetFullPath($Path)
    $trimmed = $full.TrimEnd([char[]]@('\', '/'))
    if ($trimmed.Length -lt 3) { return $full }
    return $trimmed
}

function SamePath([string]$Left, [string]$Right) {
    if ([string]::IsNullOrWhiteSpace($Left) -or [string]::IsNullOrWhiteSpace($Right)) { return $false }
    return [StringComparer]::OrdinalIgnoreCase.Equals((CanonicalPath $Left), (CanonicalPath $Right))
}

function Snapshot([string[]]$Paths) {
    $items = @()
    foreach ($path in $Paths) {
        if (Test-Path -LiteralPath $path) {
            $info = Get-Item -LiteralPath $path -Force
            if ($info.Attributes -band [IO.FileAttributes]::ReparsePoint) { Fail 'protected_link' "受保护数据目录是链接：$path" }
            $names = @(Get-ChildItem -LiteralPath $path -Recurse -File -Force -ErrorAction Stop |
                Sort-Object -Property FullName | ForEach-Object { $_.FullName })
            $items += [ordered]@{ path=$path; exists=$true; files=$names.Count; names=$names }
        } else {
            $items += [ordered]@{ path=$path; exists=$false; files=0; names=@() }
        }
    }
    return $items
}

function SameSnapshot($Before, $After) {
    return (($Before | ConvertTo-Json -Compress -Depth 8) -ceq ($After | ConvertTo-Json -Compress -Depth 8))
}

if (!(Test-Path -LiteralPath $manifestPath -PathType Leaf) -or
    !(Test-Path -LiteralPath $buildPath -PathType Leaf) -or
    !(Test-Path -LiteralPath $exePath -PathType Leaf)) {
    Fail 'installer_incomplete' '安装包缺少 installer.json、build.json 或 studio-local.exe。'
}
$meta = [IO.File]::ReadAllText($manifestPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
$build = [IO.File]::ReadAllText($buildPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
if ($meta.kind -cne '1214juben-windows-installer' -or $meta.platform -cne 'windows-x64' -or
    [string]::IsNullOrWhiteSpace($meta.version) -or $meta.version -cne $meta.installer_version -or
    $meta.commit_sha -cnotmatch '^[0-9a-f]{40}$' -or $meta.commit_sha -cne $build.commit -or
    $meta.build_sha256 -cnotmatch '^[0-9a-f]{64}$' -or $meta.build_sha256 -cne $build.sha256 -or
    $meta.files.'studio-local.exe' -cne $meta.build_sha256) {
    Fail 'installer_metadata' 'installer.json 与 build.json 的版本、提交或 SHA256 绑定无效。'
}
$expectedFiles = @(__REQUIRED_INSTALLER_FILES__)
foreach ($name in $expectedFiles) {
    if ($name -eq 'installer.json') { continue }
    if ($meta.files.$name -cnotmatch '^[0-9a-f]{64}$') { Fail 'installer_metadata' "缺少逐文件 SHA256：$name" }
    if ((Sha256 (Join-Path $package $name)) -cne $meta.files.$name) {
        Fail 'installer_digest_mismatch' "安装包文件 $name 的 SHA256 不符。"
    }
}

$InstallRoot = [IO.Path]::GetFullPath($InstallRoot)
$statePath = Join-Path $InstallRoot 'state.json'
$currentPath = Join-Path $InstallRoot 'current.txt'
$previousPath = Join-Path $InstallRoot 'previous.txt'
$versionsRoot = Join-Path $InstallRoot 'versions'
$hadCurrent = Test-Path -LiteralPath $currentPath -PathType Leaf
# 作品库目录只有一处真源：既有安装写下的 state.json.data_root。
# 升级若按本次参数、环境变量或默认目录重算，用户的作品就会从旧目录"消失"。
$existingState = $null
if (Test-Path -LiteralPath $statePath -PathType Leaf) {
    try { $existingState = [IO.File]::ReadAllText($statePath, [Text.Encoding]::UTF8) | ConvertFrom-Json } catch { $existingState = $null }
}
$recordedDataRoot = ''
if ($existingState -and $existingState.data_root -is [string] -and -not [string]::IsNullOrWhiteSpace($existingState.data_root)) {
    $recordedDataRoot = CanonicalPath ([string]$existingState.data_root)
}
$requestedDataRoot = $DataRoot
$requestedExplicit = -not [string]::IsNullOrWhiteSpace($DataRoot)
if ([string]::IsNullOrWhiteSpace($requestedDataRoot)) {
    if ($env:STUDIO_INSTALL_DATA) { $requestedDataRoot = $env:STUDIO_INSTALL_DATA }
    elseif ($env:STUDIO_DATA_ROOT) { $requestedDataRoot = $env:STUDIO_DATA_ROOT }
    else { $requestedDataRoot = Join-Path $InstallRoot 'data' }
}
$requestedDataRoot = CanonicalPath $requestedDataRoot
if ($recordedDataRoot) {
    if ($requestedExplicit -and -not (SamePath $requestedDataRoot $recordedDataRoot)) {
        Fail 'data_root_change_unsupported' "既有安装的作品库目录是 $recordedDataRoot；本次指定的作品库目录不同，暂不支持更换作品库目录，已停止。"
    }
    $DataRoot = $recordedDataRoot
} elseif ($hadCurrent) {
    Fail 'install_state_incomplete' "既有安装没有记录作品库目录（$statePath），无法确认作品位置，已停止。"
} else {
    $DataRoot = $requestedDataRoot
}
$before = Snapshot @($DataRoot)
$oldVersion = if ($hadCurrent) { ([IO.File]::ReadAllText($currentPath, [Text.Encoding]::UTF8)).Trim() } else { '' }
[void][IO.Directory]::CreateDirectory($versionsRoot)
$versionDir = Join-Path $versionsRoot $meta.version
$stage = Join-Path $versionsRoot ('.stage-' + [guid]::NewGuid().ToString('N'))
$oldDir = Join-Path $versionsRoot ('.old-' + [guid]::NewGuid().ToString('N'))
$movedOld = $false
$installed = $false
[void][IO.Directory]::CreateDirectory($stage)
try {
    foreach ($name in $expectedFiles) {
        Copy-Item -LiteralPath (Join-Path $package $name) -Destination (Join-Path $stage $name)
    }
    if ((Sha256 (Join-Path $stage 'studio-local.exe')) -cne $meta.build_sha256) {
        Fail 'installer_digest_mismatch' '暂存程序摘要不符。'
    }
    if (!$NoSelfCheck) {
        $probe = Join-Path ([IO.Path]::GetTempPath()) ('1214juben-selfcheck-' + [guid]::NewGuid().ToString('N'))
        [void][IO.Directory]::CreateDirectory($probe)
        try {
            $inputFile = Join-Path $probe 'selfcheck-input.json'
            $stdoutFile = Join-Path $probe 'selfcheck-stdout.json'
            $stderrFile = Join-Path $probe 'selfcheck-stderr.log'
            [IO.File]::WriteAllBytes($inputFile, [Text.UTF8Encoding]::new($false).GetBytes('{"action":"catalog"}'))
            $psi = New-Object System.Diagnostics.ProcessStartInfo
            $psi.FileName = 'cmd.exe'
            $psi.Arguments = '/d /s /c ""' + (Join-Path $stage 'studio-local.exe') + '" "' + $probe + '" < "' + $inputFile + '" > "' + $stdoutFile + '" 2> "' + $stderrFile + '""'
            $psi.UseShellExecute = $false
            $psi.CreateNoWindow = $true
            $psi.WorkingDirectory = $stage
            $process = [System.Diagnostics.Process]::Start($psi)
            $process.WaitForExit()
            $stdout = [IO.File]::ReadAllText($stdoutFile, [Text.Encoding]::UTF8).Trim()
            $stderr = [IO.File]::ReadAllText($stderrFile, [Text.Encoding]::UTF8).Trim()
            if ($process.ExitCode -ne 0) { Fail 'self_check_failed' ("studio-local 启动自检失败：" + $stderr + ' ' + $stdout) }
            $catalog = $stdout | ConvertFrom-Json
            if ($null -ne $catalog -and @($catalog).Count -ne 0) { Fail 'self_check_failed' '空作品库启动自检返回了非空目录。' }
        } finally {
            if (Test-Path -LiteralPath $probe) { Remove-Item -LiteralPath $probe -Recurse -Force -ErrorAction SilentlyContinue }
        }
    }
    if (Test-Path -LiteralPath $versionDir -PathType Container) {
        [IO.Directory]::Move($versionDir, $oldDir)
        $movedOld = $true
    }
    [IO.Directory]::Move($stage, $versionDir)
    $installed = $true
    if ($hadCurrent -and $oldVersion -cne $meta.version) {
        if (![string]::IsNullOrWhiteSpace($oldVersion)) {
            [IO.File]::WriteAllText($previousPath, $oldVersion, [Text.Encoding]::UTF8)
        } else {
            Remove-Item -LiteralPath $previousPath -Force -ErrorAction SilentlyContinue
        }
    }
    [IO.File]::WriteAllText($currentPath, $meta.version, [Text.Encoding]::UTF8)
    if ($movedOld -and (Test-Path -LiteralPath $oldDir)) { Remove-Item -LiteralPath $oldDir -Recurse -Force }
    $after = Snapshot @($DataRoot)
    $state = [ordered]@{
        version = $meta.version
        commit_sha = $meta.commit_sha
        artifact_sha256 = $meta.build_sha256
        install_root = $InstallRoot
        data_root = $DataRoot
        self_check = $(if ($NoSelfCheck) { 'skipped' } else { 'passed' })
        updated_at = [DateTime]::UtcNow.ToString('o')
        rollback_reason = $null
        rollback_result = $null
        data_preservation = [ordered]@{ checked = $before.Count; unchanged = (SameSnapshot $before $after) }
    }
    [IO.File]::WriteAllText($statePath, ($state | ConvertTo-Json -Depth 8), [Text.Encoding]::UTF8)
    Write-Output ("Installed " + $meta.version + " from commit " + $meta.commit_sha)
    Write-Output ("Install root: " + $InstallRoot)
    Write-Output ("Data root: " + $DataRoot)
} catch {
    if (!$installed) {
        if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }
        if ($movedOld -and !(Test-Path -LiteralPath $versionDir) -and (Test-Path -LiteralPath $oldDir)) {
            try { [IO.Directory]::Move($oldDir, $versionDir) } catch {}
        }
    }
    $message = if ($_.Exception) { $_.Exception.Message } else { [string]$_ }
    if (!$hadCurrent -and !(Test-Path -LiteralPath $statePath)) {
        $after = Snapshot @($DataRoot)
        $state = [ordered]@{
            version = $null
            rollback_reason = 'install_failed'
            rollback_result = 'no_current_version'
            failed_version = $meta.version
            updated_at = [DateTime]::UtcNow.ToString('o')
            data_preservation = [ordered]@{ checked = $before.Count; unchanged = (SameSnapshot $before $after) }
        }
        [IO.File]::WriteAllText($statePath, ($state | ConvertTo-Json -Depth 8), [Text.Encoding]::UTF8)
    }
    Write-Error ("Install failed: " + $message)
    exit 1
}
