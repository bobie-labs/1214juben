import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer as createHttpServer, request as httpRequest } from 'node:http'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'
import { bindDevice } from '../../apps/gateway/src/activation/device.mjs'
import { openModels } from '../../apps/gateway/src/providers/chat.mjs'
import { startGateway } from '../../apps/gateway/src/http/server.mjs'
import { newDeviceCredential, openGatewayClient } from '../../ops/preview/gateway-client.mjs'
import { createTempDirectory, removeTempDirectory } from '../../ops/verify/temp.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const models = new URL('./model-slots.fixture', import.meta.url)
const frame = value => 'data: ' + JSON.stringify(value) + '\n\n'
const task = { operation: 'write-1', task: 'task-a', slot: 'primary', direct: true, maxTokens: 512,
  messages: [{ role: 'user', content: '末班车' }] }
function splitArgs(text, count) {
  const pieces = []
  for (let index = 0; index < count; index++) {
    pieces.push(text.slice(Math.floor(text.length * index / count), Math.floor(text.length * (index + 1) / count)))
  }
  return pieces
}

function supplier() {
  const calls = []
  const waiting = []
  const encoder = new TextEncoder()
  function wake() {
    for (const entry of [...waiting]) {
      if (!calls[entry.index]) continue
      waiting.splice(waiting.indexOf(entry), 1)
      entry.resolve(calls[entry.index])
    }
  }
  function transport(url, options) {
    const signal = options.signal
    let controller
    let closed = false
    const stream = new ReadableStream({
      start(value) { controller = value },
      cancel() { closed = true },
    })
    const call = {
      url: url.href, options, body: JSON.parse(options.body), signal,
      push(text) {
        if (closed) throw new Error('supplier stream closed')
        controller.enqueue(encoder.encode(frame({ model: 'writer-v2', choices: [{ delta: { content: text } }] })))
      },
      usage(value) {
        if (closed) throw new Error('supplier stream closed')
        controller.enqueue(encoder.encode(frame({ choices: [], usage: value })))
      },
      raw(text) {
        if (closed) throw new Error('supplier stream closed')
        controller.enqueue(encoder.encode(text))
      },
      stop() {
        if (closed) throw new Error('supplier stream closed')
        controller.enqueue(encoder.encode(frame({ choices: [{ delta: {}, finish_reason: 'stop' }] })))
        controller.enqueue(encoder.encode('data: [DONE]\n\n'))
        closed = true
        controller.close()
      },
      finishToolCalls() {
        if (closed) throw new Error('supplier stream closed')
        controller.enqueue(encoder.encode(frame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })))
        controller.enqueue(encoder.encode('data: [DONE]\n\n'))
        closed = true
        controller.close()
      },
      drop() {
        closed = true
        controller.error(new Error('secret upstream drop'))
      },
      aborted: new Promise(resolve => {
        if (signal.aborted) resolve()
        else signal.addEventListener('abort', resolve, { once: true })
      }),
    }
    signal.addEventListener('abort', () => {
      if (closed) return
      closed = true
      controller.error(new Error('supplier aborted'))
    }, { once: true })
    calls.push(call)
    wake()
    return new Response(stream, { status: 200 })
  }
  return {
    calls, transport,
    waitCall(index = 0) {
      if (calls[index]) return Promise.resolve(calls[index])
      return new Promise(resolve => { waiting.push({ index, resolve }); wake() })
    },
  }
}

async function until(check, timeout = 2500) {
  const started = Date.now()
  for (;;) {
    if (await check()) return
    if (Date.now() - started > timeout) throw new Error('等待条件超时')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

async function withGateway(run, control = supplier(), options = {}) {
  const directory = createTempDirectory(root, 'gateway-')
  const file = join(directory, 'gateway.sqlite')
  const ledger = openLedger(file)
  let gateway
  let closing
  function close() {
    return closing ??= (async () => {
      try { await gateway?.close() } finally {
        ledger.close()
        removeTempDirectory(root, directory)
      }
    })()
  }
  try {
    const provider = options.provider ?? await openModels({ file: models, transport: control.transport })
    gateway = await startGateway({ ledger, provider })
    const credentialA = newDeviceCredential()
    const credentialB = newDeviceCredential()
    const clientA = openGatewayClient({ origin: gateway.origin, credential: credentialA })
    const clientB = openGatewayClient({ origin: gateway.origin, credential: credentialB })
    return await run({
      directory, file, ledger, gateway, provider, control, credentialA, credentialB, clientA, clientB, close,
    })
  } finally {
    await close()
  }
}

async function withLoopback(handler, run) {
  const server = createHttpServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  try {
    return await run(origin)
  } finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
}

function requestJsonBody(req) {
  return new Promise(resolve => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) }
      catch { resolve(null) }
    })
  })
}

function raw(origin, { method = 'POST', path = '/v1/credits', headers = {}, body, chunks, timeout = 5000 } = {}) {
  const url = new URL(origin)
  const payload = body === undefined ? undefined
    : Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))
  const has = name => Object.keys(headers).some(key => key.toLowerCase() === name)
  const all = {
    host: url.host,
    ...headers,
    ...(payload === undefined ? {} : { 'content-length': String(payload.length) }),
    ...((payload !== undefined || chunks !== undefined) && !has('content-type')
      ? { 'content-type': 'application/json' } : {}),
  }
  return new Promise((resolve, reject) => {
    let settled = false
    let timer
    const settle = (complete, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      complete(value)
    }
    const req = httpRequest({
      hostname: '127.0.0.1', port: Number(url.port), method, path, headers: all, agent: false,
    }, response => {
      const received = []
      response.on('data', chunk => received.push(chunk))
      response.on('end', () => settle(resolve, {
        status: response.statusCode, headers: response.headers,
        text: Buffer.concat(received).toString('utf8'),
      }))
      response.on('error', error => settle(reject, error))
    })
    timer = setTimeout(() => {
      const error = new Error('网关请求超时')
      settle(reject, error)
      req.destroy(error)
    }, timeout)
    req.on('error', error => settle(reject, error))
    if (chunks === undefined) {
      req.end(payload)
      return
    }
    for (const chunk of chunks) req.write(chunk)
    req.end()
  })
}

