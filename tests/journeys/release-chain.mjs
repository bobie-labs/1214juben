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
const versionThree = 'v0.1.0-preview.403'
const versionFour = 'v0.1.0-preview.404'
const versionFive = 'v0.1.0-preview.405'
const commitSha = '2'.repeat(40)
const draftText = '第 1 集正文：安装链真实保留作者原稿。'
// 安装器声明支持 Windows PowerShell 5.1 与 PowerShell 7+，整链两条路径都必须真跑。
const shells = [
  { id: 'ps51', label: 'Windows PowerShell 5.1', command: 'cmd.exe' },
  { id: 'ps7', label: 'PowerShell 7', command: 'pwsh.exe' },
]

function writeInstallerPackage(built, directory) {
  for (const file of extractZip(built.bytes)) {
    const target = join(directory, file.path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, file.bytes)
  }
}

function installerEnv(shell) {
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
    PATH: [process.env.SystemRoot + '\\system32', process.env.SystemRoot + '\\System32\\WindowsPowerShell\\v1.0',
      'C:\\Program Files\\PowerShell\\7'].join(';'),
    PSModulePath: shell.id === 'ps7'
      ? ['C:\\Program Files\\PowerShell\\Modules', process.env.SystemRoot + '\\system32\\WindowsPowerShell\\v1.0\\Modules'].join(';')
      : [process.env.SystemRoot + '\\system32\\WindowsPowerShell\\v1.0\\Modules',
        'C:\\Program Files\\WindowsPowerShell\\Modules'].join(';'),
  }
}

