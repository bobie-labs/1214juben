import { createHash } from 'node:crypto'
import { readEpisodeProposal } from '../providers/episode-draft.mjs'
import {
  DEFAULT_MODEL, isKnownModel, isReasoningEffort, supportsReasoningEffort,
} from '../providers/routes.mjs'

export const MAX_WRITE_BODY = 4 * 1024 * 1024

const operationKey = /^[a-zA-Z0-9_-]{1,128}$/
const roles = new Set(['system', 'user', 'assistant'])
const writeKeys = new Set(['operation', 'task', 'slot', 'messages', 'maxTokens', 'direct', 'episodeDraft', 'model', 'challenge',
  'reasoningEffort', 'authority', 'inputBoundary', 'outputBoundary'])
const businessErrors = new Set([
  '设备凭据无效', '请核对兑换码。', '没有找到这个兑换码。', '兑换码已绑定另一台电脑。',
  '兑换码已兑换。', '兑换码已撤销。', '兑换码已失效。', '兑换码状态已变化，请重试。', '兑换请求无效。',
  '设备公钥无效。', '设备公钥与激活不匹配。', '挑战签名无效。', '挑战已失效，请重新确认设备。', '挑战范围无效。',
  '设备激活已失效，请联系管理员。', '没有找到这个设备激活。', '设备激活已失效。', '调整额度无效。',
  '设备并发超限，激活已停用，请联系管理员。',
  '余额超限，请联系管理员。', '调用编号无效', '线路不明', '调用归属冲突',
  '模型名称异常', '调用归属不符', '回执冲突，请核对用量。',
  '测试额度无效。', '测试兑换码仅在本地测试环境可用。', '测试额度与正式额度不能混用。',
])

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

function boundary(value) {
  object(value)
  if (Object.keys(value).some(key => !['source', 'autoRecall', 'callerPrompt', 'scope', 'start', 'end', 'kinds'].includes(key))) invalid()
  return value
}

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0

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

export function parseActivation(value) {
  object(value)
  if (Object.keys(value).length) invalid()
  return {}
}

export function parseChallenge(value) {
  object(value)
  const keys = Object.keys(value)
  if (keys.length !== 3 || !['id', 'nonce', 'signature'].every(key => Object.hasOwn(value, key))) invalid()
  if (typeof value.id !== 'string' || !operationKey.test(value.id)) invalid()
  if (typeof value.nonce !== 'string' || !/^[0-9a-f]{32}$/.test(value.nonce)) invalid()
  if (typeof value.signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(value.signature)) invalid()
  return { id: value.id, nonce: value.nonce, signature: value.signature }
}

export function parseScope(value) {
  object(value)
  const keys = Object.keys(value)
  if (keys.length !== 1 || keys[0] !== 'scope') invalid()
  if (typeof value.scope !== 'string' || !operationKey.test(value.scope)) invalid()
  return { scope: value.scope }
}

export function parseVoucher(value) {
  object(value)
  const allowed = new Set(['voucher', 'idempotencyKey', 'devicePublicKey', 'challenge'])
  if (Object.keys(value).some(key => !allowed.has(key))) invalid()
  if (typeof value.voucher !== 'string' || !value.voucher.trim() || value.voucher.length > 128) invalid()
  if (typeof value.idempotencyKey !== 'string' || !operationKey.test(value.idempotencyKey)) invalid()
  if (typeof value.devicePublicKey !== 'string' || !value.devicePublicKey) invalid()
  return {
    voucher: value.voucher.trim(),
    idempotencyKey: value.idempotencyKey,
    devicePublicKey: value.devicePublicKey,
    challenge: parseChallenge(value.challenge),
  }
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
  const challenge = Object.hasOwn(value, 'challenge') ? parseChallenge(value.challenge) : undefined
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
    ...(challenge ? { challenge } : {}),
  }
}

export function publicBalance(value) {
  const balance = value ?? {}
  return {
    grant_total_tokens: count(balance.grant_total_tokens),
    consumed_tokens: count(balance.consumed_tokens),
    balance_tokens: count(balance.balance_tokens),
    cache_input_tokens: count(balance.cache_input_tokens),
    cache_counted_tokens: 0,
    ...(balance.pending ? { pending: balance.pending } : {}),
    last: Array.isArray(balance.last) ? balance.last : [],
  }
}

export function publicActivation(value) {
  const activation = value?.activation ?? {}
  return {
    activation: {
      state: typeof activation.state === 'string' ? activation.state : 'unactivated',
      code_id: activation.code_id ?? null,
      device_key_digest: activation.device_key_digest ?? null,
      first_activation_at: activation.first_activation_at ?? null,
      activation_receipt_id: activation.activation_receipt_id ?? null,
      revoked_at: activation.revoked_at ?? null,
      expired_at: activation.expired_at ?? null,
      ...(activation.test === true ? { test: true } : {}),
    },
    balance: publicBalance(value?.balance),
  }
}

export function publicVoucher(value) {
  const receipt = value?.receipt ?? {}
  const readback = publicActivation(value)
  return {
    receipt: {
      code_id: receipt.code_id ?? null,
      tier: Number.isSafeInteger(receipt.tier) ? receipt.tier : null,
      grant_tokens: count(receipt.grant_tokens),
      added: count(receipt.added),
      redeemed_at: receipt.redeemed_at ?? null,
      activation_receipt_id: receipt.activation_receipt_id ?? null,
      replayed: receipt.replayed === true,
      ...(receipt.test === true ? { test: true } : {}),
    },
    activation: readback.activation,
    balance: readback.balance,
  }
}

export function publicChallenge(value) {
  return {
    id: typeof value?.id === 'string' ? value.id : null,
    nonce: typeof value?.nonce === 'string' ? value.nonce : null,
    expires_at: Number.isSafeInteger(value?.expires_at) ? value.expires_at : null,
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
  if (result.status === 'proposed') {
    const proposal = readEpisodeProposal(result.proposal)
    if (proposal && usage) receipt.proposal = proposal
    else receipt.status = 'incomplete'
  }
  if (Number.isSafeInteger(result.http)) receipt.http = result.http
  if (result.replayed === true) receipt.replayed = true
  if (typeof result.authority === 'string') receipt.authority = result.authority
  if (result.inputBoundary && typeof result.inputBoundary === 'object') receipt.inputBoundary = result.inputBoundary
  if (result.outputBoundary && typeof result.outputBoundary === 'object') receipt.outputBoundary = result.outputBoundary
  return receipt
}
