import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { cargoEnvironment, fetchCargo, manifest, root, run, runSynthetic, testCargo } from './check.mjs'
import { createTempDirectory, deliverTempDirectory, removeTempDirectory, tempEnvironment } from './temp.mjs'

const lock = 'apps/desktop/src-tauri/Cargo.lock'
const portable = 'ops/verify/portable.mjs'
const handoffShelf = 'tests/journeys/handoff-shelf.mjs'
const installerSelfCheck = 'tests/journeys/installer-selfcheck.mjs'
const releaseChain = 'tests/journeys/release-chain.mjs'
const preview = 'ops/verify/preview.mjs'
const studio = 'ops/preview/studio.mjs'
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const display = (cwd, path) => relative(cwd, path).split(sep).join('/')

export function builtBinary(target, platform = process.platform, profile = 'debug') {
  return join(target, profile, platform === 'win32' ? 'studio-local.exe' : 'studio-local')
}

function buildStudio({ cwd, target, platform, cargoEnv, runCommand, profile = 'debug' }) {
  const args = ['build', '--offline', '--locked', '--jobs', '1', '--manifest-path', manifest, '--bin', 'studio-local']
  if (profile === 'release') args.push('--release')
  try {
    runCommand('cargo', args, { cwd, env: cargoEnv })
  } catch (error) {
    throw new Error(`编译 studio-local（${profile}）失败。请核对上方 Cargo 输出；本机需要平台链接器（Windows 的 MSVC Build Tools 或 MinGW，macOS/Linux 的 cc/clang）。`, { cause: error })
  }
  const built = builtBinary(target, platform, profile)
  if (!existsSync(built) || !statSync(built).isFile()) {
    throw new Error(`编译后未找到本平台程序 ${display(cwd, built)}。请确认使用的是本机 Rust 工具链且未设置交叉编译目标。`)
  }
  return built
}

function toolVersion(command, cwd, runCommand, env) {
  try {
    return runCommand(command, ['--version'], { cwd, env, capture: true })
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new Error(`缺少 ${command}。请启用现成 Node.js 24、符合 Cargo.toml rust-version 的 Rust/Cargo 与平台链接器；源码包核验不下载或安装工具链。`, { cause: error })
    }
    throw error
  }
}