const auth = credential => ({ authorization: 'Bearer ' + credential })

test('J79 两名独立客户端竞兑同码只绑定一方，同一设备重复兑换不再增加', async () => {
  await withGateway(async ({ ledger, clientA, clientB }) => {
    const code = ledger.issue()
    const [first, second] = await Promise.allSettled([clientA.redeem(code), clientB.redeem(code)])
    assert.equal([first, second].filter(item => item.status === 'fulfilled').length, 1)
    const aWon = first.status === 'fulfilled'
    const winner = aWon ? clientA : clientB
    const loser = aWon ? clientB : clientA
    const record = aWon ? first.value : second.value
    assert.equal(record.added, 200_000_000)
    assert.equal(record.balance, 200_000_000)
    assert.equal(record.activated, true)
    assert.match((aWon ? second : first).reason.message, /另一台/)

    const repeated = await winner.redeem(code)
    assert.equal(repeated.added, 0)
    assert.equal(repeated.balance, 200_000_000)
    assert.equal(repeated.activated, true)
    const other = await loser.balance()
    assert.equal(other.activated, false)
    assert.equal(other.balance, 0)
    await assert.rejects(loser.redeem(code), /另一台/)
  })
})

test('J79 流式字先于结束，缓存计入用量，一次操作只扣一次，重连不重发也查不到他人任务', async () => {
  await withGateway(async ({ ledger, gateway, control, credentialA, clientA, clientB }) => {
    await clientA.redeem(ledger.issue())
    await clientB.redeem(ledger.issue())
    const order = []
    const first = Promise.withResolvers()
    let settled = false
    const writing = clientA.write(task, text => {
      order.push(text)
      first.resolve()
    })
    writing.then(() => { settled = true }, () => { settled = true })
    const call = await control.waitCall(0)
    assert.equal(call.url, 'https://first.invalid/v1/chat/completions')
    assert.equal(call.options.redirect, 'error')
    assert.equal(call.options.headers.Authorization, 'Bearer sample-first')
    assert.equal(call.body.model, 'writer')

    call.push('第一段')
    await first.promise
    assert.deepEqual(order, ['第一段'])
    assert.equal(settled, false)
    const mid = await clientA.balance()
    assert.equal(mid.pending, 'running')
    assert.equal(mid.balance, 200_000_000)

    call.push('第二段')
    call.usage({
      prompt_tokens: 1_000_000, completion_tokens: 100_000, total_tokens: 1_100_000,
      prompt_tokens_details: { cached_tokens: 800_000 },
    })
    call.stop()
    const result = await writing
    order.push('receipt')
    assert.deepEqual(order, ['第一段', '第二段', 'receipt'])
    assert.deepEqual(result, {
      status: 'written', slot: 'primary', requested: 'writer', reported: 'writer-v2',
      usage: { input: 1_000_000, output: 100_000 },
    })

    const balance = await clientA.balance()
    assert.equal(balance.balance, 198_900_000)
    assert.equal(balance.pending, undefined)
    assert.equal(balance.last[0].state, 'settled')
    assert.equal(balance.last[0].model, 'writer-v2')
    assert.deepEqual({ ...await clientA.taskUsage('task-a') }, { tokens: 1_100_000, paid: 1_100_000, pending: 0 })
    assert.equal(control.calls.length, 1)

    const duplicate = await clientA.write(task, () => assert.fail('重复操作不得再次输出'))
    assert.deepEqual(duplicate, { status: 'locked', notSent: true })
    const reconnected = openGatewayClient({ origin: gateway.origin, credential: credentialA })
    const replay = await reconnected.write(task, () => assert.fail('重连不得重发旧操作'))
    assert.deepEqual(replay, { status: 'locked', notSent: true })
    assert.equal(control.calls.length, 1)
    assert.equal((await clientA.balance()).balance, 198_900_000)

    assert.deepEqual({ ...await clientB.taskUsage('task-a') }, { tokens: 0, paid: 0, pending: 0 })
    const other = await clientB.balance()
    assert.equal(other.balance, 200_000_000)
    assert.deepEqual(other.last, [])
    await assert.rejects(clientB.write(task, () => assert.fail('不得冒用他人调用编号')), /调用归属冲突/)
    assert.equal(control.calls.length, 1)
  })
})

test('J79 供应商断流记为待核，不按零扣费，不自动重发', async () => {
  await withGateway(async ({ ledger, gateway, control, credentialA, clientA }) => {
    await clientA.redeem(ledger.issue())
    let text = ''
    const writing = clientA.write({ ...task, operation: 'lost-1', task: 'task-lost' }, delta => { text += delta })
    const call = await control.waitCall(0)
    call.push('半句')
    await until(() => text === '半句')
    call.drop()
    const result = await writing
    assert.equal(text, '半句')
    assert.equal(result.status, 'interrupted')
    assert.equal(result.usage, null)
    assert.equal(control.calls.length, 1)
    assert.doesNotMatch(JSON.stringify(result), /secret|sample-first|first\.invalid/)

    const status = await clientA.balance()
    assert.equal(status.balance, 200_000_000)
    assert.equal(status.pending, 'unknown')
    assert.equal(status.last[0].state, 'unknown')
    assert.deepEqual({ ...await clientA.taskUsage('task-lost') }, { tokens: 0, paid: 0, pending: 1 })

    const reconnected = openGatewayClient({ origin: gateway.origin, credential: credentialA })
    assert.deepEqual(await reconnected.write({ ...task, operation: 'lost-1', task: 'task-lost' }, () => {}),
      { status: 'locked', notSent: true })
    assert.deepEqual(await clientA.write({ ...task, operation: 'next-1', task: 'task-lost' }, () => {}),
      { status: 'locked', notSent: true })
    assert.equal(control.calls.length, 1)
    const after = await clientA.balance()
    assert.equal(after.balance, 200_000_000)
    assert.equal(after.pending, 'unknown')
  })
})

