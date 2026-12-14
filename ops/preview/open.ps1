#requires -Version 7.0
$ErrorActionPreference = 'Stop'
try {
    & (Get-Command node.exe -CommandType Application).Source (Join-Path $PSScriptRoot 'launch.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'studio exited' }
} catch {
    Add-Type -AssemblyName System.Windows.Forms
    [void][System.Windows.Forms.MessageBox]::Show(
        "本机工坊没有正常打开。请先确认 Node 24 和 Edge 或 Chrome 可用，再核对工坊版本和设备目录。不要删除工坊资料。",
        '漫剧工坊', 'OK', 'Error')
    exit 1
}