export function verifySource({
  cwd = root,
  platform = process.platform,
  nodeVersion = process.version,
  runCommand = run,
  log = console.log,
} = {}) {
  const nodeMajor = Number(String(nodeVersion).replace(/^v/, '').split('.')[0])
  if (!Number.isInteger(nodeMajor) || nodeMajor < 24) {
    throw new Error(`需要 Node.js 24 或更高，当前 ${nodeVersion}。请切换到现成 Node 24，此入口不安装运行时。`)
  }
  for (const path of [manifest, lock, portable, handoffShelf, installerSelfCheck, releaseChain, preview, studio]) {
    const file = join(cwd, path)
    if (!existsSync(file) || !statSync(file).isFile()) throw new Error(`源码包缺少 ${path}，请重新下载完整源码包。`)
  }

  let workDir
  let deliverDir
  let done = false
  try {
    workDir = createTempDirectory(cwd, 'source-build-')
    const temp = join(workDir, 'temp')
    mkdirSync(temp)
    const target = join(workDir, 'cargo-target')
    if (existsSync(target)) throw new Error('临时编译目录已存在，停止以免复用旧产物。')
    const runEnv = { ...tempEnvironment(temp), GIT_CEILING_DIRECTORIES: dirname(cwd) }
    const cargoEnv = { ...cargoEnvironment(temp, target), GIT_CEILING_DIRECTORIES: dirname(cwd) }
    const cargoVersion = toolVersion('cargo', cwd, runCommand, runEnv)
    const rustcVersion = toolVersion('rustc', cwd, runCommand, runEnv)
    const cargoToml = readFileSync(join(cwd, manifest), 'utf8')
    const minimum = /^rust-version\s*=\s*"(\d+)\.(\d+)/m.exec(cargoToml)
    const current = /^rustc\s+(\d+)\.(\d+)/.exec(rustcVersion)
    if (!minimum) throw new Error(`${manifest} 缺少 rust-version，无法确认所需 Rust 版本。`)
    if (!current) throw new Error(`无法识别 rustc 版本：${rustcVersion}`)
    if (Number(current[1]) < Number(minimum[1]) ||
        (Number(current[1]) === Number(minimum[1]) && Number(current[2]) < Number(minimum[2]))) {
      throw new Error(`需要 Rust ${minimum[1]}.${minimum[2]}+（见 ${manifest} 的 rust-version），当前 ${rustcVersion}。`)
    }

    log('源码包验收（不运行 Git 索引 G01/G02）：依次运行合成测试、锁定 Rust 测试与编译、空库核验。')
    if (existsSync(join(cwd, '.git'))) log('检测到 .git：此命令仍只作源码包验收，不替代 node ops/verify/check.mjs 的 Git 与 CI 检查。')

    const cargoTomlSha256 = digest(join(cwd, manifest))
    const cargoLockSha256 = digest(join(cwd, lock))

    log('合成测试：')
    runSynthetic({ cwd, runCommand, env: runEnv })
    log('按锁获取依赖并离线运行 Rust 测试：')
    fetchCargo({ cwd, env: cargoEnv, runCommand })
    testCargo({ cwd, env: cargoEnv, runCommand })
    log('按锁离线编译本平台 studio-local：')
    const buildOptions = { cwd, target, platform, cargoEnv, runCommand }
    const built = buildStudio(buildOptions)
    if (digest(join(cwd, lock)) !== cargoLockSha256) throw new Error('Cargo.lock 在验收期间发生变化，已停止。')
    const binary = join(workDir, basename(built))
    renameSync(built, binary)
    const binarySha256 = digest(binary)

    log('空库核验：')
    runCommand(process.execPath, [portable, binary], { cwd, env: runEnv })
    log('显式委派真实作品库核验（同版 studio-local、跨进程重开与地图页级锁）：')
    runCommand(process.execPath, [handoffShelf, binary], { cwd, env: runEnv })
    if (platform === 'win32') {
      log('Windows 安装器真实自检契约（同版 studio-local，PS 5.1 Install.cmd 与 PS 7 Install.ps1）：')
      runCommand(process.execPath, [installerSelfCheck, binary], { cwd, env: runEnv })
      log('按锁离线编译 Windows release 产物：')
      const release = buildStudio({ ...buildOptions, profile: 'release' })
      if (digest(join(cwd, lock)) !== cargoLockSha256) throw new Error('Cargo.lock 在验收期间发生变化，已停止。')
      log('Windows 发布链整链验收（debug 与 release 两份真实构建，安装→升级→回滚→跨版本作品读回→坏包拒绝）：')
      runCommand(process.execPath, [releaseChain, binary, release], { cwd, env: runEnv })
    }

    deliverDir = createTempDirectory(cwd, 'source-')
    const delivered = join(deliverDir, basename(built))
    renameSync(binary, delivered)
    const workshop = join(deliverDir, 'workshop')
    mkdirSync(workshop)
    if (readdirSync(workshop).length) throw new Error('新建的预览目录不是空目录，已停止。')

    const provenance = {
      kind: 'source-package',
      platform,
      node: nodeVersion,
      cargo: cargoVersion,
      rustc: rustcVersion,
      cargoTomlSha256,
      cargoLockSha256,
      binary: display(cwd, delivered),
      sha256: binarySha256,
    }
    writeFileSync(join(deliverDir, 'provenance.json'), JSON.stringify(provenance, null, 2) + '\n')
    removeTempDirectory(cwd, workDir)
    workDir = null
    deliverTempDirectory(cwd, deliverDir)
    done = true

    const command = ['node', preview, display(cwd, delivered), display(cwd, workshop)].join(' ')
    log('源码包验收通过（不含 Git G01/G02）。')
    log(`编译来源：${cwd}；本次全新构建目录与临时目录已清理，产物：${provenance.binary}`)
    log(`SHA256：${binarySha256}；Cargo.lock SHA256：${cargoLockSha256}`)
    log(`工具：Node ${nodeVersion}；${cargoVersion}；${rustcVersion}`)
    log('空库核验：ops/verify/portable.mjs 通过，隔离目录已回收。')
    log('手写预览（在解压目录根运行，打开它打印的 http://127.0.0.1:端口；Ctrl+C 结束）：')
    log(`  ${command}`)
    log('预览只使用这个新建空目录，清除模型与 provider 变量后调用现有预览服务，不读取已有作品或研究资料。')
    return { binary: delivered, workshop, provenance, command }
  } finally {
    try {
      if (workDir) removeTempDirectory(cwd, workDir)
    } finally {
      if (deliverDir && !done) removeTempDirectory(cwd, deliverDir)
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    verifySource()
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
}