test('J79 客户端中途断开不当作零用量，重连旧号和新号都不再发送', async () => {
  await withGateway(async ({ ledger, control, clientA }) => {
    await clientA.redeem(ledger.issue())
    const abort = new AbortController()
    let text = ''
    const writing = clientA.write({ ...task, operation: 'stopped-1', task: 'task-stopped', signal: abort.signal }, delta => {
      text += delta
      abort.abort()
    })
    const call = await control.waitCall(0)
    call.push('开头')
    const result = await writing
    assert.equal(text, '开头')
    assert.equal(result.status, 'stopped')
    await call.aborted
    await until(async () => (await clientA.balance()).pending === 'unknown')
    const status = await clientA.balance()
    assert.equal(status.balance, 200_000_000)
    assert.equal(status.pending, 'unknown')
    assert.equal(control.calls.length, 1)

    assert.deepEqual(await clientA.write({ ...task, operation: 'stopped-1', task: 'task-stopped' }, () => {}),
      { status: 'locked', notSent: true })
    assert.deepEqual(await clientA.write({ ...task, operation: 'again-1', task: 'task-stopped' }, () => {}),
      { status: 'locked', notSent: true })
    assert.equal(control.calls.length, 1)
  })
})

test('J79 拒绝越权字段和端点注入，敏感信息不进入响应、日志或账本', async () => {
  await withGateway(async ({ directory, file, ledger, gateway, control, credentialA, credentialB }) => {
    const code = ledger.issue()
    const origin = gateway.origin
    const bad = 'secret-bad-token'
    assert.equal((await raw(origin, { path: '/v1/write', headers: { authorization: 'Bearer ' + bad },
      body: { ...task, episodeDraft: true } })).status, 401)
    const responses = []
    const logs = []
    const saved = { log: console.log, warn: console.warn, error: console.error, info: console.info, debug: console.debug }
    for (const key of Object.keys(saved)) console[key] = (...args) => logs.push(args.map(String).join(' '))
    try {
      const send = async options => {
        const response = await raw(origin, options)
        responses.push(response.text)
        return response
      }
      assert.equal((await send({ body: {} })).status, 401)
      assert.equal((await send({ headers: { authorization: 'Bearer ' + bad }, body: {} })).status, 401)
      assert.equal((await send({ headers: { ...auth(credentialA), host: 'evil.invalid' }, body: {} })).status, 403)
      assert.equal((await send({ headers: { ...auth(credentialA), origin: origin }, body: {} })).status, 403)
      assert.equal((await send({ headers: auth(credentialA), path: '/v1/admin', body: {} })).status, 404)
      assert.equal((await send({ headers: auth(credentialA), path: '/v1/credits?owner=x', body: {} })).status, 404)
      const get = await send({ method: 'GET', headers: auth(credentialA), body: undefined })
      assert.equal(get.status, 405)
      assert.equal(get.headers.allow, 'POST')
      const options = await send({ method: 'OPTIONS', headers: { ...auth(credentialA), origin }, body: {} })
      assert.equal(options.status, 405)
      assert.equal(options.headers['access-control-allow-origin'], undefined)
      assert.equal((await send({ headers: { ...auth(credentialA), 'content-type': 'text/plain' }, body: '{}' })).status, 415)
      assert.equal((await send({ headers: auth(credentialA), body: '{' })).status, 400)
      assert.equal((await send({ headers: auth(credentialA), body: '[]' })).status, 400)

      for (const body of [
        { voucher: code, owner: credentialB, balance: 999_999_999 },
        { voucher: code, keyPath: '/secret/key', baseUrl: 'https://evil.invalid' },
      ]) {
        assert.equal((await send({ headers: auth(credentialA), body })).status, 400)
      }
      assert.equal((await send({
        headers: auth(credentialA), path: '/v1/usage', body: { task: 'task-a', owner: credentialB },
      })).status, 400)
      assert.equal((await send({
        headers: auth(credentialA), path: '/v1/usage', body: { task: '../secret' },
      })).status, 400)
      for (const body of [
        { ...task, keyPath: '/secret/key', baseUrl: 'https://evil.invalid', usage: { input: 1 }, balance: 1, owner: credentialB },
        { ...task, slot: 'https://evil.invalid' },
        { ...task, maxTokens: 0 },
        { ...task, messages: [{ role: 'user', content: '正文', path: '/secret/key' }] },
        { ...task, operation: '../secret' },
        { ...task, episodeDraft: 'true' },
        { ...task, episodeDraft: 1 },
        { ...task, episodeDraft: { type: 'function', name: 'draft_episode' } },
        { ...task, episodeDraft: true, tools: [{}] },
        { ...task, episodeDraft: true, tool_choice: 'required' },
        { ...task, episodeDraft: true, functions: [] },
      ]) {
        assert.equal((await send({ headers: auth(credentialA), path: '/v1/write', body })).status, 400)
      }
      const malformedVoucher = await send({ headers: auth(credentialA), body: { voucher: 'not-a-code' } })
      assert.equal(malformedVoucher.status, 409)
      assert.equal(JSON.parse(malformedVoucher.text).message, '请核对兑换码。')
      const missingVoucher = await send({ headers: auth(credentialA), body: { voucher: 'f'.repeat(32) } })
      assert.equal(missingVoucher.status, 409)
      assert.equal(JSON.parse(missingVoucher.text).message, '没有找到这个兑换码。')
      assert.equal(control.calls.length, 0)

      const ok = await send({ headers: auth(credentialA), body: { voucher: code } })
      assert.equal(ok.status, 200)
      const account = JSON.parse(ok.text)
      assert.equal(account.added, 200_000_000)
      assert.equal(account.balance, 200_000_000)
    } finally {
      Object.assign(console, saved)
    }
    assert.deepEqual(logs, [])
    const responseText = responses.join('\n')
    const ownerA = createHash('sha256').update(Buffer.from(credentialA, 'hex')).digest('hex')
    for (const secret of [credentialA, credentialB, ownerA, code, bad, 'sample-first', 'first.invalid',
      '/secret/key', 'https://evil.invalid', '../secret']) {
      assert.equal(responseText.includes(secret), false, secret)
    }
    for (const path of [file, file + '-wal']) {
      if (!existsSync(path)) continue
      assert.equal(readFileSync(path).includes(Buffer.from(credentialA)), false)
      assert.equal(readFileSync(path).includes(Buffer.from(credentialB)), false)
    }
    assert.equal(control.calls.length, 0)
  })
})

