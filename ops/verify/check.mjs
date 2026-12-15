import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createTempDirectory, removeTempDirectory, tempEnvironment } from './temp.mjs'

export const root = fileURLToPath(new URL('../../', import.meta.url))
export const manifest = 'apps/desktop/src-tauri/Cargo.toml'
export const syntheticTests = [
  'ops/verify/repository.test.mjs',
  'ops/verify/temp.test.mjs',
  'ops/verify/source.test.mjs',
  'tests/contract/*.test.mjs',
]

export function run(command, args, { cwd = root, env = process.env, capture = false } = {}) {
  const options = { cwd, env, windowsHide: true }
  if (capture) return execFileSync(command, args, { ...options, encoding: 'utf8' }).trim()
  execFileSync(command, args, { ...options, stdio: 'inherit' })
}

export function runSynthetic({ runCommand = run, ...options } = {}) {
  runCommand(process.execPath, ['--import', './ops/verify/boundaries.mjs', '--test', '--test-concurrency=1', ...syntheticTests], options)
}

export function fetchCargo({ runCommand = run, ...options } = {}) {
  runCommand('cargo', ['fetch', '--locked', '--manifest-path', manifest], options)
}

export function testCargo({ runCommand = run, ...options } = {}) {
  runCommand('cargo', ['test', '--offline', '--locked', '--jobs', '1', '--manifest-path', manifest], options)
}

export function runCheck({ cwd = root, runCommand = run, env = process.env } = {}) {
  const runDir = createTempDirectory(cwd, 'check-')
  const childEnv = tempEnvironment(runDir, env)
  try {
    runCommand(process.execPath, ['ops/verify/repository.mjs'], { cwd, env: childEnv })
    runSynthetic({ cwd, runCommand, env: childEnv })
    fetchCargo({ cwd, runCommand, env: childEnv })
    testCargo({ cwd, runCommand, env: childEnv })
  } finally {
    removeTempDirectory(cwd, runDir)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!existsSync(join(root, '.git'))) {
    console.error('缺少 .git：这是源码包，请运行 node ops/verify/source.mjs。该入口只是源码包验收，不运行 Git 索引检查 G01/G02，也不能替代原检出、托管 CI 或 Windows 独立验证。')
    process.exitCode = 1
  } else {
    runCheck()
  }
}
