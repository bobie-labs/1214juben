import { randomBytes, createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { linkSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'

const unlocked = new Map()

function protect(input, decrypt) {
  if (process.platform !== 'win32') throw new Error('本机尚未接入系统凭据保护。')
  const shell = join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
  const script = `$ErrorActionPreference='Stop'
    Add-Type -AssemblyName System.Security
    $inputBytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())
    $salt = [Text.Encoding]::UTF8.GetBytes('studio-device-v1')
    $bytes = [Security.Cryptography.ProtectedData]::${decrypt?'Unprotect':'Protect'}($inputBytes,$salt,'CurrentUser')
    [Console]::Write([Convert]::ToBase64String($bytes))`
  const output = execFileSync(shell,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{
    input:input.toString('base64'), windowsHide:true, timeout:10000, stdio:['pipe','pipe','pipe'],
  })
  return Buffer.from(output.toString(),'base64')
}

function deviceKey(directory) {
  const file = join(directory,'device-v1.bin')
  let encrypted
  try { encrypted = readFileSync(file) }
  catch (e) {
    if (e.code !== 'ENOENT') throw e
    const temp = join(directory,randomBytes(16).toString('hex')+'.tmp')
    writeFileSync(temp,protect(randomBytes(32),false),{ flag:'wx',mode:0o600 })
    try { linkSync(temp,file) }
    catch (error) { if (error.code !== 'EEXIST') throw error }
    finally { unlinkSync(temp) }
    encrypted = readFileSync(file)
  }
  const cached = unlocked.get(file)
  if (cached && cached.encrypted.equals(encrypted)) return cached.key
  const key = protect(encrypted,true)
  if (key.length !== 32) throw new Error('设备凭据损坏，不能自动更换。')
  unlocked.set(file, { encrypted, key })
  return key
}

// The raw 32 bytes stay on this machine and are only handed to the loopback gateway client.
export function deviceCredential(directory) {
  return deviceKey(directory).toString('hex')
}

// The browser and manuscript folder never supply the account identifier.
export function deviceIdentity(directory) {
  return createHash('sha256').update(deviceKey(directory)).digest('hex')
}