// 走真实入口：Windows 走 .cmd（PowerShell 5.1），PowerShell 7 直接跑 .ps1。
function runScript(packageDir, script, args, shell) {
  let command = shell.command
  let commandArgs
  if (shell.id === 'ps51') {
    const wrapper = join(packageDir, `run-${script}.cmd`)
    writeFileSync(wrapper, `@echo off\r\nchcp 65001>nul\r\ncall "%~dp0${script}.cmd" %*\r\n`, 'ascii')
    commandArgs = ['/d', '/c', wrapper, ...args]
  } else {
    commandArgs = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(packageDir, `${script}.ps1`), ...args]
  }
  const result = spawnSync(command, commandArgs, {
    cwd: packageDir, encoding: 'utf8', windowsHide: true, timeout: 120000, env: installerEnv(shell),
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

function readDraft(exePath, dataRoot, project) {
  const read = callStudio(exePath, dataRoot, { action: 'read', target: { project, season: 1, episode: 1 } })
  assert.equal(read.status, 0, `读回作品必须成功：${read.stderr}`)
  assert.equal(read.body.text, draftText, '作品正文必须逐字一致')
  return read.body.text
}

function runChain(shell, runDir, packages, built, exeShas) {
  const [exeShaOne, exeShaTwo] = exeShas
  const installRoot = join(runDir, `install-${shell.id}`)
  const dataRoot = join(runDir, `works-${shell.id}`)
  const otherDataRoot = join(runDir, `other-works-${shell.id}`)
  mkdirSync(dataRoot)
  const authorMarker = join(dataRoot, 'author-draft.txt')
  writeFileSync(authorMarker, '作者原稿：升级与回滚都不许丢。', 'utf8')
  const statePath = join(installRoot, 'state.json')
  const installArgs = ['-InstallRoot', installRoot, '-DataRoot', dataRoot]

  // 1) 首次安装：默认自检必须真跑通，落地文件与安装器清单一致，程序就是版本一的字节。
  const first = runScript(packages.one, 'Install', installArgs, shell)
  assert.equal(first.status, 0, `首次安装必须 exit 0：${first.stderr || first.stdout}`)
  const firstState = readJson(statePath)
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

  // 3) 升级不传 -DataRoot：安装器必须沿用既有 state 记录的作品库目录，不得落到默认目录。
  const second = runScript(packages.two, 'Install', ['-InstallRoot', installRoot], shell)
  assert.equal(second.status, 0, `升级安装必须 exit 0：${second.stderr || second.stdout}`)
  const secondState = readJson(statePath)
  assert.equal(secondState.version, versionTwo)
  assert.equal(secondState.self_check, 'passed')
  assert.equal(secondState.artifact_sha256, exeShaTwo)
  assert.equal(secondState.data_root, dataRoot, '升级必须沿用既有安装记录的作品库目录')
  assert.equal(secondState.data_preservation.unchanged, true)
  assert.equal(readText(join(installRoot, 'current.txt')), versionTwo)
  assert.equal(readText(join(installRoot, 'previous.txt')), versionOne)
  assert.equal(existsSync(join(installRoot, 'data')), false, '升级不得把作品库目录漂到默认目录')
  assert.equal(readFileSync(authorMarker, 'utf8'), '作者原稿：升级与回滚都不许丢。')
  assertInstalledVersion(installRoot, versionTwo, exeShaTwo)
  readDraft(join(installRoot, 'versions', versionTwo, 'studio-local.exe'), secondState.data_root, project)

  // 3b) 等价路径写法反例：同一作品库目录换成大写并带尾分隔符传入，升级必须成功且目录不漂移。
  const equivalentDataRoot = `${dataRoot.toUpperCase()}\\`
  const third = runScript(packages.three, 'Install', ['-InstallRoot', installRoot, '-DataRoot', equivalentDataRoot], shell)
  assert.equal(third.status, 0, `等价路径写法的升级必须 exit 0：${third.stderr || third.stdout}`)
  const thirdState = readJson(statePath)
  assert.equal(thirdState.version, versionThree)
  assert.equal(thirdState.artifact_sha256, exeShaTwo)
  assert.equal(thirdState.data_root, dataRoot, '等价路径写法不得改写已记录的作品库目录')
  assert.equal(thirdState.data_preservation.unchanged, true)
  assert.equal(readText(join(installRoot, 'current.txt')), versionThree)
  assert.equal(readText(join(installRoot, 'previous.txt')), versionTwo)
  assert.equal(existsSync(join(installRoot, 'data')), false, '等价路径写法不得把作品库目录漂到默认目录')
  assert.equal(readFileSync(authorMarker, 'utf8'), '作者原稿：升级与回滚都不许丢。')
  assertInstalledVersion(installRoot, versionThree, exeShaTwo)
  readDraft(join(installRoot, 'versions', versionThree, 'studio-local.exe'), thirdState.data_root, project)

  const stateAfterUpgrade = readFileSync(statePath)
  function assertUpgradeIntact() {
    assert.equal(readText(join(installRoot, 'current.txt')), versionThree)
    assert.equal(readText(join(installRoot, 'previous.txt')), versionTwo)
    assert.equal(readJson(statePath).data_root, dataRoot, '被拒绝的安装不得改写已记录的作品库目录')
    assert.deepEqual(readFileSync(statePath), stateAfterUpgrade, '被拒绝的安装不得覆盖当前安装状态')
    assert.equal(readFileSync(authorMarker, 'utf8'), '作者原稿：升级与回滚都不许丢。')
    assertInstalledVersion(installRoot, versionThree, exeShaTwo)
    readDraft(join(installRoot, 'versions', versionThree, 'studio-local.exe'), dataRoot, project)
  }

  // 4) 目录漂移反例：显式指定另一个作品库目录的升级必须被拒绝，既有安装不动。
  const drift = runScript(packages.four, 'Install', ['-InstallRoot', installRoot, '-DataRoot', otherDataRoot], shell)
  assert.equal(drift.status, 1, '更换作品库目录的升级必须被拒绝')
  assert.match(drift.stderr + drift.stdout, /data_root_change_unsupported/)
  assert.equal(existsSync(otherDataRoot), false, '被拒绝的升级不得创建新的作品库目录')
  assertUpgradeIntact()

  // 5) 坏包拒绝：包内摘要自洽但程序起不来，必须 exit 1 且当前安装不动。
  const tampered = runScript(packages.tampered, 'Install', installArgs, shell)
  assert.equal(tampered.status, 1, '篡改包必须 exit 1')
  assert.match(tampered.stderr + tampered.stdout, /self_check_failed/)
  assertUpgradeIntact()

  // 6) 坏包拒绝的另一半：包内程序被换掉，摘要校验必须先挡住。
  const swapped = runScript(packages.swapped, 'Install', installArgs, shell)
  assert.equal(swapped.status, 1, '包内程序被换掉必须 exit 1')
  assert.match(swapped.stderr + swapped.stdout, /installer_digest_mismatch/)
  assertUpgradeIntact()

  // 7) 回滚：只传 -InstallRoot，沿用 state 记录的真实作品库目录，正文逐字不变。
  const dataRootBeforeRollback = readJson(statePath).data_root
  const beforeRollback = readDraft(join(installRoot, 'versions', versionThree, 'studio-local.exe'), dataRootBeforeRollback, project)
  const rolled = runScript(packages.two, 'Rollback', ['-InstallRoot', installRoot], shell)
  assert.equal(rolled.status, 0, `回滚必须 exit 0：${rolled.stderr || rolled.stdout}`)
  assert.equal(readText(join(installRoot, 'current.txt')), versionTwo)
  assert.equal(readText(join(installRoot, 'previous.txt')), versionThree)
  const rolledState = readJson(statePath)
  assert.equal(rolledState.version, versionTwo)
  assert.equal(rolledState.artifact_sha256, exeShaTwo)
  assert.equal(rolledState.self_check, 'rollback', '回滚后的状态必须如实记为 rollback，不得记成自检通过')
  assert.equal(rolledState.rollback_result, `rolled_back_to_${versionTwo}`)
  assert.equal(rolledState.data_root, dataRootBeforeRollback, '回滚后的 data_root 必须与回滚前完全一致')
  assertInstalledVersion(installRoot, versionTwo, exeShaTwo)
  const afterRollback = readDraft(join(installRoot, 'versions', versionTwo, 'studio-local.exe'), rolledState.data_root, project)
  assert.equal(afterRollback, beforeRollback, '回滚前后正文必须逐字一致')
  assert.equal(readFileSync(authorMarker, 'utf8'), '作者原稿：升级与回滚都不许丢。')

  // 8) 回滚 fail-closed：状态缺少已记录的作品库目录时不得猜测默认目录。
  const { data_root: _, ...incompleteState } = rolledState
  const incompleteBytes = JSON.stringify(incompleteState)
  writeFileSync(statePath, incompleteBytes)
  const refused = runScript(packages.two, 'Rollback', ['-InstallRoot', installRoot], shell)
  assert.equal(refused.status, 1, '缺少已记录的作品库目录时不得猜测默认目录')
  assert.match(refused.stderr + refused.stdout, /rollback_state_invalid/)
  assert.equal(readText(join(installRoot, 'current.txt')), versionTwo)
  assert.equal(readText(join(installRoot, 'previous.txt')), versionThree)
  assert.equal(readFileSync(statePath, 'utf8'), incompleteBytes)

  // 9) 升级在状态缺少作品库目录时同样 fail-closed，不猜默认目录。
  writeFileSync(statePath, incompleteBytes)
  const refusedInstall = runScript(packages.two, 'Install', ['-InstallRoot', installRoot], shell)
  assert.equal(refusedInstall.status, 1, '既有安装缺少作品库目录记录时升级必须被拒绝')
  assert.match(refusedInstall.stderr + refusedInstall.stdout, /install_state_incomplete/)
  assert.equal(readText(join(installRoot, 'current.txt')), versionTwo)
  assert.equal(readText(join(installRoot, 'previous.txt')), versionThree)
  assert.equal(readFileSync(statePath, 'utf8'), incompleteBytes)
  return { installRoot, dataRoot, project }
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

    const builtOne = createWindowsInstaller({ runtimeBundleDir: bundleOne, version: versionOne, commitSha, templateDir })
    const builtTwo = createWindowsInstaller({ runtimeBundleDir: bundleTwo, version: versionTwo, commitSha, templateDir })
    assert.notEqual(builtOne.sha256, builtTwo.sha256)
    const builtThree = createWindowsInstaller({ runtimeBundleDir: bundleTwo, version: versionThree, commitSha, templateDir })
    const builtFour = createWindowsInstaller({ runtimeBundleDir: bundleTwo, version: versionFour, commitSha, templateDir })

    const tamperedBundle = join(runDir, 'bundle-tampered')
    mkdirSync(tamperedBundle)
    const tamperedExe = Buffer.from(exeBytesTwo)
    tamperedExe[0] ^= 0xff
    writeFileSync(join(tamperedBundle, 'studio-local.exe'), tamperedExe)
    writeFileSync(join(tamperedBundle, 'build.json'), JSON.stringify({
      commit: commitSha, sha256: sha256Bytes(tamperedExe),
    }) + '\n', 'utf8')
    const builtTampered = createWindowsInstaller({
      runtimeBundleDir: tamperedBundle, version: versionFive, commitSha, templateDir,
    })

    const packages = {
      one: join(runDir, 'pkg-v1'),
      two: join(runDir, 'pkg-v2'),
      three: join(runDir, 'pkg-v3'),
      four: join(runDir, 'pkg-v4'),
      tampered: join(runDir, 'pkg-tampered'),
      swapped: join(runDir, 'pkg-swapped'),
    }
    writeInstallerPackage(builtOne, packages.one)
    writeInstallerPackage(builtTwo, packages.two)
    writeInstallerPackage(builtThree, packages.three)
    writeInstallerPackage(builtFour, packages.four)
    writeInstallerPackage(builtTampered, packages.tampered)
    writeInstallerPackage(builtThree, packages.swapped)
    writeFileSync(join(packages.swapped, 'studio-local.exe'), exeBytesOne)

    for (const shell of shells) {
      runChain(shell, runDir, packages, { one: builtOne, two: builtTwo }, [exeShaOne, exeShaTwo])
      console.log(`Release chain verified on ${shell.label} (install -> upgrade -> bad package rejected -> rollback with unchanged work)`)
    }
    console.log(`Release chain verified (exe sha256=${exeShaOne},${exeShaTwo}; ZIP sha256=${builtOne.sha256},${builtTwo.sha256})`)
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
