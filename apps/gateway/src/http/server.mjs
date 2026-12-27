import { createServer } from 'node:http'
import { bindDevice } from '../activation/device.mjs'
import { readServerManifest } from '../../../../ops/release/store.mjs'
import {
  MAX_WRITE_BODY, ownerFromAuthorization, parseActivation, parseScope, parseUsage, parseVoucher, parseWrite,
  publicActivation, publicChallenge, publicErrorMessage, publicReceipt, publicVoucher,
} from './protocol.mjs'

const JSON_TYPE = 'application/json; charset=utf-8'
const SSE_TYPE = 'text/event-stream; charset=utf-8'
const SMALL_BODY = 4096
const routes = new Set(['/v1/activation', '/v1/voucher', '/v1/challenge', '/v1/usage', '/v1/write', '/v1/version'])

class BodyError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function sendJson(res, status, data, extra = {}) {
  if (res.destroyed || res.writableEnded) return
  const body = Buffer.from(JSON.stringify(data))
  res.writeHead(status, { 'Content-Type': JSON_TYPE, 'Content-Length': String(body.length), ...extra })
  res.end(body)
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = req.headers['content-length']
    if (declared !== undefined && (!/^\d+$/.test(declared) || Number(declared) > limit)) {
      req.resume()
      reject(new BodyError(413, '请求内容过大。'))
      return
    }
    const chunks = []
    let size = 0
    let done = false
    const cleanup = () => {
      req.off('data', onData)
      req.off('end', onEnd)
      req.off('error', onError)
      req.off('aborted', onAborted)
    }
    const fail = error => {
      if (done) return
      done = true
      cleanup()
      req.pause()
      reject(error)
    }
    const onData = chunk => {
      size += chunk.length
      if (size > limit) {
        fail(new BodyError(413, '请求内容过大。'))
        return
      }
      chunks.push(chunk)
    }
    const onEnd = () => {
      if (done) return
      done = true
      cleanup()
      if (!size) {
        reject(new BodyError(400, '请求内容无效。'))
        return
      }
      let text
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)) }
      catch {
        reject(new BodyError(400, '请求内容无效。'))
        return
      }
      try { resolve(JSON.parse(text)) }
      catch { reject(new BodyError(400, '请求内容无效。')) }
    }
    const onError = () => fail(new BodyError(400, '请求内容无效。'))
    const onAborted = () => fail(new BodyError(400, '请求内容无效。'))
    req.on('data', onData)
    req.once('end', onEnd)
    req.once('error', onError)
    req.once('aborted', onAborted)
  })
}

function writeFrame(res, event, data) {
  if (res.destroyed || res.writableEnded) return Promise.reject(new Error('连接已中断'))
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
  if (res.write(frame)) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      res.off('drain', onDrain)
      res.off('close', onClose)
      res.off('error', onClose)
    }
    const onDrain = () => { cleanup(); resolve() }
    const onClose = () => { cleanup(); reject(new Error('连接已中断')) }
    res.once('drain', onDrain)
    res.once('close', onClose)
    res.once('error', onClose)
  })
}

