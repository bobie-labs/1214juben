import { randomBytes } from 'node:crypto'

const credentialPattern = /^[0-9a-f]{64}$/
const jsonLimit = 1024 * 1024
const frameLimit = 4 * 1024 * 1024

class ResponseError extends Error {}

export function newDeviceCredential() {
  return randomBytes(32).toString('hex')
}

function loopbackPort(origin) {
  let url
  try { url = new URL(origin) }
  catch { throw new RangeError('网关地址必须是本机回环地址。') }
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new RangeError('网关地址必须是本机回环地址。')
  }
  const port = Number(url.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new RangeError('网关地址必须是本机回环地址。')
  return port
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
        await reader.cancel().catch(() => {})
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

async function requestJson(port, path, body, credential) {
  let response
  try {
    response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      headers: {
        Authorization: 'Bearer ' + credential,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
    })
  } catch {
    throw new Error('网关请求未完成。')
  }
  if (!response.ok) throw new Error(await responseMessage(response))
  if (String(response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase() !== 'application/json') {
    await response.body?.cancel().catch(() => {})
    throw new ResponseError('网关响应无效。')
  }
  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await readBytes(response, jsonLimit)))
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error()
    return value
  } catch {
    throw new ResponseError('网关响应无效。')
  }
}

async function writeStream(port, credential, request, onText) {
  if (!request || typeof request !== 'object') throw new TypeError('缺少请求内容')
  if (typeof onText !== 'function') throw new TypeError('缺少输出目标')
  if (request.signal?.aborted) return { status: 'stopped' }
  const body = {
    operation: request.operation,
    ...(request.task === undefined ? {} : { task: request.task }),
    ...(request.slot === undefined ? {} : { slot: request.slot }),
    messages: Array.isArray(request.messages)
      ? request.messages.map(({ role, content }) => ({ role, content }))
      : request.messages,
    maxTokens: request.maxTokens,
    ...(request.direct === undefined ? {} : { direct: request.direct }),
  }
  let response
  try {
    response = await fetch(`http://127.0.0.1:${port}/v1/write`, {
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      signal: request.signal,
      headers: {
        Authorization: 'Bearer ' + credential,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(body),
    })
  } catch {
    return { status: request.signal?.aborted ? 'stopped' : 'interrupted' }
  }
  if (!response.ok) throw new Error(await responseMessage(response))
  if (String(response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase() !== 'text/event-stream' ||
      !response.body) {
    await response.body?.cancel().catch(() => {})
    throw new ResponseError('网关响应无效。')
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let receipt
  let callbackError
  let buffer = ''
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
      try { await onText(value.text) }
      catch (error) {
        callbackError = error
        throw error
      }
      return
    }
    if (event === 'receipt') {
      if (!value || typeof value !== 'object' || typeof value.status !== 'string') {
        throw new ResponseError('网关响应无效。')
      }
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
      }
    }
    buffer += decoder.decode()
    if (buffer.trim()) return { status: 'interrupted' }
    if (!receipt) return { status: request.signal?.aborted ? 'stopped' : 'interrupted' }
    return receipt
  } catch (error) {
    await reader.cancel().catch(() => {})
    if (callbackError) throw callbackError
    if (error instanceof ResponseError) return { status: 'interrupted' }
    if (receipt) return receipt
    return { status: request.signal?.aborted ? 'stopped' : 'interrupted' }
  } finally {
    try { reader.releaseLock() } catch {}
  }
}

export function openGatewayClient({ origin, credential } = {}) {
  const port = loopbackPort(origin)
  if (typeof credential !== 'string' || !credentialPattern.test(credential)) {
    throw new RangeError('设备凭据无效。')
  }
  return {
    balance: () => requestJson(port, '/v1/credits', {}, credential),
    redeem: voucher => typeof voucher === 'string' && voucher.length <= 128
      ? requestJson(port, '/v1/credits', { voucher }, credential)
      : Promise.reject(new RangeError('请核对兑换码。')),
    taskUsage: task => requestJson(port, '/v1/usage', { task }, credential),
    write: (request, onText) => writeStream(port, credential, request, onText),
  }
}
