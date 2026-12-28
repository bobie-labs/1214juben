// Real Windows release chain: install -> upgrade -> rollback -> cross-version work readback -> bad package rejection.
// Everything here runs the shipped installer scripts against a real studio-local.exe on this machine.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createWindowsInstaller, sha256Bytes } from '../../ops/release/installer.mjs'
import { extractZip } from '../../ops/release/zip.mjs'
import { createTempDirectory, removeTempDirectory, workspaceRoot } from '../../ops/verify/temp.mjs'

const versionOne = 'v0.1.0-preview.401'
const versionTwo = 'v0.1.0-preview.402'
const draftText = '第 1 集正文：安装链真实保留作者原稿。'

function writeInstallerPackage(built, directory) {
  for (const file of extractZip(built.bytes)) {
    const target = join(directory, file.path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, file.bytes)
  }
}

function installerEnv() {
  const temp = process.env.TEMP
  return {
    SystemRoot: process.env.SystemRoot,
    TEMP: temp,
    TMP: temp,
    TMPDIR: temp,
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    USERPROFILE: process.env.USERPROFILE,
    APPDATA: process.env.APPDATA,
    PATHEXT: '.COM;.EXE;.BAT;.CMD',
    PATH: [process.env.SystemRoot + '\\system32', process.env.SystemRoot + '\\System32\\WindowsPowerShell\\v1.0'].join(';'),
    PSModulePath: [process.env.SystemRoot + '\\system32\\WindowsPowerShell\\v1.0\\Modules',
      process.env.SystemRoot + '\\System32\\WindowsPowerShell\\v1.0\\Modules'].join(';'),
  }
}

function runCmd(packageDir, script, installRoot, dataRoot, extraArgs = []) {
  const wrapper = join(packageDir, `run-${script}.cmd`)
  writeFileSync(wrapper, `@echo off\r\nchcp 65001>nul\r\ncall "%~dp0${script}" %*\r\n`, 'ascii')
  return spawnSync('cmd.exe', ['/d', '/c', wrapper, '-InstallRoot', installRoot, '-DataRoot', dataRoot, ...extraArgs], {
    cwd: packageDir, encoding: 'utf8', windowsHide: true, timeout: 120000, env: installerEnv(),
  })
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
}

function readText(path) {
  return readFileSync(path, 'utf8').replace(/^\uFEFF/, '').trim()
}

// The installed program is the real delivery artifact: talk to it with its own stdin protocol.
function callStudio(exePath, dataRoot, request) {
  const result = spawnSync(exePath, [dataRoot], {
    input: JSON.stringify(request), encoding: 'utf8', windowsHide: true, timeout: 30000,
    cwd: dirname(exePath),
    env: { SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TEMP },
  })
  if (result.error) throw result.error
  return { status: result.status, body: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr }
}

