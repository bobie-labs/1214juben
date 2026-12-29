import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createWindowsInstaller, requiredInstallerFiles, sha256Bytes } from '../../ops/release/installer.mjs'
import { extractZip } from '../../ops/release/zip.mjs'
import { createTempDirectory, removeTempDirectory, workspaceRoot } from '../../ops/verify/temp.mjs'

function writeInstallerPackage(built, directory) {
  for (const file of extractZip(built.bytes)) {
    const target = join(directory, file.path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, file.bytes)
  }
}

function runInstaller(packageDir, installRoot, dataRoot, shell = 'cmd') {
  const temp = process.env.TEMP
  const env = {
    SystemRoot: process.env.SystemRoot,
    TEMP: temp,
    TMP: temp,
    TMPDIR: temp,
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    USERPROFILE: process.env.USERPROFILE,
    APPDATA: process.env.APPDATA,
    PATHEXT: '.COM;.EXE;.BAT;.CMD',
    PATH: [process.env.SystemRoot + '\\system32', process.env.SystemRoot + '\\System32\\WindowsPowerShell\\v1.0', 'C:\\Program Files\\PowerShell\\7'].join(';'),
    PSModulePath: shell === 'pwsh.exe'
      ? ['C:\\Program Files\\PowerShell\\Modules', process.env.SystemRoot + '\\system32\\WindowsPowerShell\\v1.0\\Modules'].join(';')
      : [process.env.SystemRoot + '\\system32\\WindowsPowerShell\\v1.0\\Modules', 'C:\\Program Files\\WindowsPowerShell\\Modules'].join(';'),
  }
  if (shell === 'cmd') {
    const wrapper = join(packageDir, 'run-ps51-test.cmd')
    writeFileSync(wrapper, '@echo off\r\nchcp 65001>nul\r\ncall "%~dp0Install.cmd" %*\r\n', 'ascii')
    return spawnSync('cmd.exe', ['/d', '/c', wrapper, '-InstallRoot', installRoot, '-DataRoot', dataRoot], {
      cwd: packageDir, encoding: 'utf8', windowsHide: true, timeout: 60000, env,
    })
  }
  return spawnSync(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(packageDir, 'Install.ps1'), '-InstallRoot', installRoot, '-DataRoot', dataRoot], {
    cwd: packageDir, encoding: 'utf8', windowsHide: true, timeout: 60000, env,
  })
}

function readInstallState(installRoot) {
  return JSON.parse(readFileSync(join(installRoot, 'state.json'), 'utf8').replace(/^\uFEFF/, ''))
}

// 已安装版本目录必须与发布安装器 ZIP 同一份唯一文件清单，且逐文件摘要由 installer.json 约束。
// 清单只取 installer.mjs 的 requiredInstallerFiles，不在这里另写一套文件名，避免两边漂移。
function assertInstalledVersionFiles(installRoot, version, exeSha) {
  const versionDir = join(installRoot, 'versions', version)
  const landed = readdirSync(versionDir).sort()
  assert.deepEqual(landed, [...requiredInstallerFiles].sort(),
    `已安装版本目录必须落地同一份文件清单：${versionDir}`)
  const metadata = JSON.parse(readFileSync(join(versionDir, 'installer.json'), 'utf8').replace(/^\uFEFF/, ''))
  assert.equal(metadata.files['studio-local.exe'], exeSha)
  for (const name of requiredInstallerFiles) {
    if (name === 'installer.json') continue
    const digest = createHash('sha256').update(readFileSync(join(versionDir, name))).digest('hex')
    assert.equal(digest, metadata.files[name], `已安装版本内 ${name} 的摘要必须与 installer.json 一致`)
  }
}

