import { readFile } from 'node:fs/promises'
import { CredentialError, DEFAULT_CREDENTIAL_TARGET } from './credential.mjs'

export class RouteConfigError extends Error {}

// The catalog is the only place that names a model. A route block carries an
// address only; the caller picks one model from here.
export const MODEL_CATALOG = Object.freeze([
  'deepseek-v4.1-flash-eco-1214',
  'deepseek-v4.1-flash-1214',
  'gpt-6.3-astra',
  'gpt-6.2-sol',
])
export const DEFAULT_MODEL = MODEL_CATALOG[0]

export function isKnownModel(model) {
  return MODEL_CATALOG.includes(model)
}

const reasoningEfforts = new Set(['low', 'medium'])
const reasoningEffortModels = new Set(MODEL_CATALOG.filter(model => model.startsWith('deepseek-')))

export function isReasoningEffort(value) {
  return reasoningEfforts.has(value)
}

export function supportsReasoningEffort(model) {
  return reasoningEffortModels.has(model)
}

function invalid() {
  throw new RouteConfigError('模型配置无效，请核对线路地址')
}

function invalidBlock() {
  throw new RouteConfigError('模型配置无效，配置只保留地址一行，模型由调用方选择')
}

function route(block) {
  const lines = block.split('\n').map(line => line.trim())
  if (lines.length > 1) invalidBlock()
  const [base] = lines
  // Only the operator selects hosts. An incoming request can only pick a slot.
  if (!URL.canParse(base)) invalid()
  const url = new URL(base)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      !['/', '/v1', '/v1/'].includes(url.pathname)) invalid()
  url.pathname = '/v1/chat/completions'
  return url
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
  if (notes.some(note => /https?:\/\//i.test(note))) invalid()
  const primary = route(first)
  const backup = second === undefined ? undefined : route(second)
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
  const routes = { primary: { url: primary, key } }
  if (backup) routes.backup = { url: backup, key }
  return routes
}
