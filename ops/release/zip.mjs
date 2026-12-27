import { inflateRawSync } from 'node:zlib'

const localSignature = 0x04034b50
const centralSignature = 0x02014b50
const endSignature = 0x06054b50

const crcTable = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index++) {
    let value = index
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    table[index] = value >>> 0
  }
  return table
})()

export function crc32(bytes) {
  let value = 0xffffffff
  for (const byte of bytes) value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8)
  return (value ^ 0xffffffff) >>> 0
}

function findEnd(buffer) {
  for (let offset = buffer.length - 22; offset >= 0; offset--) {
    if (buffer.readUInt32LE(offset) === endSignature) return offset
  }
  throw new Error('安装包不是有效的 zip：找不到中央目录结尾')
}

export function readZipEntries(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) throw new Error('安装包为空或已截断')
  const end = findEnd(buffer)
  const total = buffer.readUInt16LE(end + 10)
  const directoryOffset = buffer.readUInt32LE(end + 16)
  const entries = []
  let cursor = directoryOffset
  for (let index = 0; index < total; index++) {
    if (buffer.readUInt32LE(cursor) !== centralSignature) throw new Error('安装包的中央目录已损坏')
    const method = buffer.readUInt16LE(cursor + 10)
    const compressedSize = buffer.readUInt32LE(cursor + 20)
    const nameLength = buffer.readUInt16LE(cursor + 28)
    const extraLength = buffer.readUInt16LE(cursor + 30)
    const commentLength = buffer.readUInt16LE(cursor + 32)
    const localOffset = buffer.readUInt32LE(cursor + 42)
    const name = buffer.toString('utf8', cursor + 46, cursor + 46 + nameLength)
    entries.push({ name, method, compressedSize, localOffset })
    cursor += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

function entryData(buffer, entry) {
  const offset = entry.localOffset
  if (buffer.readUInt32LE(offset) !== localSignature) throw new Error(`安装包条目 ${entry.name} 的本地头已损坏`)
  const nameLength = buffer.readUInt16LE(offset + 26)
  const extraLength = buffer.readUInt16LE(offset + 28)
  const start = offset + 30 + nameLength + extraLength
  const raw = buffer.subarray(start, start + entry.compressedSize)
  if (entry.method === 0) return raw
  if (entry.method === 8) return inflateRawSync(raw)
  throw new Error(`安装包条目 ${entry.name} 使用了不支持的压缩方式 ${entry.method}`)
}

export function safeEntryPath(name) {
  const normalized = name.replace(/\\/g, '/')
  if (!normalized || normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    throw new Error(`安装包条目路径不安全：${name}`)
  }
  const parts = normalized.split('/').filter(part => part && part !== '.')
  if (parts.some(part => part === '..')) throw new Error(`安装包条目路径不安全：${name}`)
  return parts.join('/')
}

export function extractZip(buffer, target) {
  const entries = readZipEntries(buffer)
  const files = []
  for (const entry of entries) {
    if (entry.name.endsWith('/')) continue
    const path = safeEntryPath(entry.name)
    files.push({ path, bytes: entryData(buffer, entry) })
  }
  return files
}

export function writeZip(files) {
  const locals = []
  const centrals = []
  let offset = 0
  if (files.length > 0xffff) throw new Error('安装包文件数量超过 zip 上限')
  for (const file of files) {
    const name = Buffer.from(file.name.replace(/\\/g, '/'), 'utf8')
    const bytes = Buffer.isBuffer(file.bytes) ? file.bytes : Buffer.from(file.bytes)
    if (bytes.length > 0xffffffff || offset + 30 + name.length + bytes.length > 0xffffffff) {
      throw new Error('安装包超过标准 zip 的 4 GiB 上限')
    }
    const checksum = crc32(bytes)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(localSignature, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0, 12)
    local.writeUInt32LE(checksum, 14)
    local.writeUInt32LE(bytes.length, 18)
    local.writeUInt32LE(bytes.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(local, name, bytes)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(centralSignature, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0, 14)
    central.writeUInt32LE(checksum, 16)
    central.writeUInt32LE(bytes.length, 20)
    central.writeUInt32LE(bytes.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, name)
    offset += 30 + name.length + bytes.length
  }
  const directory = Buffer.concat(centrals)
  if (offset > 0xffffffff || directory.length > 0xffffffff) throw new Error('安装包超过标准 zip 的 4 GiB 上限')
  const end = Buffer.alloc(22)
  end.writeUInt32LE(endSignature, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)
  return Buffer.concat([...locals, directory, end])
}