test('J79 超长请求：声明超限直接拒绝，未声明分块读数仍核对限额，模型调用与核销为零', async () => {
  await withGateway(async ({ file, ledger, gateway, control, credentialA }) => {
    const code = ledger.issue()
    const origin = gateway.origin
    const logs = []
    const saved = { log: console.log, warn: console.warn, error: console.error, info: console.info, debug: console.debug }
    for (const key of Object.keys(saved)) console[key] = (...args) => logs.push(args.map(String).join(' '))
    try {
      const declaredSmall = await raw(origin, {
        headers: {
          ...auth(credentialA), 'content-type': 'application/json', 'content-length': String(4096 + 1),
        },
      })
      assert.equal(declaredSmall.status, 413)
      assert.deepEqual(JSON.parse(declaredSmall.text), { message: '请求内容过大。' })
      const declaredLarge = await raw(origin, {
        path: '/v1/write',
        headers: {
          ...auth(credentialA), 'content-type': 'application/json',
          'content-length': String(4 * 1024 * 1024 + 1),
        },
      })
      assert.equal(declaredLarge.status, 413)
      assert.deepEqual(JSON.parse(declaredLarge.text), { message: '请求内容过大。' })

      const payload = Buffer.from(' '.repeat(5000) + JSON.stringify({ voucher: code }))
      const chunks = []
      for (let offset = 0; offset < payload.length; offset += 1024) chunks.push(payload.subarray(offset, offset + 1024))
      const streamed = await raw(origin, {
        headers: { ...auth(credentialA), 'transfer-encoding': 'chunked' },
        chunks,
      })
      assert.equal(streamed.status, 413)
      assert.deepEqual(JSON.parse(streamed.text), { message: '请求内容过大。' })
      assert.equal(streamed.text.includes(code), false)
      assert.equal(control.calls.length, 0)

      const small = await raw(origin, { headers: auth(credentialA), body: { voucher: code } })
      assert.equal(small.status, 200)
      assert.equal(JSON.parse(small.text).added, 200_000_000)
      assert.equal(control.calls.length, 0)
    } finally {
      Object.assign(console, saved)
    }
    assert.deepEqual(logs, [])
    for (const path of [file, file + '-wal']) {
      if (!existsSync(path)) continue
      assert.equal(readFileSync(path).includes(Buffer.from(credentialA)), false)
      assert.equal(readFileSync(path).includes(Buffer.from(code)), false)
    }
  })
})

test('J79 同一 32 字节合成凭据沿用既有设备归属，旧 bindDevice 与新客户端互通且兑换只加一次', async () => {
  await withGateway(async ({ ledger, gateway, provider, control, credentialA, clientA }) => {
    const owner = createHash('sha256').update(Buffer.from(credentialA, 'hex')).digest('hex')
    const legacy = bindDevice(ledger, owner, provider)
    const firstCode = ledger.issue()
    const viaGateway = await clientA.redeem(firstCode)
    assert.equal(viaGateway.added, 200_000_000)
    assert.equal(legacy.balance().activated, true)
    assert.equal(legacy.balance().balance, 200_000_000)
    const secondCode = ledger.issue()
    const viaLegacy = legacy.redeem(secondCode)
    assert.equal(viaLegacy.added, 200_000_000)
    assert.equal(viaLegacy.balance, 400_000_000)
    const repeated = await clientA.redeem(secondCode)
    assert.equal(repeated.added, 0)
    assert.equal(repeated.balance, 400_000_000)
    assert.equal(legacy.balance().balance, 400_000_000)

    const digestAsCredential = openGatewayClient({ origin: gateway.origin, credential: owner })
    const stranger = await digestAsCredential.balance()
    assert.equal(stranger.activated, false)
    assert.equal(stranger.balance, 0)

    const writing = clientA.write({ ...task, operation: 'compat-1', task: 'task-compat' }, () => {})
    const call = await control.waitCall(0)
    call.push('正文')
    call.usage({ prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200 })
    call.stop()
    assert.equal((await writing).status, 'written')
    const oldUsage = legacy.taskUsage('task-compat')
    assert.deepEqual({ ...oldUsage }, { tokens: 1200, paid: 1200, pending: 0 })
    assert.deepEqual(await clientA.taskUsage('task-compat'), { ...oldUsage })
    assert.equal(legacy.balance().balance, 399_998_800)
    const replay = await legacy.write({ ...task, operation: 'compat-1', task: 'task-compat' }, () => {
      assert.fail('旧入口不得重发已经结算的调用')
    })
    assert.deepEqual(replay, { status: 'locked', notSent: true })
  })
})

test('J79 供应商异常与额外字段不透传，网关只回确定业务错误', async () => {
  await withGateway(async ({ ledger, gateway, credentialA, credentialB, clientA, clientB }) => {
    await clientA.redeem(ledger.issue())
    const logs = []
    const saved = { log: console.log, error: console.error, warn: console.warn }
    for (const key of Object.keys(saved)) console[key] = (...args) => logs.push(args.map(String).join(' '))
    try {
      await assert.rejects(clientA.write({ ...task, operation: 'supplier-boom' }, () => {
        assert.fail('异常供应商不得输出正文')
      }), error => {
        assert.equal(String(error.message).includes('SUPPLIER_SECRET_MARKER'), false)
        assert.doesNotMatch(String(error.message), /原文|keyPath|\/secret\/key/)
        return true
      })
      const after = await clientA.balance()
      assert.equal(after.balance, 200_000_000)
      assert.equal(after.pending, 'unknown')

      await clientB.redeem(ledger.issue())
      const response = await raw(gateway.origin, {
        path: '/v1/write',
        headers: auth(credentialB),
        body: { ...task, operation: 'supplier-clean', task: 'task-clean' },
      })
      assert.equal(response.status, 200)
      assert.doesNotMatch(response.text, /SUPPLIER_SECRET_MARKER|原文|keyPath|\/secret\/key/)
      assert.match(response.text, /event: receipt/)
    } finally {
      Object.assign(console, saved)
    }
    assert.deepEqual(logs, [])
  }, supplier(), {
    provider: async (request, onText) => {
      if (request.operation === 'supplier-boom') throw new RangeError('SUPPLIER_SECRET_MARKER 原文标记')
      await onText('正文')
      return {
        status: 'written', slot: 'primary', requested: 'writer', reported: 'writer-v2',
        usage: { input: 10, output: 5 }, text: 'SUPPLIER_SECRET_MARKER 原文标记', keyPath: '/secret/key',
      }
    },
  })
})

