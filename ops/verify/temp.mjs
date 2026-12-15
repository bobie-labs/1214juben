import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export const workspaceRoot = fileURLToPath(new URL('../../', import.meta.url))

const owned = new Map()

function lstat(path) {
  try {
    return lstatSync(path)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

function same(left, right) {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

function plainDirectory(path, message) {
  const info = lstat(path)
  if (!info || !info.isDirectory() || info.isSymbolicLink()) throw new Error(message)
}

function inside(root, path, message) {
  const base = resolve(root)
  plainDirectory(base, '仓库根目录不是普通目录，拒绝写入或清理。')
  const rel = relative(base, resolve(path))
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error(message)
  let current = base
  for (const part of rel.split(sep)) {
    current = join(current, part)
    const info = lstat(current)
    if (!info) break
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(message)
  }
  return current
}

export function tempEnvironment(directory, environment = process.env) {
  const result = {}
  for (const [key, value] of Object.entries(environment)) {
    if (!/^(?:TEMP|TMP|TMPDIR)$/i.test(key)) result[key] = value
  }
  return { ...result, TEMP: directory, TMP: directory, TMPDIR: directory }
}

export function createTempDirectory(root, prefix) {
  if (!/^[a-z][a-z0-9-]*$/i.test(prefix)) throw new Error('临时目录前缀无效，拒绝写入。')
  const base = resolve(root)
  plainDirectory(base, '仓库根目录不是普通目录，拒绝写入。')
  const tmp = join(base, 'tmp')
  if (!lstat(tmp)) {
    try {
      mkdirSync(tmp)
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  }
  inside(base, tmp, '项目 tmp 路径不是仓内普通目录（疑似链接重定向），拒绝写入。')
  const realBase = realpathSync.native(base)
  const realTmp = realpathSync.native(tmp)
  if (!same(realTmp, join(realBase, 'tmp'))) throw new Error('项目 tmp 路径被链接重定向，拒绝写入。')
  const created = resolve(mkdtempSync(join(tmp, prefix)))
  const info = lstat(created)
  if (!info || !info.isDirectory() || info.isSymbolicLink() || !same(dirname(created), tmp) ||
      !same(realpathSync.native(created), join(realTmp, basename(created)))) {
    throw new Error('临时目录未落在仓内 tmp 或被链接重定向，拒绝使用。')
  }
  owned.set(created, { root: base, tmp, prefix })
  return created
}

export function removeTempDirectory(root, path) {
  const base = resolve(root)
  const target = resolve(path)
  const entry = owned.get(target)
  if (!entry || !same(entry.root, base)) throw new Error('拒绝清理非本次运行创建的临时目录。')
  const info = lstat(target)
  if (!info) {
    owned.delete(target)
    return
  }
  if (info.isSymbolicLink() || !info.isDirectory() || !same(dirname(target), entry.tmp) ||
      !basename(target).startsWith(entry.prefix)) {
    throw new Error('待清理临时目录已越界、被重定向或不属于本次运行，拒绝清理。')
  }
  plainDirectory(entry.root, '仓库根目录不是普通目录，拒绝清理。')
  plainDirectory(entry.tmp, '项目 tmp 路径不是仓内普通目录（疑似链接重定向），拒绝清理。')
  if (!same(realpathSync.native(target), join(realpathSync.native(entry.tmp), basename(target)))) {
    throw new Error('待清理临时目录被链接重定向，拒绝清理。')
  }
  rmSync(target, { recursive: true, force: true })
  owned.delete(target)
}

export function removeTempChild(workspace, name) {
  const owner = resolve(workspace)
  const entry = owned.get(owner)
  if (!entry) throw new Error('拒绝清理非本次运行创建的临时目录内容。')
  if (!/^[a-z][a-z0-9-]*$/i.test(name)) throw new Error('临时目录内容名称无效，拒绝清理。')
  const target = join(owner, name)
  if (!same(dirname(target), owner)) throw new Error('临时目录内容越界，拒绝清理。')
  const info = lstat(target)
  if (!info) return
  if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('待清理内容不是本次创建的普通目录，拒绝清理。')
  plainDirectory(entry.root, '仓库根目录不是普通目录，拒绝清理。')
  plainDirectory(entry.tmp, '项目 tmp 路径不是仓内普通目录（疑似链接重定向），拒绝清理。')
  if (!same(realpathSync.native(owner), join(realpathSync.native(entry.tmp), basename(owner))) ||
      !same(realpathSync.native(target), join(realpathSync.native(owner), name))) {
    throw new Error('待清理内容被链接重定向，拒绝清理。')
  }
  rmSync(target, { recursive: true, force: true })
}
