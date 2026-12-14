import { createHash } from 'node:crypto'

export const MAX_WRITE_BODY = 4 * 1024 * 1024

const operationKey = /^[a-zA-Z0-9_-]{1,128}$/
const roles = new Set(['system', 'user', 'assistant'])
const writeKeys = new Set(['operation', 'task', 'slot', 'messages', 'maxTokens', 'direct'])

function invalid() {
  throw new Error('请求内容无效。')
}

function object(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid()
}

function taskKey(value) {
  if (typeof value !== 'string' || !operationKey.test(value)) invalid()
  return value
}

export function ownerFromAuthorization(value) {
  const match = typeof value === 'string' ? /^Bearer ([0-9a-f]{64})$/.exec(value) : null
  return match ? createHash('sha256').update(match[1]).digest('hex') : null
}

export function parseCredits(value) {
  object(value)
  const keys = Object.keys(value)
  if (keys.length === 0) return { action: 'balance' }
  if (keys.length !== 1 || keys[0] !== 'voucher' || typeof value.voucher !== 'string') invalid()
  return { action: 'redeem', voucher: value.voucher }
}

export function parseUsage(value) {
  object(value)
  const keys = Object.keys(value)
  if (keys.length !== 1 || keys[0] !== 'task') invalid()
  return { task: taskKey(value.task) }
}

export function parseWrite(value) {
  object(value)
  if (Object.keys(value).some(key => !writeKeys.has(key))) invalid()
  if (typeof value.operation !== 'string' || !operationKey.test(value.operation)) invalid()
  const task = Object.hasOwn(value, 'task') ? taskKey(value.task) : undefined
  const slot = value.slot ?? 'primary'
  if (!['primary', 'backup'].includes(slot)) invalid()
  if (!Array.isArray(value.messages) || value.messages.length < 1 || value.messages.length > 512) invalid()
  const messages = value.messages.map(message => {
    object(message)
    const keys = Object.keys(message)
    if (keys.length !== 2 || !Object.hasOwn(message, 'role') || !Object.hasOwn(message, 'content') ||
        !roles.has(message.role) || typeof message.content !== 'string' ||
        !message.content.trim() || message.content.length > 200_000) invalid()
    return { role: message.role, content: message.content }
  })
  if (!Number.isSafeInteger(value.maxTokens) || value.maxTokens < 1 || value.maxTokens > 100_000) invalid()
  if (Object.hasOwn(value, 'direct') && typeof value.direct !== 'boolean') invalid()
  return {
    operation: value.operation,
    slot,
    ...(task === undefined ? {} : { task }),
    messages,
    maxTokens: value.maxTokens,
    ...(Object.hasOwn(value, 'direct') ? { direct: value.direct } : {}),
  }
}

export function publicReceipt(result) {
  if (!result || typeof result !== 'object') return { status: 'interrupted' }
  if (result.notSent === true) {
    return { status: typeof result.status === 'string' ? result.status : 'locked', notSent: true }
  }
  const usage = result.usage && typeof result.usage === 'object' &&
    [result.usage.input, result.usage.output].every(value => Number.isSafeInteger(value) && value >= 0)
    ? { input: result.usage.input, output: result.usage.output }
    : null
  const receipt = {
    status: typeof result.status === 'string' ? result.status : 'interrupted',
    slot: typeof result.slot === 'string' ? result.slot : null,
    requested: typeof result.requested === 'string' ? result.requested : null,
    reported: typeof result.reported === 'string' ? result.reported : null,
    usage,
  }
  if (Number.isSafeInteger(result.http)) receipt.http = result.http
  return receipt
}
