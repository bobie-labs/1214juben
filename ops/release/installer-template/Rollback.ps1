# Restore the previous installed version; user data is never part of the install root.
param(
    [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA '1214juben'),
    [switch]$Help
)
$ErrorActionPreference = 'Stop'
if ($Help) {
    Write-Output 'Usage: Rollback.ps1 [-InstallRoot <dir>]'
    exit 0
}
$InstallRoot = [IO.Path]::GetFullPath($InstallRoot)
$currentPath = Join-Path $InstallRoot 'current.txt'
$previousPath = Join-Path $InstallRoot 'previous.txt'
$statePath = Join-Path $InstallRoot 'state.json'
$versionsRoot = Join-Path $InstallRoot 'versions'
function Fail([string]$Code, [string]$Message) { throw (New-Object System.Exception("[${Code}] ${Message}")) }
if (!(Test-Path -LiteralPath $previousPath -PathType Leaf)) { Fail 'no_previous_version' '没有可回滚的上一版本。' }
$previous = ([IO.File]::ReadAllText($previousPath, [Text.Encoding]::UTF8)).Trim()
$current = if (Test-Path -LiteralPath $currentPath) { ([IO.File]::ReadAllText($currentPath, [Text.Encoding]::UTF8)).Trim() } else { '' }
if ([string]::IsNullOrWhiteSpace($previous) -or $previous -ceq $current) { Fail 'no_previous_version' '上一版本无效或与当前相同。' }
$previousDir = Join-Path $versionsRoot $previous
if (!(Test-Path -LiteralPath (Join-Path $previousDir 'studio-local.exe') -PathType Leaf) -or
    !(Test-Path -LiteralPath (Join-Path $previousDir 'build.json') -PathType Leaf)) {
    Fail 'previous_payload_missing' "上一版本程序文件缺失：$previous"
}
$meta = [IO.File]::ReadAllText((Join-Path $previousDir 'installer.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json
$actual = (Get-FileHash -LiteralPath (Join-Path $previousDir 'studio-local.exe') -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actual -cne $meta.build_sha256) { Fail 'previous_digest_mismatch' '上一版本程序摘要与元数据不符。' }
if (!(Test-Path -LiteralPath $statePath -PathType Leaf)) {
    Fail 'rollback_state_invalid' '当前安装状态文件缺失，不能确认作品库目录。'
}
$oldState = [IO.File]::ReadAllText($statePath, [Text.Encoding]::UTF8) | ConvertFrom-Json
if ($oldState.version -cne $current -or $oldState.data_root -isnot [string] -or
    [string]::IsNullOrWhiteSpace($oldState.data_root)) {
    Fail 'rollback_state_invalid' '当前安装状态与版本指针不一致，或未记录作品库目录。'
}
$oldCurrent = $current
[IO.File]::WriteAllText($currentPath, $previous, [Text.Encoding]::UTF8)
if ([string]::IsNullOrWhiteSpace($oldCurrent)) { Remove-Item -LiteralPath $previousPath -Force -ErrorAction SilentlyContinue }
else { [IO.File]::WriteAllText($previousPath, $oldCurrent, [Text.Encoding]::UTF8) }
$newState = [ordered]@{
    version = $previous
    commit_sha = $meta.commit_sha
    artifact_sha256 = $meta.build_sha256
    install_root = $InstallRoot
    data_root = $oldState.data_root
    self_check = 'rollback'
    updated_at = [DateTime]::UtcNow.ToString('o')
    rollback_reason = 'manual_rollback'
    rollback_result = ('rolled_back_to_' + $previous)
    failed_version = $oldCurrent
}
[IO.File]::WriteAllText($statePath, ($newState | ConvertTo-Json -Depth 8), [Text.Encoding]::UTF8)
Write-Output ("Rolled back to " + $previous)
