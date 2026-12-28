// Real Windows release chain: install -> upgrade -> bad package rejection -> rollback.
// Everything here runs the shipped installer scripts against two real studio-local.exe builds on this machine.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createWindowsInstaller, requiredInstallerFiles, sha256Bytes } from '../../ops/release/installer.mjs'
import { extractZip } from '../../ops/release/zip.mjs'
import { createTempDirectory, removeTempDirectory, workspaceRoot } from '../../ops/verify/temp.mjs'

const versionOne = 'v0.1.0-preview.401'
const versionTwo = 'v0.1.0-preview.402'
const commitSha = '2'.repeat(40)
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

function runScript(packageDir, scriptName, args) {
  const wrapper = join(packageDir, `run-${scriptName}.cmd`)
  writeFileSync(wrapper, `@echo off\r\nchcp 65001>nul\r\ncall "%~dp0${scriptName}" %*\r\n`, 'ascii')
  const result = spawnSync('cmd.exe', ['/d', '/c', wrapper, ...args], {
    cwd: packageDir, encoding: 'utf8', windowsHide: true, timeout: 120000, env: installerEnv(),
  })
  if (result.error) throw result.error
  return result
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
}

function readText(path) {
  return readFileSync(path, 'utf8').replace(/^\uFEFF/, '').trim()
}

