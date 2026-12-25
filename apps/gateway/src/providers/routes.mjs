import { readFile } from 'node:fs/promises'
import { CredentialError, DEFAULT_CREDENTIAL_TARGET } from './credential.mjs'

export class RouteConfigError extends Error {}

function invalid() {
  throw new RouteConfigError('模型配置无效，请核对主力、备用两组地址和模型名')
}

function route(block) {
  const lines = block.split('\n').map(line => line.trim())
  if (lines.length !== 2) invalid()
  const [base, model] = lines
  if (!/^[\w./:-]+$/.test(model)) invalid()
  // Only the operator selects hosts. An incoming request can only pick a slot.
  if (!URL.canParse(base)) invalid()
  const url = new URL(base)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      !['/', '/v1', '/v1/'].includes(url.pathname)) invalid()
  url.pathname = '/v1/chat/completions'
  return { url, model }
}

export async function loadRoutes(path, readKey) {
  if (!path) throw new RouteConfigError('网关未指定模型配置文件')
  if (typeof readKey !== 'function') {
    throw new CredentialError(`无法读取本机凭据（${DEFAULT_CREDENTIAL_TARGET}）：未指定凭据读取端口`)
  }
  let text
  try {
    text = await readFile(path, 'utf8')
  } catch {
    throw new RouteConfigError('网关无法读取模型配置文件')
  }
  const [first, second, ...notes] = text.trim().replaceAll('\r\n', '\n').split(/\n[ \t]*\n+/)
  if (!second || notes.some(note => /https?:\/\//i.test(note))) invalid()
  const primary = route(first)
  const backup = route(second)
  let key
  try {
    key = await readKey()
  } catch (error) {
    if (error instanceof CredentialError) throw error
    throw new CredentialError(
      `无法读取本机凭据（${DEFAULT_CREDENTIAL_TARGET}）：读取失败`, { cause: error })
  }
  if (typeof key !== 'string' || !key) {
    throw new CredentialError(`无法读取本机凭据（${DEFAULT_CREDENTIAL_TARGET}）：输出为空`)
  }
  return {
    primary: { url: primary.url, keys: [key], model: primary.model },
    backup: { url: backup.url, keys: [key], model: backup.model },
  }
}
