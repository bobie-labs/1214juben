import { randomBytes } from 'node:crypto'
import { challengePayload, deviceKeyFromCredential } from '../../apps/gateway/src/activation/device-key.mjs'
import { redemptionKey, projectAccount } from '../../apps/gateway/src/activation/device-client.mjs'
import { isPublicBusinessMessage } from '../../apps/gateway/src/http/protocol.mjs'
import { readEpisodeProposal } from '../../apps/gateway/src/providers/episode-draft.mjs'

const credentialPattern = /^[0-9a-f]{64}$/
const jsonLimit = 1024 * 1024
const frameLimit = 4 * 1024 * 1024
// Writes must outlast openModels' 180s supplier deadline; other calls fail fast.
const defaultTimeouts = { request: 15_000, write: 200_000 }
const rowKeys = new Set(['started', 'route', 'state', 'model', 'rate', 'input', 'output', 'paid'])
const receiptKeys = new Set(['status', 'slot', 'requested', 'reported', 'usage', 'proposal', 'http', 'replayed',
  'authority', 'inputBoundary', 'outputBoundary'])
const activationKeys = new Set(['state', 'code_id', 'device_key_digest', 'first_activation_at',
  'activation_receipt_id', 'revoked_at', 'expired_at', 'test'])
const serverBalanceKeys = new Set(['grant_total_tokens', 'consumed_tokens', 'balance_tokens',
  'cache_input_tokens', 'cache_counted_tokens', 'pending', 'last'])
const redemptionKeys = new Set(['code_id', 'tier', 'grant_tokens', 'added', 'redeemed_at',
  'activation_receipt_id', 'replayed', 'test'])
const normalStatuses = new Set([
  'written', 'proposed', 'stopped', 'truncated', 'incomplete', 'empty', 'rejected', 'provider_error', 'interrupted', 'timeout',
])
const notSentStatuses = new Set(['inactive', 'exhausted', 'locked', 'rejected'])

export class GatewayUnavailable extends Error {}
class ResponseError extends GatewayUnavailable {}
export class GatewayRejection extends Error {}

// Reuse the gateway's fixed business-error list; never relay arbitrary response text.
function rejected(status, message) {
  return status === 409 && isPublicBusinessMessage(message)
}

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const count = value => Number.isSafeInteger(value) && value >= 0
const onlyKeys = (value, allowed) => Object.keys(value).every(key => allowed.has(key))

export function newDeviceCredential() {
  return randomBytes(32).toString('hex')
}

export function loopbackPort(origin) {
  let url
  try { url = new URL(origin) }
  catch { throw new RangeError('网关地址必须是本机回环地址。') }
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port ||
      url.username || url.password || !['/', '/v1'].includes(url.pathname) || url.search || url.hash) {
    throw new RangeError('网关地址必须是本机回环地址。')
  }
  const port = Number(url.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new RangeError('网关地址必须是本机回环地址。')
  return port
}

function positiveTimeout(value, fallback) {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value < 1) throw new RangeError('网关超时设置无效。')
  return value
}

function readTimeouts(value) {
  if (value === undefined) return { ...defaultTimeouts }
  if (!object(value) || Object.keys(value).some(key => key !== 'request' && key !== 'write')) {
    throw new RangeError('网关超时设置无效。')
  }
  return {
    request: positiveTimeout(value.request, defaultTimeouts.request),
    write: positiveTimeout(value.write, defaultTimeouts.write),
  }
}

function validRow(row) {
  return object(row) && Object.keys(row).length === rowKeys.size && onlyKeys(row, rowKeys) &&
    count(row.started) && ['primary', 'backup'].includes(row.route) &&
    ['running', 'unknown', 'settled', 'rejected'].includes(row.state) &&
    (row.model === null || (typeof row.model === 'string' && row.model.length <= 256)) &&
    Number.isSafeInteger(row.rate) && row.rate >= 1 &&
    ['input', 'output', 'paid'].every(key => row[key] === null || count(row[key]))
}

function validUsage(value) {
  if (value === null) return true
  return object(value) && Object.keys(value).length === 2 && count(value.input) && count(value.output)
}

