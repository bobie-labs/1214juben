import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export const workspaceRoot = fileURLToPath(new URL('../../', import.meta.url))

const owned = new Map()

function lstat(path, options) {
  try {
    return lstatSync(path, options)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

function same(left, right) {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

function plain(path, message, options) {
  const info = lstat(path, options)
  if (!info || !info.isDirectory() || info.isSymbolicLink()) throw new Error(message)
  return info
}

function identity(info) {
  return [info.dev, info.ino, info.birthtimeNs]
}

function sameIdentity(left, right) {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function tempRoot(root, create = false) {
  const base = resolve(root)
  plain(base, '仓库根目录不是普通目录，拒绝写入或清理。')
  const tmp = join(base, 'tmp')
  if (!lstat(tmp)) {
    if (!create) throw new Error('项目 tmp 目录不存在，拒绝清理。')
    try {
      mkdirSync(tmp)
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  }
  plain(tmp, '项目 tmp 路径不是仓内普通目录（疑似链接重定向），拒绝写入或清理。')
  const realTmp = realpathSync.native(tmp)
  if (!same(realTmp, join(realpathSync.native(base), 'tmp'))) {
    throw new Error('项目 tmp 路径被链接重定向，拒绝写入或清理。')
  }
  return { base, tmp, realTmp }
}

function ownedDirectory(root, path, verb = '清理') {
  const target = resolve(path)
  const entry = owned.get(target)
  if (!entry || !same(entry.root, resolve(root))) throw new Error(`拒绝${verb}非本次运行创建的临时目录。`)
  const { realTmp } = tempRoot(entry.root)
  if (!same(realTmp, entry.realTmp)) throw new Error(`项目 tmp 已变化，拒绝${verb}临时目录。`)
  const info = lstat(target, { bigint: true })
  if (!info) return null
  if (!info.isDirectory() || info.isSymbolicLink() || !same(dirname(target), entry.tmp) ||
      !basename(target).startsWith(entry.prefix) ||
      !same(realpathSync.native(target), join(entry.realTmp, basename(target))) ||
      !sameIdentity(identity(info), entry.identity)) {
    throw new Error(`待${verb}临时目录已越界、被同名目录替换或重定向，拒绝${verb}。`)
  }
  return target
}

export function tempEnvironment(directory, environment = process.env) {
  const result = {}
  for (const [key, value] of Object.entries(environment)) {
    // Cargo output overrides are added only by cargoEnvironment; TEMP/TMP/TMPDIR are reassigned below.
    if (!/^(?:TEMP|TMP|TMPDIR|CARGO_TARGET_DIR|CARGO_BUILD_TARGET_DIR|CARGO_BUILD_BUILD_DIR|CARGO_BUILD_TARGET)$/i.test(key)) {
      result[key] = value
    }
  }
  return { ...result, TEMP: directory, TMP: directory, TMPDIR: directory }
}

export function testEnvironment(root) {
  return tempEnvironment(createTempDirectory(resolve(root), 'test-env-'), process.env)
}

export function createTempDirectory(root, prefix) {
  if (!/^[a-z][a-z0-9-]*$/i.test(prefix)) throw new Error('临时目录前缀无效，拒绝写入。')
  const { base, tmp, realTmp } = tempRoot(root, true)
  const created = resolve(mkdtempSync(join(tmp, prefix)))
  const info = plain(created, '临时目录未落在仓内 tmp 或被链接重定向，拒绝使用。', { bigint: true })
  if (!same(dirname(created), tmp) || !same(realpathSync.native(created), join(realTmp, basename(created)))) {
    throw new Error('临时目录未落在仓内 tmp 或被链接重定向，拒绝使用。')
  }
  owned.set(created, { root: base, tmp, realTmp, prefix, identity: identity(info) })
  return created
}

export function controlledCargoTarget(root, candidate) {
  if (typeof candidate !== 'string' || !candidate) return null
  const base = resolve(root)
  const target = resolve(base, candidate)
  const [workName, leaf, ...rest] = relative(join(base, 'tmp'), target).split(sep)
  if (!/^ci-[0-9a-f]{12}$/i.test(workName) || leaf !== 'out' || rest.length ||
      !lstat(join(base, 'tmp'))) return null
  const { tmp, realTmp } = tempRoot(base)
  const work = join(tmp, workName)
  if (!lstat(work)) return null
  plain(work, '受控构建目录不是仓内普通目录，拒绝写入。')
  const realWork = realpathSync.native(work)
  if (!same(realWork, join(realTmp, workName))) throw new Error('受控构建目录被链接重定向，拒绝写入。')
  if (lstat(target)) {
    plain(target, '受控 Cargo 目标不是普通目录，拒绝写入。')
    if (!same(realpathSync.native(target), join(realWork, leaf))) {
      throw new Error('受控 Cargo 目标被链接重定向，拒绝写入。')
    }
  }
  return target
}

export function controlledPreviewDirectory(root, candidate, runId, attempt) {
  if (typeof runId !== 'string' || typeof attempt !== 'string' ||
      !/^[0-9]+$/.test(runId) || !/^[0-9]+$/.test(attempt)) {
    throw new Error('缺少本次工作流运行编号，拒绝使用预览目录。')
  }
  if (typeof candidate !== 'string' || !candidate) throw new Error('缺少本次工作流预览目录，拒绝使用。')
  const base = resolve(root)
  const target = join(base, 'target')
  const name = `preview-${runId}-${attempt}`
  const expected = join(target, name)
  if (!same(resolve(candidate), expected)) {
    throw new Error('预览目录必须是本次工作流受控的 target/preview-<run>-<attempt>，拒绝使用其他目录。')
  }
  plain(base, '仓库根目录不是普通目录，拒绝使用预览目录。')
  const realBase = realpathSync.native(base)
  plain(target, '预览父目录不存在或不是仓内普通目录，拒绝写入。')
  const realTarget = realpathSync.native(target)
  if (!same(realTarget, join(realBase, 'target'))) {
    throw new Error('预览父目录被链接重定向，拒绝写入。')
  }
  plain(expected, '预览目录不存在或不是本次受控的仓内普通目录，拒绝写入。')
  if (!same(realpathSync.native(expected), join(realTarget, name))) {
    throw new Error('预览目录被链接重定向，拒绝写入。')
  }
  return expected
}

export function removeTempDirectory(root, path) {
  const target = ownedDirectory(root, path, '清理')
  if (!target) {
    owned.delete(resolve(path))
    return
  }
  rmSync(target, { recursive: true, force: true })
  owned.delete(target)
}

export function deliverTempDirectory(root, path) {
  const target = ownedDirectory(root, path, '交付') || resolve(path)
  owned.delete(target)
}
