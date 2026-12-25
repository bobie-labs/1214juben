import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

export class CredentialError extends Error {}

export const DEFAULT_CREDENTIAL_TARGET = 'Bobie.1214juben.Sub2API.v1'

export async function windowsCredential(target = DEFAULT_CREDENTIAL_TARGET) {
  if (process.platform !== 'win32') {
    throw new CredentialError(`无法读取本机凭据（${target}）：仅支持 Windows`)
  }
  const script = `$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$target=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()))
$code=@"
using System;
using System.Runtime.InteropServices;
public static class CredReadNative {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct CREDENTIAL {
    public uint Flags;
    public uint Type;
    public string TargetName;
    public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize;
    public IntPtr CredentialBlob;
    public uint Persist;
    public uint AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
  }
  [DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
  public static extern bool CredReadW(string target, uint type, int flags, out IntPtr credential);
  [DllImport("advapi32.dll")]
  public static extern void CredFree(IntPtr credential);
}
"@
Add-Type -TypeDefinition $code -Language CSharp
$pointer=[IntPtr]::Zero
try {
  if (-not [CredReadNative]::CredReadW($target,1,0,[ref]$pointer)) {
    $codeNumber=[Runtime.InteropServices.Marshal]::GetLastWin32Error()
    if ($codeNumber -eq 1168) { [Console]::Error.Write('目标不存在') }
    else { [Console]::Error.Write('读取失败') }
    exit 1
  }
  $credential=[Runtime.InteropServices.Marshal]::PtrToStructure($pointer,[type][CredReadNative+CREDENTIAL])
  if ($credential.CredentialBlobSize -eq 0 -or $credential.CredentialBlob -eq [IntPtr]::Zero) {
    [Console]::Error.Write('输出为空')
    exit 2
  }
  $bytes=New-Object byte[] $credential.CredentialBlobSize
  [Runtime.InteropServices.Marshal]::Copy($credential.CredentialBlob,$bytes,0,$credential.CredentialBlobSize)
  $text=[Text.Encoding]::Unicode.GetString($bytes).TrimEnd([char]0)
  if ([string]::IsNullOrEmpty($text)) {
    [Console]::Error.Write('输出为空')
    exit 2
  }
  [Console]::Out.Write($text)
} finally {
  if ($pointer -ne [IntPtr]::Zero) { [CredReadNative]::CredFree($pointer) }
}`
  let output
  try {
    const shell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    output = execFileSync(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      input: Buffer.from(target, 'utf8').toString('base64'),
      windowsHide: true, timeout: 15000, stdio: ['pipe', 'pipe', 'pipe'],
    })
  } catch (error) {
    const stderr = String(error?.stderr ?? '')
    const category = stderr.includes('目标不存在') ? '目标不存在'
      : stderr.includes('输出为空') ? '输出为空' : '读取失败'
    throw new CredentialError(`无法读取本机凭据（${target}）：${category}`, { cause: error })
  }
  const key = output.toString('utf8').replace(/\r?\n$/, '')
  if (!key) {
    throw new CredentialError(`无法读取本机凭据（${target}）：输出为空`)
  }
  return key
}
