import { lstatSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

function contains(parent, child) {
  const path = relative(resolve(parent), resolve(child))
  return path === '' || (path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path))
}

function unverified(cause) {
  return new RangeError('无法核实凭据目录与作品目录的真实路径，请检查链接是否断开或目录是否可访问。', { cause })
}

function realLocation(path) {
  const target = resolve(path)
  for (let current = target; ; current = dirname(current)) {
    let real
    try { real = realpathSync.native(current) }
    catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw unverified(error)
      let entry = null
      try { entry = lstatSync(current) }
      catch (inspection) {
        if (inspection.code !== 'ENOENT') throw unverified(inspection)
      }
      if (entry) throw unverified(error)
      const parent = dirname(current)
      if (parent === current) throw unverified(error)
      continue
    }
    let info
    try { info = statSync(real) } catch (error) { throw unverified(error) }
    if (!info.isDirectory()) throw unverified()
    const suffix = relative(current, target)
    return suffix ? join(real, suffix) : real
  }
}

// Startup check for trusted operator paths; a directory swapped later is out of scope.
export function assertIndependentDirectories(device, root) {
  if (contains(device, root) || contains(root, device)) {
    throw new RangeError('凭据目录必须与作品目录独立，不能相同或互相包含。')
  }
  const realDevice = realLocation(device)
  const realRoot = realLocation(root)
  if (contains(realDevice, realRoot) || contains(realRoot, realDevice)) {
    throw new RangeError('凭据目录必须与作品目录独立，不能相同或互相包含。')
  }
}

export function parsePreviewArgs(argv, env = process.env) {
  const positional = []
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg.startsWith('--')) {
      throw new RangeError('无法识别的启动参数。')
    } else {
      positional.push(arg)
    }
  }
  if (positional.length < 2 || positional.length > 3 || !positional[0] || !positional[1]) {
    throw new RangeError('请指定受验作品库程序和已有的本机作品目录。')
  }
  const [bin, root, researchDir] = positional
  return { bin, root, researchDir }
}
