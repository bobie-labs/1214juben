function Assert-PlainDirectory([string]$path, [string]$label) {
    $full = [IO.Path]::GetFullPath($path)
    if (!(Test-Path -LiteralPath $full -PathType Container)) { throw "Missing $label" }
    $resolved = (Resolve-Path -LiteralPath $full).Path
    if ($resolved -ne $full -or ((Get-Item -LiteralPath $full).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Unexpected $label"
    }
    return $resolved
}

function New-IsolatedWork([string]$root, [string]$label) {
    $tmp = [IO.Path]::GetFullPath((Join-Path $root 'tmp'))
    if (!(Test-Path -LiteralPath $tmp -PathType Container)) {
        [void][IO.Directory]::CreateDirectory($tmp)
    }
    $tmp = Assert-PlainDirectory $tmp 'temp root'
    if ($tmp -ne [IO.Path]::GetFullPath((Join-Path $root 'tmp'))) { throw 'Unexpected temp root' }
    $workName = 'ci-' + [guid]::NewGuid().ToString('N').Substring(0,12)
    $work = Join-Path $tmp $workName
    if (Test-Path -LiteralPath $work) { throw "$label already exists" }
    [void][IO.Directory]::CreateDirectory($work)
    $work = Assert-PlainDirectory $work $label
    if ((Split-Path -Parent $work) -ne $tmp -or (Split-Path -Leaf $work) -cne $workName) { throw "Unexpected $label" }
    $workMarker = Join-Path $work '.ci-owner'
    $workOwner = [guid]::NewGuid().ToString('N')
    [IO.File]::WriteAllText($workMarker, $workOwner)
    return [pscustomobject]@{
        Path = $work
        Name = $workName
        Tmp = $tmp
        Marker = $workMarker
        Owner = $workOwner
    }
}

function Remove-IsolatedWork([string]$root, $workspace, [string]$label) {
    if ($null -ne $workspace -and $null -ne $workspace.Owner -and (Test-Path -LiteralPath $workspace.Path)) {
        $safeTmp = Assert-PlainDirectory $workspace.Tmp 'temp root'
        $safeWork = Assert-PlainDirectory $workspace.Path $label
        if ($safeTmp -ne [IO.Path]::GetFullPath((Join-Path $root 'tmp')) -or
            $safeWork -ne $workspace.Path -or
            (Split-Path -Parent $safeWork) -ne $safeTmp -or
            (Split-Path -Leaf $safeWork) -cne $workspace.Name -or
            !(Test-Path -LiteralPath $workspace.Marker -PathType Leaf)) {
            throw "Unexpected $label cleanup destination"
        }
        $markerInfo = Get-Item -LiteralPath $workspace.Marker
        if ($markerInfo.PSIsContainer -or ($markerInfo.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Unexpected $label ownership marker"
        }
        if (([IO.File]::ReadAllText($workspace.Marker)).Trim() -cne $workspace.Owner) {
            throw "Unexpected $label ownership"
        }
        Remove-Item -LiteralPath $safeWork -Recurse -Force
        Write-Output 'Removed isolated Rust workspace'
    } elseif ($null -ne $workspace -and $null -ne $workspace.Owner) {
        Write-Output 'Isolated Rust workspace already absent'
    } else {
        Write-Output 'No isolated Rust workspace owned by this run'
    }
}