test('J79 客户端严格校验余额、任务用量与写作回执，拒绝空响应与无正文成功', async () => {
  const credential = newDeviceCredential()
  const hits = []
  await withLoopback((req, res) => {
    hits.push(req.url)
    req.resume()
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end('{}')
  }, async origin => {
    const client = openGatewayClient({ origin, credential, timeouts: { request: 200, write: 200 } })
    await assert.rejects(client.balance(), /网关响应无效/)
    await assert.rejects(client.redeem('a'.repeat(32)), /网关响应无效/)
    await assert.rejects(client.taskUsage('task-a'), /网关响应无效/)
  })
  assert.deepEqual(hits, ['/v1/credits', '/v1/credits', '/v1/usage'])

  for (const payload of [
    '{}',
    JSON.stringify({ activated: true, balance: -1, last: [] }),
    JSON.stringify({ activated: true, balance: 100 }),
    JSON.stringify({ activated: true, balance: 100, last: [], extra: true }),
  ]) {
    await withLoopback((req, res) => {
      req.resume()
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(payload)
    }, async origin => {
      const client = openGatewayClient({ origin, credential, timeouts: { request: 200, write: 200 } })
      await assert.rejects(client.balance(), /网关响应无效/)
    })
  }

  const writeHits = []
  const delta = text => `event: delta\ndata: ${JSON.stringify({ text })}\n\n`
  const receipt = value => `event: receipt\ndata: ${JSON.stringify(value)}\n\n`
  const validReceipt = { status: 'written', slot: 'primary', requested: 'writer', reported: 'writer-v2',
    usage: { input: 5, output: 2 } }
  const proposedReceipt = { status: 'proposed', slot: 'primary', requested: 'writer', reported: 'writer-v2',
    usage: { input: 5, output: 2 }, proposal: { episode: 1, destination: 'sample' } }
  const scripts = new Map([
    ['only-status', receipt({ status: 'written' })],
    ['written-without-text', receipt(validReceipt)],
    ['missing-usage', delta('字') + receipt({ status: 'written', slot: 'primary', requested: 'writer', reported: 'writer-v2' })],
    ['bad-usage', delta('字') + receipt({ ...validReceipt, usage: { input: 5 } })],
    ['whitespace-text', delta('   ') + receipt(validReceipt)],
    ['extra-field', delta('字') + receipt({ ...validReceipt, text: '秘密原文' })],
    ['valid', delta('字') + receipt(validReceipt)],
    ['proposed-valid', receipt(proposedReceipt)],
    ['proposed-with-text', delta('聊') + receipt(proposedReceipt)],
    ['proposed-unrequested', receipt(proposedReceipt)],
    ['proposed-no-proposal', receipt({ status: 'proposed', slot: 'primary', requested: 'writer',
      reported: 'writer-v2', usage: { input: 5, output: 2 } })],
    ['proposed-no-usage', receipt({ ...proposedReceipt, usage: null })],
    ['proposed-bad-destination', receipt({ ...proposedReceipt, proposal: { episode: 1, destination: 'draft' } })],
    ['proposed-extra-property', receipt({ ...proposedReceipt, proposal: { episode: 1, destination: 'sample', season: 1 } })],
    ['proposed-episode-zero', receipt({ ...proposedReceipt, proposal: { episode: 0, destination: 'sample' } })],
    ['proposed-episode-over', receipt({ ...proposedReceipt, proposal: { episode: 4294967296, destination: 'sample' } })],
    ['proposed-episode-string', receipt({ ...proposedReceipt, proposal: { episode: '1', destination: 'sample' } })],
    ['proposed-extra-field', receipt({ ...proposedReceipt, text: '秘密原文' })],
    ['written-with-proposal', delta('字') + receipt({ ...validReceipt, proposal: { episode: 1, destination: 'sample' } })],
    ['incomplete-with-proposal', receipt({ status: 'incomplete', slot: 'primary', requested: 'writer',
      reported: 'writer-v2', usage: null, proposal: { episode: 1, destination: 'sample' } })],
  ])
  await withLoopback(async (req, res) => {
    const body = await requestJsonBody(req)
    writeHits.push(body.operation)
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
    res.end(scripts.get(body.operation))
  }, async origin => {
    const client = openGatewayClient({ origin, credential, timeouts: { request: 200, write: 200 } })
    for (const [operation, expected, requested] of [
      ['only-status', 'interrupted', false],
      ['written-without-text', 'interrupted', false],
      ['missing-usage', 'interrupted', false],
      ['bad-usage', 'interrupted', false],
      ['whitespace-text', 'interrupted', false],
      ['extra-field', 'interrupted', false],
      ['valid', 'written', false],
      ['proposed-valid', 'proposed', true],
      ['proposed-with-text', 'proposed', true],
      ['proposed-unrequested', 'interrupted', false],
      ['proposed-no-proposal', 'interrupted', true],
      ['proposed-no-usage', 'interrupted', true],
      ['proposed-bad-destination', 'interrupted', true],
      ['proposed-extra-property', 'interrupted', true],
      ['proposed-episode-zero', 'interrupted', true],
      ['proposed-episode-over', 'interrupted', true],
      ['proposed-episode-string', 'interrupted', true],
      ['proposed-extra-field', 'interrupted', true],
      ['written-with-proposal', 'interrupted', false],
      ['incomplete-with-proposal', 'interrupted', false],
    ]) {
      let text = ''
      const result = await client.write({ ...task, operation, ...(requested ? { episodeDraft: true } : {}) },
        chunk => { text += chunk })
      assert.equal(result.status, expected, operation)
      if (operation === 'valid') {
        assert.equal(text, '字')
        assert.deepEqual(result, validReceipt)
      }
      if (operation === 'proposed-valid') {
        assert.equal(text, '')
        assert.deepEqual(result, proposedReceipt)
      }
      if (operation === 'proposed-with-text') {
        assert.equal(text, '聊')
        assert.deepEqual(result, proposedReceipt)
      }
      if (operation === 'proposed-unrequested') {
        assert.equal(text, '')
        assert.equal(Object.hasOwn(result, 'proposal'), false)
      }
    }
  })
  assert.deepEqual(writeHits, [
    'only-status', 'written-without-text', 'missing-usage', 'bad-usage',
    'whitespace-text', 'extra-field', 'valid',
    'proposed-valid', 'proposed-with-text', 'proposed-unrequested', 'proposed-no-proposal', 'proposed-no-usage',
    'proposed-bad-destination', 'proposed-extra-property', 'proposed-episode-zero',
    'proposed-episode-over', 'proposed-episode-string', 'proposed-extra-field',
    'written-with-proposal', 'incomplete-with-proposal',
  ])
})