// 已安装版本目录必须与发布安装器同一份唯一清单，且程序字节就是本版本发布的那一份。
function assertInstalledVersion(installRoot, version, exeSha) {
  const versionDir = join(installRoot, 'versions', version)
  assert.deepEqual(readdirSync(versionDir).sort(), [...requiredInstallerFiles].sort(),
    `已安装版本目录必须落地同一份文件清单：${versionDir}`)
  assert.equal(sha256Bytes(readFileSync(join(versionDir, 'studio-local.exe'))), exeSha,
    `已安装版本 ${version} 的程序必须是该版本发布的那份字节`)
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

export function verifyReleaseChain(binOne, binTwo, { root = workspaceRoot } = {}) {
  assert.ok(binOne && binTwo, '用法：node tests/journeys/release-chain.mjs <debug.exe> <release.exe>')
  const binaryOne = resolve(binOne)
  const binaryTwo = resolve(binTwo)
  for (const binary of [binaryOne, binaryTwo]) {
    if (!existsSync(binary) || !binary.toLowerCase().endsWith('.exe')) {
      throw new Error(`发布链验收需要真实的 Windows studio-local.exe：${binary}`)
    }
  }
  const exeBytesOne = readFileSync(binaryOne)
  const exeBytesTwo = readFileSync(binaryTwo)
  const exeShaOne = sha256Bytes(exeBytesOne)
  const exeShaTwo = sha256Bytes(exeBytesTwo)
  assert.notEqual(exeShaOne, exeShaTwo,
    '升级与回滚的两个版本必须是两份不同的真实构建产物，不能复制同一份字节只改版本号')

  const runDir = createTempDirectory(root, 'release-chain-')
  try {
    const templateDir = join(root, 'ops', 'release', 'installer-template')
    const bundleOne = join(runDir, 'bundle-v1')
    const bundleTwo = join(runDir, 'bundle-v2')
    for (const [bundle, bytes, sha] of [[bundleOne, exeBytesOne, exeShaOne], [bundleTwo, exeBytesTwo, exeShaTwo]]) {
      mkdirSync(bundle)
      writeFileSync(join(bundle, 'studio-local.exe'), bytes)
      writeFileSync(join(bundle, 'build.json'), JSON.stringify({ commit: commitSha, sha256: sha }) + '\n', 'utf8')
    }

    const packageOne = join(runDir, 'pkg-v1')
    const packageTwo = join(runDir, 'pkg-v2')
    const builtOne = createWindowsInstaller({
      runtimeBundleDir: bundleOne, version: versionOne, commitSha, templateDir,
    })
    const builtTwo = createWindowsInstaller({
      runtimeBundleDir: bundleTwo, version: versionTwo, commitSha, templateDir,
    })
    assert.notEqual(builtOne.sha256, builtTwo.sha256)
    writeInstallerPackage(builtOne, packageOne)
    writeInstallerPackage(builtTwo, packageTwo)

    const installRoot = join(runDir, 'install-root')
    const dataRoot = join(runDir, 'works')
    const installArgs = ['-InstallRoot', installRoot, '-DataRoot', dataRoot]
    mkdirSync(dataRoot)
    const authorMarker = join(dataRoot, 'author-draft.txt')
    writeFileSync(authorMarker, '作者原稿：升级与回滚都不许丢。', 'utf8')

    // 1) 首次安装：默认自检必须真跑通，落地文件与安装器清单一致，程序就是版本一的字节。
    const first = runScript(packageOne, 'Install.cmd', installArgs)
    assert.equal(first.status, 0, `首次安装必须 exit 0：${first.stderr || first.stdout}`)
    const firstState = readJson(join(installRoot, 'state.json'))
    assert.equal(firstState.version, versionOne)
    assert.equal(firstState.self_check, 'passed')
    assert.equal(firstState.artifact_sha256, exeShaOne)
    assert.equal(firstState.data_root, dataRoot)
    assert.equal(firstState.data_preservation.unchanged, true)
    assert.equal(readText(join(installRoot, 'current.txt')), versionOne)
    assertInstalledVersion(installRoot, versionOne, exeShaOne)

    // 2) 作者作品数据只由作品库保存，程序升级不得覆盖。
    const imported = callStudio(join(installRoot, 'versions', versionOne, 'studio-local.exe'), dataRoot, {
      action: 'import_drafts', title: '发布链验收剧', market: 'CN', episodes: [{ episode: 1, text: draftText }],
    })
    assert.equal(imported.status, 0, `导入作品必须成功：${imported.stderr}`)
    const project = imported.body.id

    // 3) 升级：装第二个真实产物，previous 指向真实上一版本，作者数据不动。
    const second = runScript(packageTwo, 'Install.cmd', installArgs)
    assert.equal(second.status, 0, `升级安装必须 exit 0：${second.stderr || second.stdout}`)
    const secondState = readJson(join(installRoot, 'state.json'))
    assert.equal(secondState.version, versionTwo)
    assert.equal(secondState.self_check, 'passed')
    assert.equal(secondState.artifact_sha256, exeShaTwo)
    assert.equal(secondState.data_root, dataRoot)
    assert.equal(secondState.data_preservation.unchanged, true)
    assert.equal(readText(join(installRoot, 'current.txt')), versionTwo)
    assert.equal(readText(join(installRoot, 'previous.txt')), versionOne)
    assert.equal(readFileSync(authorMarker, 'utf8'), '作者原稿：升级与回滚都不许丢。')
    assertInstalledVersion(installRoot, versionTwo, exeShaTwo)

    // 4) 跨版本作品读回：用升级后的另一份真实产物读回上一版本写入的正文。
    const afterUpgrade = callStudio(join(installRoot, 'versions', versionTwo, 'studio-local.exe'), secondState.data_root, {
      action: 'read', target: { project, season: 1, episode: 1 },
    })
    assert.equal(afterUpgrade.status, 0, `升级后读回作品必须成功：${afterUpgrade.stderr}`)
    assert.equal(afterUpgrade.body.text, draftText, '升级后必须读回升级前写入的正文')

    const statePath = join(installRoot, 'state.json')
    const stateBeforeRejections = readFileSync(statePath)
    function assertUpgradeIntact() {
      assert.equal(readText(join(installRoot, 'current.txt')), versionTwo)
      assert.equal(readText(join(installRoot, 'previous.txt')), versionOne)
      assert.equal(readJson(statePath).data_root, dataRoot, '坏包不得覆盖已记录的作品库目录')
      assert.deepEqual(readFileSync(statePath), stateBeforeRejections, '坏包不得覆盖当前安装状态')
      assert.equal(readFileSync(authorMarker, 'utf8'), '作者原稿：升级与回滚都不许丢。')
      assertInstalledVersion(installRoot, versionTwo, exeShaTwo)
    }

    // 5) 包内摘要自洽但不能启动：故意传入不同目录，防止把失败请求的目录误记为当前作品库。
    const tamperedBundle = join(runDir, 'bundle-tampered')
    mkdirSync(tamperedBundle)
    const tamperedExe = Buffer.from(exeBytesTwo)
    tamperedExe[0] ^= 0xff
    writeFileSync(join(tamperedBundle, 'studio-local.exe'), tamperedExe)
    writeFileSync(join(tamperedBundle, 'build.json'), JSON.stringify({
      commit: commitSha, sha256: sha256Bytes(tamperedExe),
    }) + '\n', 'utf8')
    const tamperedPackage = join(runDir, 'pkg-tampered')
    writeInstallerPackage(createWindowsInstaller({
      runtimeBundleDir: tamperedBundle, version: 'v0.1.0-preview.403', commitSha, templateDir,
    }), tamperedPackage)
    const tampered = runScript(tamperedPackage, 'Install.cmd', ['-InstallRoot', installRoot, '-DataRoot', join(runDir, 'rejected-data')])
    assert.equal(tampered.status, 1, '篡改包必须 exit 1')
    assert.match(tampered.stderr + tampered.stdout, /self_check_failed/)
    assertUpgradeIntact()

    // 6) 包内摘要不符：用同一套状态断言覆盖拒绝入口。
    const swappedPackage = join(runDir, 'pkg-swapped')
    writeInstallerPackage(builtTwo, swappedPackage)
    writeFileSync(join(swappedPackage, 'studio-local.exe'), exeBytesOne)
    const swapped = runScript(swappedPackage, 'Install.cmd', installArgs)
    assert.equal(swapped.status, 1, '包内程序被换掉必须 exit 1')
    assert.match(swapped.stderr + swapped.stdout, /installer_digest_mismatch/)
    assertUpgradeIntact()

    const dataRootBeforeRollback = readJson(statePath).data_root
    const beforeRollback = callStudio(join(installRoot, 'versions', versionTwo, 'studio-local.exe'), dataRootBeforeRollback, {
      action: 'read', target: { project, season: 1, episode: 1 },
    })
    assert.equal(beforeRollback.status, 0, `坏包拒绝后仍能读回作品：${beforeRollback.stderr}`)
    assert.equal(beforeRollback.body.text, draftText)

    const rolled = runScript(packageTwo, 'Rollback.cmd', ['-InstallRoot', installRoot])
    assert.equal(rolled.status, 0, `回滚必须 exit 0：${rolled.stderr || rolled.stdout}`)
    assert.equal(readText(join(installRoot, 'current.txt')), versionOne)
    assert.equal(readText(join(installRoot, 'previous.txt')), versionTwo)
    const rolledState = readJson(statePath)
    assert.equal(rolledState.version, versionOne)
    assert.equal(rolledState.artifact_sha256, exeShaOne)
    assert.equal(rolledState.rollback_result, `rolled_back_to_${versionOne}`)
    assert.equal(rolledState.data_root, dataRootBeforeRollback, '回滚后的 data_root 必须与回滚前完全一致')
    assertInstalledVersion(installRoot, versionOne, exeShaOne)
    const afterRollback = callStudio(join(installRoot, 'versions', versionOne, 'studio-local.exe'), rolledState.data_root, {
      action: 'read', target: { project, season: 1, episode: 1 },
    })
    assert.equal(afterRollback.status, 0, `回滚后读回作品必须成功：${afterRollback.stderr}`)
    assert.equal(afterRollback.body.text, beforeRollback.body.text, '回滚前后正文必须逐字一致')
    assert.equal(readFileSync(authorMarker, 'utf8'), '作者原稿：升级与回滚都不许丢。')

    const { data_root: _, ...incompleteState } = rolledState
    const incompleteBytes = JSON.stringify(incompleteState)
    writeFileSync(statePath, incompleteBytes)
    const refused = runScript(packageTwo, 'Rollback.cmd', ['-InstallRoot', installRoot])
    assert.equal(refused.status, 1, '缺少已记录的作品库目录时不得猜测默认目录')
    assert.match(refused.stderr + refused.stdout, /rollback_state_invalid/)
    assert.equal(readText(join(installRoot, 'current.txt')), versionOne)
    assert.equal(readText(join(installRoot, 'previous.txt')), versionTwo)
    assert.equal(readFileSync(statePath, 'utf8'), incompleteBytes)

    console.log(`Release chain verified (install -> upgrade -> bad package rejected -> rollback with unchanged work, exe sha256=${exeShaOne},${exeShaTwo}; ZIP sha256=${builtOne.sha256},${builtTwo.sha256})`)
  } finally {
    removeTempDirectory(root, runDir)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    verifyReleaseChain(process.argv[2], process.argv[3])
  } catch (error) {
    console.error(error instanceof Error ? error.stack : error)
    process.exitCode = 1
  }
}