function validReceipt(value, hasText, allowProposal, hasDelta = false) {
  if (!object(value) || typeof value.status !== 'string') return false
  if (Object.hasOwn(value, 'notSent')) {
    return value.notSent === true && notSentStatuses.has(value.status) &&
      Object.keys(value).length === 2 && !hasText
  }
  if (Object.hasOwn(value, 'replayed') && (value.replayed !== true || hasDelta)) return false
  if (!normalStatuses.has(value.status) || !onlyKeys(value, receiptKeys) ||
      !['status', 'slot', 'requested', 'reported', 'usage'].every(key => Object.hasOwn(value, key)) ||
      !(value.slot === null || ['primary', 'backup'].includes(value.slot)) ||
      !(value.requested === null || (typeof value.requested === 'string' && value.requested.length > 0)) ||
      !(value.reported === null || (typeof value.reported === 'string' && value.reported.length > 0)) ||
      !validUsage(value.usage)) return false
  if (Object.hasOwn(value, 'http') && !(Number.isSafeInteger(value.http) && value.http >= 100 && value.http <= 599)) {
    return false
  }
  const hasProposal = Object.hasOwn(value, 'proposal')
  if (value.status === 'proposed') {
    if (!allowProposal || !hasProposal || !readEpisodeProposal(value.proposal) || value.usage === null) return false
  } else if (hasProposal) return false
  return value.status !== 'written' ||
    (value.replayed === true ? value.usage !== null && !hasDelta : hasText)
}

function validTaskUsage(value) {
  return object(value) && Object.keys(value).length === 3 &&
    ['tokens', 'paid', 'pending'].every(key => Object.hasOwn(value, key)) &&
    count(value.pending) &&
    (value.pending ? value.tokens === null && value.paid === null
      : count(value.tokens) && count(value.paid))
}

function validActivation(value) {
  const keys = object(value) ? Object.keys(value) : []
  return object(value) && onlyKeys(value, activationKeys) &&
    (keys.length === activationKeys.size - 1 ||
      (keys.length === activationKeys.size && value.test === true)) &&
    ['unactivated', 'active', 'revoked', 'expired'].includes(value.state) &&
    (value.code_id === null || typeof value.code_id === 'string') &&
    (value.device_key_digest === null || typeof value.device_key_digest === 'string') &&
    (value.first_activation_at === null || Number.isSafeInteger(value.first_activation_at)) &&
    (value.activation_receipt_id === null || typeof value.activation_receipt_id === 'string') &&
    (value.revoked_at === null || Number.isSafeInteger(value.revoked_at)) &&
    (value.expired_at === null || Number.isSafeInteger(value.expired_at))
}

function validServerBalance(value) {
  return object(value) && onlyKeys(value, serverBalanceKeys) &&
    count(value.grant_total_tokens) && count(value.consumed_tokens) && count(value.balance_tokens) &&
    count(value.cache_input_tokens) && value.cache_counted_tokens === 0 &&
    (!Object.hasOwn(value, 'pending') || ['running', 'unknown'].includes(value.pending)) &&
    Array.isArray(value.last) && value.last.length <= 6 && value.last.every(validRow)
}

function validReadback(value) {
  return object(value) && Object.keys(value).length === 2 &&
    validActivation(value.activation) && validServerBalance(value.balance)
}

function validRedemption(value) {
  return object(value) && Object.keys(value).length === 3 &&
    object(value.receipt) && onlyKeys(value.receipt, redemptionKeys) &&
    (value.receipt.code_id === null || typeof value.receipt.code_id === 'string') &&
    (value.receipt.tier === null || Number.isSafeInteger(value.receipt.tier)) &&
    count(value.receipt.grant_tokens) && count(value.receipt.added) &&
    (value.receipt.redeemed_at === null || Number.isSafeInteger(value.receipt.redeemed_at)) &&
    (value.receipt.activation_receipt_id === null || typeof value.receipt.activation_receipt_id === 'string') &&
    typeof value.receipt.replayed === 'boolean' &&
    (value.receipt.test === undefined || value.receipt.test === true) &&
    validActivation(value.activation) && validServerBalance(value.balance)
}

function validChallenge(value) {
  return object(value) && Object.keys(value).length === 3 &&
    typeof value.id === 'string' && value.id.length > 0 &&
    typeof value.nonce === 'string' && /^[0-9a-f]{32}$/.test(value.nonce) &&
    Number.isSafeInteger(value.expires_at)
}