export function verifyReleaseChain(binPath, { root = workspaceRoot } = {}) {
  const binary = resolve(binPath)
  if (!existsSync(binary) || !binary.toLowerCase().endsWith('.exe')) {
    throw new Error(`发布链验收需要真实的 Windows studio-local.exe：${binary}`)
  }
  const runDir = createTempDirectory(root, 'release-chain-')
  try {
    const commitSha = '2'.repeat(40)
    const templateDir = join(root, 'ops', 'release', 'installer-template')
    const bundleDir = join(runDir, 'bundle')
    mkdirSync(bundleDir)
    const exeBytes = readFileSync(binary)
    const exeSha = sha256Bytes(exeBytes)
    writeFileSync(join(bundleDir, 'studio-local.exe'), exeBytes)
    writeFileSync(join(bundleDir, 'build.json'), JSON.stringify({ commit: commitSha, sha256: exeSha }) + '\n', 'utf8')

    const packageOne = join(runDir, 'pkg-v1')
    const packageTwo = join(runDir, 'pkg-v2')
    writeInstallerPackage(createWindowsInstaller({
      runtimeBundleDir: bundleDir, version: versionOne, commitSha, templateDir,
    }), packageOne)
    writeInstallerPackage(createWindowsInstaller({
      runtimeBundleDir: bundleDir, version: versionTwo, commitSha, templateDir,
    }), packageTwo)

    const installRoot = join(runDir, 'install-root')
    const dataRoot = join(runDir, 'works')
    mkdirSync(dataRoot)
    const authorMarker = join(dataRoot, 'author-draft.txt')
    writeFileSync(authorMarker, '作者原稿：升级与回滚都不许丢。', 'utf8')

    // 1) 首次安装：默认自检必须真跑通，落地文件与安装器清单一致。
    const first = runCmd(packageOne, 'Install.cmd', installRoot, dataRoot)
    assert.equal(first.status, 0, `首次安装必须 exit 0：${first.stderr || first.stdout}`)
    const firstState = readJson(join(installRoot, 'state.json'))
    assert.equal(firstState.version, versionOne)
    assert.equal(firstState.self_check, 'passed')
    assert.equal(firstState.data_preservation.unchanged, true)
    assert.equal(readText(join(installRoot, 'current.txt')), versionOne)

    const installedExe = join(installRoot, 'versions', versionOne, 'studio-local.exe')
    assert.equal(sha256Bytes(readFileSync(installedExe)), exeSha, '安装落地的程序必须是发布包里的同一份字节')

    // 2) 作者作品数据只由作品库保存，程序升级不得覆盖。
    const imported = callStudio(installedExe, dataRoot, {
      action: 'import_drafts', title: '发布链验收剧', market: 'CN', episodes: [{ episode: 1, text: draftText }],
    })
    assert.equal(imported.status, 0, `导入作品必须成功：${imported.stderr}`)
    const project = imported.body.id

    // 3) 升级：装第二个版本，previous 指向真实上一版本，作者数据不动。
    const second = runCmd(packageTwo, 'Install.cmd', installRoot, dataRoot)
    assert.equal(second.status, 0, `升级安装必须 exit 0：${second.stderr || second.stdout}`)
    const secondState = readJson(join(installRoot, 'state.json'))
    assert.equal(secondState.version, versionTwo)
    assert.equal(secondState.self_check, 'passed')
    assert.equal(secondState.data_preservation.unchanged, true)
    assert.equal(readText(join(installRoot, 'current.txt')), versionTwo)
    assert.equal(readText(join(installRoot, 'previous.txt')), versionOne)
    assert.equal(readFileSync(authorMarker, 'utf8'), '作者原稿：升级与回滚都不许丢。')

    // 4) 跨版本作品读回：用升级后的真实程序读回上一版本写入的正文。
    const upgradedExe = join(installRoot, 'versions', versionTwo, 'studio-local.exe')
    const afterUpgrade = callStudio(upgradedExe, dataRoot, {
      action: 'read', target: { project, season: 1, episode: 1 },
    })
    assert.equal(afterUpgrade.status, 0, `升级后读回作品必须成功：${afterUpgrade.stderr}`)
    assert.equal(afterUpgrade.body.text, draftText, '升级后必须读回升级前写入的正文')

    // 5) 回滚：回到真正的上一版本，作品与设备数据都不动。
    const rolled = runCmd(packageTwo, 'Rollback.cmd', installRoot, dataRoot)
    assert.equal(rolled.status, 0, `回滚必须 exit 0：${rolled.stderr || rolled.stdout}`)
    assert.equal(readText(join(installRoot, 'current.txt')), versionOne, '回滚后当前版本必须回到上一版本')
    const rolledState = readJson(join(installRoot, 'state.json'))
    assert.equal(rolledState.version, versionOne)
    assert.equal(rolledState.rollback_result, `rolled_back_to_${versionOne}`)
    assert.equal(readFileSync(authorMarker, 'utf8'), '作者原稿：升级与回滚都不许丢。')
    const afterRollback = callStudio(join(installRoot, 'versions', versionOne, 'studio-local.exe'), dataRoot, {
      action: 'read', target: { project, season: 1, episode: 1 },
    })
    assert.equal(afterRollback.status, 0, `回滚后读回作品必须成功：${afterRollback.stderr}`)
    assert.equal(afterRollback.body.text, draftText, '回滚后必须读回同一份正文')

    // 6) 坏包拒绝：篡改程序即使包内自洽更新 SHA256 也必须 exit 1，且不改变当前版本。
    const tamperedBundle = join(runDir, 'bundle-tampered')
    mkdirSync(tamperedBundle)
    const tamperedExe = Buffer.from(exeBytes)
    tamperedExe[0] ^= 0xff
    writeFileSync(join(tamperedBundle, 'studio-local.exe'), tamperedExe)
    writeFileSync(join(tamperedBundle, 'build.json'), JSON.stringify({
      commit: commitSha, sha256: sha256Bytes(tamperedExe),
    }) + '\n', 'utf8')
    const tamperedPackage = join(runDir, 'pkg-tampered')
    writeInstallerPackage(createWindowsInstaller({
      runtimeBundleDir: tamperedBundle, version: 'v0.1.0-preview.403', commitSha, templateDir,
    }), tamperedPackage)
    const tampered = runCmd(tamperedPackage, 'Install.cmd', installRoot, dataRoot)
    assert.equal(tampered.status, 1, '篡改包必须 exit 1')
    assert.match(tampered.stderr + tampered.stdout, /self_check_failed|installer_digest_mismatch/)
    assert.equal(readText(join(installRoot, 'current.txt')), versionOne, '坏包不得改变当前可用版本')
    assert.equal(readFileSync(authorMarker, 'utf8'), '作者原稿：升级与回滚都不许丢。')

    // 7) 坏包拒绝的另一半：包内文件被换掉但安装器清单没变，摘要校验必须先挡住。
    const swappedPackage = join(runDir, 'pkg-swapped')
    writeInstallerPackage(createWindowsInstaller({
      runtimeBundleDir: bundleDir, version: versionOne, commitSha, templateDir,
    }), swappedPackage)
    writeFileSync(join(swappedPackage, 'studio-local.exe'), tamperedExe)
    const swapped = runCmd(swappedPackage, 'Install.cmd', installRoot, dataRoot)
    assert.equal(swapped.status, 1, '包内程序被换掉必须 exit 1')
    assert.match(swapped.stderr + swapped.stdout, /installer_digest_mismatch/)
    assert.equal(readText(join(installRoot, 'current.txt')), versionOne)

    console.log(`Release chain verified (install -> upgrade -> rollback -> cross-version readback -> bad package rejected, sha256=${exeSha})`)
    return { exeSha, versions: [versionOne, versionTwo], installRoot, dataRoot }
  } finally {
    removeTempDirectory(root, runDir)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    verifyReleaseChain(process.argv[2])
  } catch (error) {
    console.error(error instanceof Error ? error.stack : error)
    process.exitCode = 1
  }
}
