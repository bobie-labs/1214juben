import { readFile } from 'node:fs/promises'

export class RouteConfigError extends Error {}

function invalid() {
  throw new RouteConfigError('模型配置无效，请核对主力、备用两组地址、密钥和模型名')
}

function route(block) {
  const lines = block.split('\n').map(line => line.trim())
  const base = lines[0]
  const model = lines.at(-1)
  const keys = lines.slice(1, -1)
  if (lines.length < 3 || !keys.every(key => /^[!-~]+$/.test(key)) || !/^[\w./:-]+$/.test(model)) invalid()
  // Only the operator selects hosts. An incoming request can only pick a slot.
  if (!URL.canParse(base)) invalid()
  const url = new URL(base)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      !['/', '/v1', '/v1/'].includes(url.pathname)) invalid()
  url.pathname = '/v1/chat/completions'
  return { url, keys, model }
}

export async function loadRoutes(path) {
  if (!path) throw new RouteConfigError('网关未指定模型配置文件')
  let text
  try {
    text = await readFile(path, 'utf8')
  } catch {
    throw new RouteConfigError('网关无法读取模型配置文件')
  }
  const [first, second, ...notes] = text.trim().replaceAll('\r\n', '\n').split(/\n[ \t]*\n+/)
  if (!second || notes.some(note => /https?:\/\//i.test(note))) invalid()
  return { primary: route(first), backup: route(second) }
}