function deadline(ms, external) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  const signal = external ? AbortSignal.any([external, controller.signal]) : controller.signal
  return {
    signal,
    timedOut: () => controller.signal.aborted && !external?.aborted,
    clear: () => clearTimeout(timer),
  }
}

async function readBytes(response, limit) {
  if (!response.body) return new Uint8Array()
  const reader = response.body.getReader()
  const chunks = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        await reader.cancel()
        throw new ResponseError('网关响应过大。')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const output = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.byteLength
  }
  return output
}

async function responseMessage(response) {
  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await readBytes(response, 64 * 1024)))
    return typeof value?.message === 'string' && value.message ? value.message : '网关请求未完成。'
  } catch {
    return '网关请求未完成。'
  }
}

async function requestJson(port, path, body, credential, timeout, validate, signal) {
  const limit = deadline(timeout, signal)
  try {
    let response
    try {
      response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: 'POST',
        redirect: 'error',
        cache: 'no-store',
        signal: limit.signal,
        headers: {
          Authorization: 'Bearer ' + credential,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(body),
      })
    } catch {
      if (limit.timedOut()) throw new GatewayUnavailable('网关请求超时。')
      throw new GatewayUnavailable('网关请求未完成。')
    }
    if (!response.ok) {
      const message = await responseMessage(response)
      if (limit.timedOut()) throw new GatewayUnavailable('网关请求超时。')
      if (rejected(response.status, message)) throw new GatewayRejection(message)
      throw new ResponseError('网关请求未完成。')
    }
    if (String(response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase() !== 'application/json') {
      if (response.body) await Promise.allSettled([response.body.cancel()])
      throw new ResponseError('网关响应无效。')
    }
    let value
    try {
      const bytes = await readBytes(response, jsonLimit)
      value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    } catch {
      if (limit.timedOut()) throw new GatewayUnavailable('网关请求超时。')
      throw new ResponseError('网关响应无效。')
    }
    if (!validate(value)) throw new ResponseError('网关响应无效。')
    return value
  } finally {
    limit.clear()
  }
}

