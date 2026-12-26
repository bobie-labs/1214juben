import { createHash } from 'node:crypto'
import { readEpisodeProposal } from '../providers/episode-draft.mjs'
import {
  DEFAULT_MODEL, isKnownModel, isReasoningEffort, supportsReasoningEffort,
} from '../providers/routes.mjs'

export const MAX_WRITE_BODY = 4 * 1024 * 1024

const operationKey = /^[a-zA-Z0-9_-]{1,128}$/
const roles = new Set(['system', 'user', 'assistant'])
const writeKeys = new Set(['operation', 'task', 'slot', 'messages', 'maxTokens', 'direct', 'episodeDraft', 'model',
  'reasoningEffort', 'authority', 'inputBoundary', 'outputBoundary'])
const businessErrors = new Set([
  '设备凭据无效', '请核对兑换码。', '没有找到这个兑换码。', '兑换码已绑定另一台电脑。',
  '余额超限，请联系管理员。', '调用编号无效', '线路不明', '调用归属冲突',
  '模型名称异常', '调用归属不符', '回执冲突，请核对用量。',
])

function invalid() {
  throw new Error('请求内容无效。')
}

function object(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid()
}

function boundary(value) {
  object(value)
  if (Object.keys(value).length > 16) invalid()
  return value
}

function taskKey(value) {
  if (typeof value !== 'string' || !operationKey.test(value)) invalid()
  return value
}

export function ownerFromAuthorization(value) {
  const match = typeof value === 'string' ? /^Bearer ([0-9a-f]{64})$/.exec(value) : null
  // Existing devices hash the raw 32 bytes; hashing the credential text would split ownership.
  return match ? createHash('sha256').update(Buffer.from(match[1], 'hex')).digest('hex') : null
}

export function isPublicBusinessMessage(message) {
  return businessErrors.has(message)
}

export function publicErrorMessage(error) {
  return error instanceof RangeError && isPublicBusinessMessage(error.message) ? error.message : null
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
  if (Object.hasOwn(value, 'model') && !isKnownModel(value.model)) invalid()
  const model = Object.hasOwn(value, 'model') ? value.model : DEFAULT_MODEL
  if (Object.hasOwn(value, 'reasoningEffort') &&
      (!isReasoningEffort(value.reasoningEffort) || !supportsReasoningEffort(model))) invalid()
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
  if (Object.hasOwn(value, 'episodeDraft') && typeof value.episodeDraft !== 'boolean') invalid()
  if (Object.hasOwn(value, 'authority') &&
      (typeof value.authority !== 'string' || !value.authority.trim() || value.authority.length > 128)) invalid()
  if (Object.hasOwn(value, 'inputBoundary')) boundary(value.inputBoundary)
  if (Object.hasOwn(value, 'outputBoundary')) boundary(value.outputBoundary)
  return {
    operation: value.operation,
    slot,
    ...(task === undefined ? {} : { task }),
    ...(Object.hasOwn(value, 'model') ? { model: value.model } : {}),
    ...(Object.hasOwn(value, 'reasoningEffort') ? { reasoningEffort: value.reasoningEffort } : {}),
    messages,
    maxTokens: value.maxTokens,
    ...(Object.hasOwn(value, 'direct') ? { direct: value.direct } : {}),
    ...(Object.hasOwn(value, 'episodeDraft') ? { episodeDraft: value.episodeDraft } : {}),
    ...(Object.hasOwn(value, 'authority') ? { authority: value.authority } : {}),
    ...(Object.hasOwn(value, 'inputBoundary') ? { inputBoundary: value.inputBoundary } : {}),
    ...(Object.hasOwn(value, 'outputBoundary') ? { outputBoundary: value.outputBoundary } : {}),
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
  if (typeof result.authority === 'string') receipt.authority = result.authority
  if (result.inputBoundary && typeof result.inputBoundary === 'object') receipt.inputBoundary = result.inputBoundary
  if (result.outputBoundary && typeof result.outputBoundary === 'object') receipt.outputBoundary = result.outputBoundary
  if (result.status === 'proposed') {
    const proposal = readEpisodeProposal(result.proposal)
    if (proposal && usage) receipt.proposal = proposal
    else receipt.status = 'incomplete'
  }
  if (Number.isSafeInteger(result.http)) receipt.http = result.http
  if (result.replayed === true) receipt.replayed = true
  return receipt
}