export async function startGateway({ ledger, provider, versionRoot = null, port = 0 } = {}) {
  if (!ledger || typeof provider !== 'function') throw new TypeError('网关缺少账本或模型入口')
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new RangeError('网关端口无效')
  let host
  let closing
  let stopping = false
  const active = new Set()
  const stops = new Set()

  async function writeStream(req, res, device, input) {
    const stop = new AbortController()
    stops.add(stop)
    let closed = false
    let opened = false
    const onClose = () => {
      if (res.writableEnded) return
      closed = true
      stop.abort()
    }
    res.once('close', onClose)
    const emit = async (event, data) => {
      if (!opened) {
        opened = true
        res.writeHead(200, { 'Content-Type': SSE_TYPE, 'Cache-Control': 'no-store' })
        res.flushHeaders()
      }
      await writeFrame(res, event, data)
    }
    const onText = async text => {
      if (closed || stop.signal.aborted || res.destroyed) throw new Error('连接已中断')
      await emit('delta', { text })
    }
    try {
      if (closed) return
      const result = await device.write({ ...input, signal: stop.signal }, onText)
      if (closed || res.destroyed || res.writableEnded) return
      await emit('receipt', publicReceipt(result))
      if (!res.destroyed) res.end()
    } catch (error) {
      if (closed || res.destroyed || res.writableEnded) return
      if (!opened) {
        const message = publicErrorMessage(error)
        if (message) sendJson(res, 409, { message })
        else sendJson(res, 503, { message: '网关暂时无法响应。' })
        return
      }
      res.destroy()
    } finally {
      res.off('close', onClose)
      stops.delete(stop)
    }
  }

  async function route(req, res) {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'")
    if (stopping) return sendJson(res, 503, { message: '网关正在停止。' }, { Connection: 'close' })
    if (req.headers.host !== host) return sendJson(res, 403, { message: '请求来源无效。' })
    if (!routes.has(req.url)) return sendJson(res, 404, { message: '接口不存在。' })
    if (req.url === '/v1/version') {
      if (req.method !== 'GET') return sendJson(res, 405, { message: '请求方法无效。' }, { Allow: 'GET' })
      if (req.headers.origin !== undefined) return sendJson(res, 403, { message: '请求来源无效。' })
      if (typeof versionRoot !== 'string' || !versionRoot) return sendJson(res, 503, { message: '版本清单暂不可用。' })
      try {
        const { manifest, digest } = readServerManifest(versionRoot)
        return sendJson(res, 200, { manifest, digest })
      } catch {
        return sendJson(res, 503, { message: '版本清单暂不可用。' })
      }
    }
    if (req.method !== 'POST') return sendJson(res, 405, { message: '请求方法无效。' }, { Allow: 'POST' })
    if (req.headers.origin !== undefined) return sendJson(res, 403, { message: '请求来源无效。' })
    const owner = ownerFromAuthorization(req.headers.authorization)
    if (!owner) {
      req.resume()
      return sendJson(res, 401, { message: '设备凭据无效。' }, { Connection: 'close' })
    }
    const contentType = req.headers['content-type']
    if (typeof contentType !== 'string' ||
        contentType.split(';')[0].trim().toLowerCase() !== 'application/json') {
      req.resume()
      return sendJson(res, 415, { message: '仅接受 JSON 请求。' })
    }
    let body
    try {
      body = await readBody(req, req.url === '/v1/write' ? MAX_WRITE_BODY : SMALL_BODY)
    } catch (error) {
      if (!(error instanceof BodyError)) throw error
      if (error.status === 413) req.resume()
      return sendJson(res, error.status, { message: error.message }, error.status === 413 ? { Connection: 'close' } : {})
    }
    const device = bindDevice(ledger, owner, provider)
    if (req.url === '/v1/activation') {
      let input
      try { input = parseActivation(body) }
      catch { return sendJson(res, 400, { message: '请求内容无效。' }) }
      try { sendJson(res, 200, publicActivation(device.activation())) }
      catch (error) {
        const message = publicErrorMessage(error)
        if (!message) throw error
        sendJson(res, 409, { message })
      }
      return
    }
    if (req.url === '/v1/challenge') {
      let input
      try { input = parseScope(body) }
      catch { return sendJson(res, 400, { message: '请求内容无效。' }) }
      try { sendJson(res, 200, publicChallenge(device.challenge(input.scope))) }
      catch (error) {
        const message = publicErrorMessage(error)
        if (!message) throw error
        sendJson(res, 409, { message })
      }
      return
    }
    if (req.url === '/v1/voucher') {
      let input
      try { input = parseVoucher(body) }
      catch { return sendJson(res, 400, { message: '请求内容无效。' }) }
      try { sendJson(res, 200, publicVoucher(device.redeem(input.voucher, input))) }
      catch (error) {
        const message = publicErrorMessage(error)
        if (!message) throw error
        sendJson(res, 409, { message })
      }
      return
    }
    if (req.url === '/v1/usage') {
      let input
      try { input = parseUsage(body) }
      catch { return sendJson(res, 400, { message: '请求内容无效。' }) }
      try { sendJson(res, 200, device.taskUsage(input.task)) }
      catch (error) {
        const message = publicErrorMessage(error)
        if (!message) throw error
        sendJson(res, 409, { message })
      }
      return
    }
    let input
    try { input = parseWrite(body) }
    catch { return sendJson(res, 400, { message: '请求内容无效。' }) }
    await writeStream(req, res, device, input)
  }

  const server = createServer({
    requestTimeout: 15_000, headersTimeout: 10_000, maxHeadersCount: 32, keepAliveTimeout: 1000,
  }, (req, res) => {
    const job = route(req, res).catch(() => {
      if (!res.destroyed && !res.headersSent) sendJson(res, 503, { message: '网关暂时无法响应。' })
      else if (!res.destroyed) res.destroy()
    }).finally(() => active.delete(job))
    active.add(job)
  })
  server.on('clientError', (error, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
    else socket.destroy()
  })
  await new Promise((resolve, reject) => {
    const onError = error => reject(error)
    server.once('error', onError)
    server.listen(port, '127.0.0.1', () => {
      server.off('error', onError)
      resolve()
    })
  })
  host = '127.0.0.1:' + server.address().port

  function close() {
    return closing ??= (async () => {
      stopping = true
      const stopped = new Promise(resolve => {
        if (!server.listening) return resolve()
        server.close(() => resolve())
      })
      for (const stop of [...stops]) stop.abort()
      server.closeAllConnections()
      await Promise.allSettled([...active])
      await stopped
    })()
  }

  return { origin: 'http://' + host, close }
}