async function writeStream(port, credential, request, onText, timeout, prepare) {
  if (!request || typeof request !== 'object') throw new TypeError('缺少请求内容')
  if (typeof onText !== 'function') throw new TypeError('缺少输出目标')
  if (request.signal?.aborted) return { status: 'stopped' }
  let body = {
    operation: request.operation,
    ...(request.task === undefined ? {} : { task: request.task }),
    ...(request.slot === undefined ? {} : { slot: request.slot }),
    ...(request.model === undefined ? {} : { model: request.model }),
    ...(request.reasoningEffort === undefined ? {} : { reasoningEffort: request.reasoningEffort }),
    messages: Array.isArray(request.messages)
      ? request.messages.map(({ role, content }) => ({ role, content }))
      : request.messages,
    maxTokens: request.maxTokens,
    ...(request.direct === undefined ? {} : { direct: request.direct }),
    ...(request.episodeDraft === undefined ? {} : { episodeDraft: request.episodeDraft }),
    ...(request.authority === undefined ? {} : { authority: request.authority }),
    ...(request.inputBoundary === undefined ? {} : { inputBoundary: request.inputBoundary }),
    ...(request.outputBoundary === undefined ? {} : { outputBoundary: request.outputBoundary }),
  }
  const limit = deadline(timeout, request.signal)
  const failure = () => request.signal?.aborted ? { status: 'stopped' }
    : limit.timedOut() ? { status: 'timeout' } : { status: 'interrupted' }
  try {
    if (prepare) {
      try {
        body = { ...body, challenge: await prepare(request.operation) }
      } catch (error) {
        if (error instanceof GatewayRejection) throw error
        return failure()
      }
    }
    let response
    try {
      response = await fetch(`http://127.0.0.1:${port}/v1/write`, {
        method: 'POST',
        redirect: 'error',
        cache: 'no-store',
        signal: limit.signal,
        headers: {
          Authorization: 'Bearer ' + credential,
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify(body),
      })
    } catch {
      return failure()
    }
    if (!response.ok) {
      const message = await responseMessage(response)
      if (request.signal?.aborted) return { status: 'stopped' }
      if (limit.timedOut()) throw new GatewayUnavailable('网关请求超时。')
      if (rejected(response.status, message)) throw new GatewayRejection(message)
      throw new ResponseError('网关请求未完成。')
    }
    if (String(response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase() !== 'text/event-stream' ||
        !response.body) {
      if (response.body) await Promise.allSettled([response.body.cancel()])
      throw new ResponseError('网关响应无效。')
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let receipt
    let callbackError
    let buffer = ''
    let hasText = false
    let hasDelta = false
    const consume = async frame => {
      let event
      let data
      for (const line of frame.split(/\r?\n/)) {
        if (line.startsWith(':')) continue
        if (line.startsWith('event:')) event = line.slice(6).trim()
        else if (line.startsWith('data:')) data = (data === undefined ? '' : data + '\n') + line.slice(5).replace(/^ /, '')
      }
      if (!event || data === undefined || receipt) throw new ResponseError('网关响应无效。')
      let value
      try { value = JSON.parse(data) }
      catch { throw new ResponseError('网关响应无效。') }
      if (event === 'delta') {
        if (typeof value?.text !== 'string' || !value.text) throw new ResponseError('网关响应无效。')
        hasDelta = true
        if (value.text.trim()) hasText = true
        try { await onText(value.text) }
        catch (error) {
          callbackError = error
          throw error
        }
        return
      }
      if (event === 'receipt') {
        if (!validReceipt(value, hasText, request.episodeDraft === true, hasDelta)) throw new ResponseError('网关响应无效。')
        receipt = value
        return
      }
      throw new ResponseError('网关响应无效。')
    }
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        if (buffer.length > frameLimit) throw new ResponseError('网关响应过大。')
        let boundary
        while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
          if (boundary.index > frameLimit) throw new ResponseError('网关响应过大。')
          const frame = buffer.slice(0, boundary.index)
          buffer = buffer.slice(boundary.index + boundary[0].length)
          if (frame.trim()) await consume(frame)
          if (receipt) break
        }
        if (receipt) break
      }
      if (receipt) {
        await reader.cancel()
        return receipt
      }
      buffer += decoder.decode()
      return failure()
    } catch (error) {
      await Promise.allSettled([reader.cancel()])
      if (callbackError) throw callbackError
      if (request.signal?.aborted) return { status: 'stopped' }
      if (error instanceof ResponseError) return { status: 'interrupted' }
      if (receipt) return receipt
      if (limit.timedOut()) return { status: 'timeout' }
      return { status: 'interrupted' }
    } finally {
      reader.releaseLock()
    }
  } finally {
    limit.clear()
  }
}

export function openGatewayClient({ origin, credential, timeouts } = {}) {
  const port = loopbackPort(origin)
  if (typeof credential !== 'string' || !credentialPattern.test(credential)) {
    throw new RangeError('设备凭据无效。')
  }
  const limits = readTimeouts(timeouts)
  const key = deviceKeyFromCredential(credential)
  const sign = (scope, challenge) => ({
    id: challenge.id,
    nonce: challenge.nonce,
    signature: key.sign(challengePayload(challenge.id, challenge.nonce, scope)),
  })
  return {
    balance: async () => projectAccount(
      await requestJson(port, '/v1/activation', {}, credential, limits.request, validReadback)),
    redeem: async voucher => {
      if (typeof voucher !== 'string' || !voucher.trim() || voucher.length > 128) {
        throw new RangeError('请核对兑换码。')
      }
      const scope = 'redeem'
      const challenge = await requestJson(port, '/v1/challenge', { scope }, credential, limits.request, validChallenge)
      const redeemed = await requestJson(port, '/v1/voucher', {
        voucher: voucher.trim(),
        idempotencyKey: redemptionKey(credential, voucher),
        devicePublicKey: key.publicKey,
        challenge: sign(scope, challenge),
      }, credential, limits.request, validRedemption)
      return projectAccount(redeemed, redeemed.receipt.replayed ? 0 : redeemed.receipt.added)
    },
    taskUsage: task => requestJson(port, '/v1/usage', { task }, credential, limits.request, validTaskUsage),
    write: (request, onText) => writeStream(port, credential, request, onText, limits.write, async scope => {
      const challenge = await requestJson(port, '/v1/challenge', { scope }, credential,
        limits.write, validChallenge, request.signal)
      return sign(scope, challenge)
    }),
  }
}