export function verifyInstallerSelfCheck(binPath, { root = workspaceRoot } = {}) {
  const binary = resolve(binPath)
  if (!existsSync(binary) || !statSync(binary).isFile() || !binary.toLowerCase().endsWith('.exe')) {
    throw new Error(`安装自检契约测试需要真实的 Windows studio-local.exe：${binary}`)
  }
  const runDir = createTempDirectory(root, 'installer-check-')
  try {
    const commitSha = '1'.repeat(40)
    const version = 'v0.1.0-preview.401'
    const templateDir = join(root, 'ops', 'release', 'installer-template')
    const bundleDir = join(runDir, 'bundle')
    mkdirSync(bundleDir)
    const exeBytes = readFileSync(binary)
    const exeSha = sha256Bytes(exeBytes)
    writeFileSync(join(bundleDir, 'studio-local.exe'), exeBytes)
    writeFileSync(join(bundleDir, 'build.json'), JSON.stringify({ commit: commitSha, sha256: exeSha }) + '\n', 'utf8')

    const built = createWindowsInstaller({ runtimeBundleDir: bundleDir, version, commitSha, templateDir })
    const pkg51 = join(runDir, 'pkg-ps51')
    const pkg7 = join(runDir, 'pkg-ps7')
    writeInstallerPackage(built, pkg51)
    writeInstallerPackage(built, pkg7)

    const data51 = join(runDir, 'data-ps51')
    mkdirSync(data51)
    writeFileSync(join(data51, 'marker.txt'), '原有作品数据不动', 'utf8')
    const root51 = join(runDir, 'install-ps51')
    const ps51 = runInstaller(pkg51, root51, data51, 'cmd')
    assert.equal(ps51.status, 0, `Install.cmd（PowerShell 5.1）自检必须 exit 0：${ps51.stderr || ps51.stdout}`)
    const state51 = readInstallState(root51)
    assert.equal(state51.self_check, 'passed')
    assert.equal(state51.version, version)
    assert.equal(state51.artifact_sha256, exeSha)
    assert.equal(state51.data_preservation.unchanged, true)
    assert.equal(readFileSync(join(data51, 'marker.txt'), 'utf8'), '原有作品数据不动')
    assertInstalledVersionFiles(root51, version, exeSha)

    const root7 = join(runDir, 'install-ps7')
    const ps7 = runInstaller(pkg7, root7, join(runDir, 'data-ps7'), 'pwsh.exe')
    assert.equal(ps7.status, 0, `pwsh.exe（PowerShell 7）自检必须 exit 0：${ps7.stderr || ps7.stdout}`)
    assert.equal(readInstallState(root7).self_check, 'passed')
    assertInstalledVersionFiles(root7, version, exeSha)

    const corruptBundleDir = join(runDir, 'bundle-tampered')
    mkdirSync(corruptBundleDir)
    const corruptExe = Buffer.from(exeBytes)
    corruptExe[0] ^= 0xff
    writeFileSync(join(corruptBundleDir, 'studio-local.exe'), corruptExe)
    writeFileSync(join(corruptBundleDir, 'build.json'), JSON.stringify({ commit: commitSha, sha256: sha256Bytes(corruptExe) }) + '\n', 'utf8')
    const tamperedBuilt = createWindowsInstaller({ runtimeBundleDir: corruptBundleDir, version, commitSha, templateDir })
    const pkgTampered = join(runDir, 'pkg-tampered')
    writeInstallerPackage(tamperedBuilt, pkgTampered)
    const rootTampered = join(runDir, 'install-tampered')
    const tampered = runInstaller(pkgTampered, rootTampered, join(runDir, 'data-tampered'), 'cmd')
    assert.equal(tampered.status, 1, `篡改程序即使自洽更新 SHA256 也必须 exit 1：${tampered.stderr}`)
    assert.notEqual(readInstallState(rootTampered).self_check, 'passed', '自检失败不得写入 self_check=passed')
    assert.equal(existsSync(join(rootTampered, 'current.txt')), false, '自检失败不得留下 current.txt 指针')

    const hashMismatchPkg = join(runDir, 'pkg-hash-mismatch')
    writeInstallerPackage(built, hashMismatchPkg)
    writeFileSync(join(hashMismatchPkg, 'studio-local.exe'), corruptExe)
    const rootHashMismatch = join(runDir, 'install-hash-mismatch')
    const hashMismatch = runInstaller(hashMismatchPkg, rootHashMismatch, join(runDir, 'data-hash-mismatch'), 'cmd')
    assert.equal(hashMismatch.status, 1, '包内文件摘要不符必须 exit 1')
    assert.match(hashMismatch.stderr + hashMismatch.stdout, /installer_digest_mismatch/)
    assert.equal(existsSync(join(rootHashMismatch, 'current.txt')), false)

    const bomProbe = spawnSync(join(pkg51, 'studio-local.exe'), [join(runDir, 'bom-probe')], {
      input: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"action":"catalog"}', 'utf8')]),
      windowsHide: true, timeout: 10000,
    })
    assert.notEqual(bomProbe.status, 0, 'studio-local 自身仍须拒绝带 BOM 的 JSON，契约未放宽')

    console.log(`Installer self-check verified (Install.cmd PS5.1 + PS7, fail-closed tamper rejected, sha256=${exeSha})`)
  } finally {
    removeTempDirectory(root, runDir)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  verifyInstallerSelfCheck(process.argv[2])
}