test('J127 工具分片经回环 HTTP 与客户端交回提议和一次真实用量，重复操作不重发不多扣', async () => {
  await withGateway(async ({ ledger, gateway, control, credentialA, clientA }) => {
    await clientA.redeem(ledger.issue())
    const args = JSON.stringify({ episode: 1, destination: 'paper' })
    const pieces = splitArgs(args, 14)
    const request = { ...task, operation: 'proposal-1', task: 'task-proposal', episodeDraft: true }
    const deltas = []
    const writing = clientA.write(request, text => deltas.push(text))
    const call = await control.waitCall(0)
    assert.equal(call.body.tools.length, 1)
    assert.equal(call.body.tools[0].type, 'function')
    assert.equal(call.body.tools[0].function.name, 'draft_episode')
    assert.deepEqual(call.body.tools[0].function.parameters.required, ['episode', 'destination'])
    assert.deepEqual(call.body.tools[0].function.parameters.properties.destination.enum, ['sample', 'paper'])
    assert.equal(Object.hasOwn(call.body, 'tool_choice'), false)
    call.raw(frame({ model: 'writer-v2', choices: [{ delta: { role: 'assistant', content: null,
      tool_calls: [{ index: 0, id: 'call_0', type: 'function', function: { name: 'draft_episode', arguments: '' } }],
    } }] }))
    for (const piece of pieces) {
      call.raw(frame({ choices: [{ delta: {
        tool_calls: [{ index: 0, function: { arguments: piece } }],
      } }] }))
    }
    const usage = { prompt_tokens: 467, completion_tokens: 57, total_tokens: 524 }
    call.usage(usage)
    call.usage(usage)
    call.finishToolCalls()
    const result = await writing
    assert.deepEqual(deltas, [])
    assert.deepEqual(result, { status: 'proposed', slot: 'primary', requested: 'writer',
      reported: 'writer-v2', usage: { input: 467, output: 57 },
      proposal: { episode: 1, destination: 'paper' } })
    const after = await clientA.balance()
    assert.equal(after.balance, 200_000_000 - 524)
    assert.equal(after.pending, undefined)
    assert.equal(after.last[0].state, 'settled')
    assert.equal(after.last[0].model, 'writer-v2')
    assert.deepEqual({ ...await clientA.taskUsage('task-proposal') }, { tokens: 524, paid: 524, pending: 0 })
    const duplicate = await clientA.write(request, () => assert.fail('重复操作不得再次输出'))
    assert.deepEqual(duplicate, { status: 'locked', notSent: true })
    const reconnected = openGatewayClient({ origin: gateway.origin, credential: credentialA })
    assert.deepEqual(await reconnected.write(request, () => assert.fail('重连不得重发旧操作')),
      { status: 'locked', notSent: true })
    assert.equal(control.calls.length, 1)
    assert.equal((await clientA.balance()).balance, 200_000_000 - 524)
  })
})

test('J127 普通请求不声明工具，文字与工具同在时文字仍是聊天增量且不冒充成稿', async () => {
  await withGateway(async ({ ledger, control, clientA }) => {
    await clientA.redeem(ledger.issue())
    const plainText = []
    const plain = clientA.write({ ...task, operation: 'plain-1', task: 'task-plain' }, text => plainText.push(text))
    const plainCall = await control.waitCall(0)
    assert.deepEqual(Object.keys(plainCall.body),
      ['model', 'messages', 'max_tokens', 'stream', 'stream_options', 'thinking'])
    assert.equal(Object.hasOwn(plainCall.body, 'tools'), false)
    plainCall.push('普通聊天')
    plainCall.usage({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
    plainCall.stop()
    const plainResult = await plain
    assert.equal(plainResult.status, 'written')
    assert.equal(Object.hasOwn(plainResult, 'proposal'), false)
    assert.deepEqual(plainText, ['普通聊天'])
    assert.equal((await clientA.balance()).balance, 200_000_000 - 15)

    const mixedText = []
    const mixed = clientA.write({ ...task, operation: 'mixed-1', task: 'task-mixed', episodeDraft: true },
      text => mixedText.push(text))
    const call = await control.waitCall(1)
    call.push('先聊两句')
    const args = JSON.stringify({ episode: 2, destination: 'sample' })
    call.raw(frame({ model: 'writer-v2', choices: [{ delta: { role: 'assistant', content: null,
      tool_calls: [{ index: 0, id: 'call_0', type: 'function', function: { name: 'draft_episode', arguments: '' } }],
    } }] }))
    for (const piece of splitArgs(args, 3)) call.raw(frame({ choices: [{ delta: {
      tool_calls: [{ index: 0, function: { arguments: piece } }],
    } }] }))
    call.push('再聊一句')
    call.usage({ prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 })
    call.finishToolCalls()
    const result = await mixed
    assert.deepEqual(mixedText, ['先聊两句', '再聊一句'])
    assert.equal(result.status, 'proposed')
    assert.deepEqual(result.proposal, { episode: 2, destination: 'sample' })
    assert.equal(result.usage.input, 100)
    assert.equal(JSON.stringify(result).includes('先聊两句'), false)
    assert.equal((await clientA.balance()).balance, 200_000_000 - 15 - 120)
    assert.equal(control.calls.length, 2)
  })
})

test('J127 无效工具参数与缺用量不交提议，缺用量仍记待核且不重发', async () => {
  await withGateway(async ({ ledger, control, clientA }) => {
    await clientA.redeem(ledger.issue())
    const invalidRequest = { ...task, operation: 'invalid-tool-1', task: 'task-invalid-tool', episodeDraft: true }
    const invalid = clientA.write(invalidRequest, () => assert.fail('工具参数不得成为正文'))
    const firstCall = await control.waitCall(0)
    firstCall.raw(frame({ model: 'writer-v2', choices: [{ delta: { role: 'assistant', content: null,
      tool_calls: [{ index: 0, id: 'call_0', type: 'function', function: {
        name: 'draft_episode', arguments: JSON.stringify({ episode: 1, destination: 'draft' }),
      } }],
    } }] }))
    firstCall.usage({ prompt_tokens: 30, completion_tokens: 10, total_tokens: 40 })
    firstCall.finishToolCalls()
    const invalidResult = await invalid
    assert.deepEqual(invalidResult, { status: 'incomplete', slot: 'primary', requested: 'writer',
      reported: 'writer-v2', usage: { input: 30, output: 10 } })
    assert.equal((await clientA.balance()).balance, 200_000_000 - 40)

    const missingRequest = { ...task, operation: 'no-usage-1', task: 'task-no-usage', episodeDraft: true }
    const missing = clientA.write(missingRequest, () => assert.fail('工具参数不得成为正文'))
    const secondCall = await control.waitCall(1)
    secondCall.raw(frame({ model: 'writer-v2', choices: [{ delta: { role: 'assistant', content: null,
      tool_calls: [{ index: 0, id: 'call_0', type: 'function', function: {
        name: 'draft_episode', arguments: JSON.stringify({ episode: 1, destination: 'paper' }),
      } }],
    } }] }))
    secondCall.finishToolCalls()
    const missingResult = await missing
    assert.deepEqual(missingResult, { status: 'incomplete', slot: 'primary', requested: 'writer',
      reported: 'writer-v2', usage: null })
    const status = await clientA.balance()
    assert.equal(status.balance, 200_000_000 - 40)
    assert.equal(status.pending, 'unknown')
    assert.equal(status.last[0].state, 'unknown')
    assert.deepEqual({ ...await clientA.taskUsage('task-no-usage') }, { tokens: 0, paid: 0, pending: 1 })
    assert.deepEqual(await clientA.write(missingRequest, () => assert.fail('重复操作不得重发')),
      { status: 'locked', notSent: true })
    assert.deepEqual(await clientA.write({ ...missingRequest, operation: 'after-unknown-1' }, () =>
      assert.fail('未知账期间不得再发调用')), { status: 'locked', notSent: true })
    assert.equal(control.calls.length, 2)
    assert.equal((await clientA.balance()).balance, 200_000_000 - 40)
  })
})

test('J127 未声明工具、越界序号和坏参数都不交提议，仍把后续真实尾包用量结清', async () => {
  await withGateway(async ({ ledger, control, clientA }) => {
    await clientA.redeem(ledger.issue())
    const usage524 = { prompt_tokens: 467, completion_tokens: 57, total_tokens: 524 }
    const args = JSON.stringify({ episode: 1, destination: 'paper' })
    const pieces = splitArgs(args, 14)

    const undeclaredText = []
    const undeclared = clientA.write({ ...task, operation: 'undeclared-1', task: 'task-undeclared' },
      text => undeclaredText.push(text))
    const first = await control.waitCall(0)
    first.raw(frame({ model: 'writer-v2', choices: [{ delta: { role: 'assistant', content: null,
      tool_calls: [{ index: 0, id: 'call_0', type: 'function', function: { name: 'draft_episode', arguments: '' } }],
    } }] }))
    for (const piece of pieces) first.raw(frame({ choices: [{ delta: {
      tool_calls: [{ index: 0, function: { arguments: piece } }],
    } }] }))
    first.usage(usage524)
    first.finishToolCalls()
    const firstResult = await undeclared
    assert.deepEqual(undeclaredText, [])
    assert.equal(firstResult.status, 'incomplete')
    assert.equal(Object.hasOwn(firstResult, 'proposal'), false)
    assert.deepEqual(firstResult.usage, { input: 467, output: 57 })

    const indexed = clientA.write({ ...task, operation: 'index4-1', task: 'task-index4', episodeDraft: true },
      () => assert.fail('工具参数不得成为正文'))
    const second = await control.waitCall(1)
    second.raw(frame({ model: 'writer-v2', choices: [{ delta: { role: 'assistant', content: null,
      tool_calls: [{ index: 4, id: 'call_4', type: 'function', function: { name: 'draft_episode', arguments: '' } }],
    } }] }))
    second.raw(frame({ choices: [{ delta: {
      tool_calls: [{ index: 4, function: { arguments: args } }],
    } }] }))
    second.usage(usage524)
    second.finishToolCalls()
    const secondResult = await indexed
    assert.equal(secondResult.status, 'incomplete')
    assert.equal(Object.hasOwn(secondResult, 'proposal'), false)
    assert.deepEqual(secondResult.usage, { input: 467, output: 57 })

    const numeric = clientA.write({ ...task, operation: 'numeric-1', task: 'task-numeric', episodeDraft: true },
      () => assert.fail('工具参数不得成为正文'))
    const third = await control.waitCall(2)
    third.raw(frame({ model: 'writer-v2', choices: [{ delta: { role: 'assistant', content: null,
      tool_calls: [{ index: 0, id: 'call_0', type: 'function', function: { name: 'draft_episode', arguments: '' } }],
    } }] }))
    third.raw(frame({ choices: [{ delta: {
      tool_calls: [{ index: 0, function: { arguments: 12 } }],
    } }] }))
    third.raw(frame({ choices: [{ delta: {
      tool_calls: [{ index: 0, function: { arguments: args } }],
    } }] }))
    third.usage(usage524)
    third.finishToolCalls()
    const thirdResult = await numeric
    assert.equal(thirdResult.status, 'incomplete')
    assert.equal(Object.hasOwn(thirdResult, 'proposal'), false)
    assert.deepEqual(thirdResult.usage, { input: 467, output: 57 })

    const brokenArgs = clientA.write({ ...task, operation: 'broken-args-1', task: 'task-broken-args', episodeDraft: true },
      () => assert.fail('工具参数不得成为正文'))
    const fourth = await control.waitCall(3)
    fourth.raw(frame({ model: 'writer-v2', choices: [{ delta: { role: 'assistant', content: null,
      tool_calls: [{ index: 0, id: 'call_0', type: 'function', function: { name: 'draft_episode', arguments: '' } }],
    } }] }))
    fourth.raw(frame({ choices: [{ delta: {
      tool_calls: [{ index: 0, function: { arguments: '{"episode":1' } }],
    } }] }))
    fourth.usage(usage524)
    fourth.finishToolCalls()
    const fourthResult = await brokenArgs
    assert.equal(fourthResult.status, 'interrupted')
    assert.equal(Object.hasOwn(fourthResult, 'proposal'), false)
    assert.deepEqual(fourthResult.usage, { input: 467, output: 57 })

    const after = await clientA.balance()
    assert.equal(after.balance, 200_000_000 - 524 * 4)
    assert.equal(after.pending, undefined)
    assert.equal(after.last[0].state, 'settled')
    for (const taskId of ['task-undeclared', 'task-index4', 'task-numeric', 'task-broken-args']) {
      assert.deepEqual({ ...await clientA.taskUsage(taskId) }, { tokens: 524, paid: 524, pending: 0 })
    }
    assert.equal(control.calls.length, 4)
  })
})

test('J79 调用端对无响应有限等待并可停止，不自动重试', async () => {
  const credential = newDeviceCredential()
  const hits = []
  await withLoopback((req, res) => {
    hits.push(req.url)
    req.resume()
  }, async origin => {
    const client = openGatewayClient({ origin, credential, timeouts: { request: 25, write: 35 } })
    const started = performance.now()
    await assert.rejects(client.balance(), /网关请求超时/)
    assert.ok(performance.now() - started < 1000)
    assert.deepEqual(hits, ['/v1/credits'])
    const result = await client.write({ ...task, operation: 'hung-write' }, () => {
      assert.fail('不可产生成功增量')
    })
    assert.equal(result.status, 'timeout')
    assert.deepEqual(hits, ['/v1/credits', '/v1/write'])
  })
  const stalledHits = []
  await withLoopback((req, res) => {
    stalledHits.push(req.url)
    req.resume()
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
    res.write('event: delta\ndata: {"text":"半句"}\n\n')
  }, async origin => {
    const client = openGatewayClient({ origin, credential, timeouts: { request: 1000, write: 35 } })
    let text = ''
    const result = await client.write({ ...task, operation: 'stalled-write' }, chunk => { text += chunk })
    assert.equal(text, '半句')
    assert.equal(result.status, 'timeout')
    assert.deepEqual(stalledHits, ['/v1/write'])
  })
  const stoppedHits = []
  await withLoopback((req, res) => {
    stoppedHits.push(req.url)
    req.resume()
  }, async origin => {
    const abort = new AbortController()
    const client = openGatewayClient({ origin, credential, timeouts: { request: 1000, write: 1000 } })
    const writing = client.write({ ...task, operation: 'stopped-remote', signal: abort.signal }, () => {
      assert.fail('没有增量不应输出')
    })
    await until(() => stoppedHits.length === 1)
    abort.abort()
    const result = await writing
    assert.equal(result.status, 'stopped')
    assert.deepEqual(stoppedHits, ['/v1/write'])
  })
})

test('J79 调用端只接受回环地址且不跟随重定向，网关停下后释放端口', async () => {
  const credential = newDeviceCredential()
  assert.match(credential, /^[0-9a-f]{64}$/)
  assert.notEqual(newDeviceCredential(), credential)
  for (const origin of [
    'http://example.com:1234', 'https://127.0.0.1:1234', 'http://localhost:1234',
    'http://127.0.0.1:1234/v1', 'http://user:pass@127.0.0.1:1234',
  ]) {
    assert.throws(() => openGatewayClient({ origin, credential }), /本机回环/)
  }
  assert.throws(() => openGatewayClient({ origin: 'http://127.0.0.1:1234', credential: 'short' }), /设备凭据/)

  let hits = 0
  const redirector = createHttpServer((req, res) => {
    hits++
    res.writeHead(302, { Location: 'http://127.0.0.1:' + redirector.address().port + '/v1/credits' })
    res.end()
  })
  redirector.listen(0, '127.0.0.1')
  await once(redirector, 'listening')
  try {
    const client = openGatewayClient({ origin: 'http://127.0.0.1:' + redirector.address().port, credential })
    await assert.rejects(client.balance())
    assert.equal(hits, 1)
  } finally {
    redirector.closeAllConnections()
    await new Promise(resolve => redirector.close(resolve))
  }

  let port
  await withGateway(async ({ gateway, clientA, close }) => {
    assert.match(gateway.origin, /^http:\/\/127\.0\.0\.1:\d+$/)
    port = Number(new URL(gateway.origin).port)
    assert.equal((await clientA.balance()).activated, false)
    await close()
    const probe = createHttpServer()
    await new Promise((resolve, reject) => {
      probe.once('error', reject)
      probe.listen(port, '127.0.0.1', resolve)
    })
    assert.equal(probe.address().port, port)
    await new Promise(resolve => probe.close(resolve))
    await assert.rejects(clientA.balance())
  })
  assert.ok(port > 0)
})
