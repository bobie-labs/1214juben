import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { createServer as createHttpServer, request as httpRequest } from 'node:http'
import { once } from 'node:events'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'
import { bindDevice } from '../../apps/gateway/src/activation/device.mjs'
import { deviceKeyFromCredential } from '../../apps/gateway/src/activation/device-key.mjs'
import { openDeviceClient } from '../../apps/gateway/src/activation/device-client.mjs'
import { openModels } from '../../apps/gateway/src/providers/chat.mjs'
import { DEFAULT_MODEL } from '../../apps/gateway/src/providers/routes.mjs'
import { startGateway } from '../../apps/gateway/src/http/server.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { createMemoryShelf } from './memory-shelf.mjs'
import { newDeviceCredential, openGatewayClient } from '../../ops/preview/gateway-client.mjs'
import { createTempDirectory, removeTempDirectory } from '../../ops/verify/temp.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const readKey = async () => 'test-key'
const frame = value => 'data: ' + JSON.stringify(value) + '\n\n'
const credentialOf = seed => seed.repeat(64)
const ownerOf = credential => createHash('sha256').update(Buffer.from(credential, 'hex')).digest('hex')
// 本机设备会话：每次付费动作都由设备私钥签一次性挑战。
const deviceClient = (ledger, credential, provider) =>
  openDeviceClient(bindDevice(ledger, ownerOf(credential), provider),
    deviceKeyFromCredential(credential), credential)
const task = { operation: 'write-1', task: 'task-a', slot: 'primary', direct: true, maxTokens: 512,
  messages: [{ role: 'user', content: '末班车' }] }

function pushToolCall(call, fragments, { index = 0, name = 'draft_episode' } = {}) {
  call.raw(frame({ model: 'writer-v2', choices: [{ delta: { role: 'assistant', content: null,
    tool_calls: [{ index, id: 'call_' + index, type: 'function', function: { name, arguments: '' } }],
  } }] }))
  for (const piece of Array.isArray(fragments) ? fragments : [fragments]) {
    call.raw(frame({ choices: [{ delta: {
      tool_calls: [{ index, function: { name: null, arguments: piece } }],
    } }] }))
  }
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
      stop(reason = 'stop') {
        if (closed) throw new Error('supplier stream closed')
        controller.enqueue(encoder.encode(frame({ choices: [{ delta: {}, finish_reason: reason }] })))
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
    const provider = options.provider ?? await openModels({
      file: writeModelsFile(directory, 'https://first.invalid/v1'), transport: control.transport, readKey,
    })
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

function raw(origin, { method = 'POST', path = '/v1/activation', headers = {}, body, chunks, timeout = 5000 } = {}) {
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

// 兑换请求要带设备公钥与一次性挑战签名，客户端不得自报余额或档位。
async function signedChallenge(origin, credential, scope) {
  const key = deviceKeyFromCredential(credential)
  const challenge = JSON.parse((await raw(origin, {
    path: '/v1/challenge', headers: auth(credential), body: { scope },
  })).text)
  return {
    id: challenge.id, nonce: challenge.nonce,
    signature: key.sign(`${challenge.id}.${challenge.nonce}.${scope}`),
  }
}

async function voucherRequest(origin, credential, code, seed) {
  const key = deviceKeyFromCredential(credential)
  return {
    voucher: code,
    idempotencyKey: 'key-' + seed,
    devicePublicKey: key.publicKey,
    challenge: await signedChallenge(origin, credential, 'redeem'),
  }
}

test('J79 两名独立客户端竞兑同码只绑定一方，同一设备重复兑换不再增加', async () => {
  await withGateway(async ({ ledger, clientA, clientB }) => {
    const code = ledger.issue(1,'test')
    const [first, second] = await Promise.allSettled([clientA.redeem(code), clientB.redeem(code)])
    assert.equal([first, second].filter(item => item.status === 'fulfilled').length, 1)
    const aWon = first.status === 'fulfilled'
    const winner = aWon ? clientA : clientB
    const loser = aWon ? clientB : clientA
    const record = aWon ? first.value : second.value
    assert.equal(record.added, 100_000_000)
    assert.equal(record.balance, 100_000_000)
    assert.equal(record.activated, true)
    assert.match((aWon ? second : first).reason.message, /另一台/)

    const repeated = await winner.redeem(code)
    assert.equal(repeated.added, 0)
    assert.equal(repeated.balance, 100_000_000)
    assert.equal(repeated.activated, true)
    const other = await loser.balance()
    assert.equal(other.activated, false)
    assert.equal(other.balance, 0)
    await assert.rejects(loser.redeem(code), /另一台/)
  })
})

test('J79 流式字先于结束，缓存不计费，一次操作只扣一次，重连不重发也查不到他人任务', async () => {
  await withGateway(async ({ ledger, gateway, control, credentialA, clientA, clientB }) => {
    await clientA.redeem(ledger.issue(1,'test'))
    await clientB.redeem(ledger.issue(1,'test'))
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
    assert.equal(call.options.headers.Authorization, 'Bearer test-key')
    assert.equal(call.body.model, DEFAULT_MODEL)

    call.push('第一段')
    await first.promise
    assert.deepEqual(order, ['第一段'])
    assert.equal(settled, false)
    const mid = await clientA.balance()
    assert.equal(mid.pending, 'running')
    assert.equal(mid.balance, 100_000_000)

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
      status: 'written', slot: 'primary', requested: DEFAULT_MODEL, reported: 'writer-v2',
      usage: { input: 200_000, output: 100_000 },
    })
    assert.equal(Object.hasOwn(result, 'replayed'), false)

    const balance = await clientA.balance()
    assert.equal(balance.balance, 99_700_000)
    assert.equal(balance.pending, undefined)
    assert.equal(balance.last[0].state, 'settled')
    assert.equal(balance.last[0].model, 'writer-v2')
    assert.deepEqual({ ...await clientA.taskUsage('task-a') }, { tokens: 300_000, paid: 300_000, pending: 0 })
    assert.equal(control.calls.length, 1)

    let replayText = ''
    const duplicate = await clientA.write(task, chunk => { replayText += chunk })
    assert.equal(replayText, '')
    assert.deepEqual(duplicate, { ...result, replayed: true })
    const reconnected = openGatewayClient({ origin: gateway.origin, credential: credentialA })
    let reconnectText = ''
    const replay = await reconnected.write(task, chunk => { reconnectText += chunk })
    assert.equal(reconnectText, '')
    assert.deepEqual(replay, { ...result, replayed: true })
    assert.equal(control.calls.length, 1)
    assert.equal((await clientA.balance()).balance, 99_700_000)

    assert.deepEqual({ ...await clientB.taskUsage('task-a') }, { tokens: 0, paid: 0, pending: 0 })
    const other = await clientB.balance()
    assert.equal(other.balance, 100_000_000)
    assert.deepEqual(other.last, [])
    await assert.rejects(clientB.write(task, () => assert.fail('不得冒用他人调用编号')), /调用归属冲突/)
    assert.equal(control.calls.length, 1)
  })
})

test('J79 供应商断流记为待核，不按零扣费，不自动重发，新操作并发停用', async () => {
  await withGateway(async ({ ledger, gateway, control, credentialA, clientA }) => {
    await clientA.redeem(ledger.issue(1,'test'))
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
    assert.doesNotMatch(JSON.stringify(result), /secret|test-key|first\.invalid/)

    const status = await clientA.balance()
    assert.equal(status.balance, 100_000_000)
    assert.equal(status.pending, 'unknown')
    assert.equal(status.last[0].state, 'unknown')
    assert.deepEqual({ ...await clientA.taskUsage('task-lost') }, { tokens: null, paid: null, pending: 1 })

    const reconnected = openGatewayClient({ origin: gateway.origin, credential: credentialA })
    assert.deepEqual(await reconnected.write({ ...task, operation: 'lost-1', task: 'task-lost' }, () => {}),
      { status: 'locked', notSent: true })
    await assert.rejects(clientA.write({ ...task, operation: 'next-1', task: 'task-lost' }, () => {}),
      /设备并发超限，激活已停用，请联系管理员。/)
    assert.equal(ledger.activation(ownerOf(credentialA)).state, 'revoked')
    assert.equal(ledger.auditEvents({ action: 'anomaly_disable' }).length, 1)
    assert.equal(control.calls.length, 1)
    const after = await clientA.balance()
    assert.equal(after.balance, 100_000_000)
    assert.equal(after.pending, 'unknown')
  })
})

test('J201 authority 与边界元数据经公开回执往返', async () => {
  await withGateway(async ({ ledger, clientA, control }) => {
    await clientA.redeem(ledger.issue(1, 'test'))
    const request = { ...task, operation: 'authority-1', authority: 'arc-merge',
      inputBoundary: { source: 'goal-selected-material', autoRecall: false, callerPrompt: true },
      outputBoundary: { scope: 'batch', start: 1, end: 8, kinds: ['preview'] } }
    const writing = clientA.write(request, () => {})
    const call = await control.waitCall(0)
    call.push('边界已带回')
    call.usage({ prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 })
    call.stop()
    const result = await writing
    assert.equal(result.authority, request.authority)
    assert.deepEqual(result.inputBoundary, request.inputBoundary)
    assert.deepEqual(result.outputBoundary, request.outputBoundary)
  })
})

test('额度负数时拒绝结算且不降低已确认消耗', async () => {
  await withGateway(async ({ ledger, clientA, control, credentialA }) => {
    await clientA.redeem(ledger.issue(1, 'test'))
    const owner = ownerOf(credentialA)
    const writing = clientA.write({ ...task, operation: 'negative-consumed-1' }, () => {})
    const call = await control.waitCall(0)
    call.push('已结算')
    call.usage({ prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 })
    call.stop()
    await writing
    assert.throws(() => ledger.adjust(owner, -100_000_000, 'operator', '测试负余额边界'), /余额超限，请联系管理员。/)
    assert.equal(ledger.balance(owner).grant_total_tokens, 100_000_000)
    assert.equal(ledger.balance(owner).consumed_tokens, 2)
    assert.equal(ledger.balance(owner).balance_tokens, 100_000_000 - 2)
    assert.equal(control.calls.length, 1)
  })
})

test('J79 客户端中途断开不当作零用量，重连旧号锁定、新号并发停用且不再发送', async () => {
  await withGateway(async ({ ledger, control, clientA, credentialA }) => {
    await clientA.redeem(ledger.issue(1,'test'))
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
    assert.equal(status.balance, 100_000_000)
    assert.equal(status.pending, 'unknown')
    assert.equal(control.calls.length, 1)

    assert.deepEqual(await clientA.write({ ...task, operation: 'stopped-1', task: 'task-stopped' }, () => {}),
      { status: 'locked', notSent: true })
    await assert.rejects(clientA.write({ ...task, operation: 'again-1', task: 'task-stopped' }, () => {}),
      /设备并发超限，激活已停用，请联系管理员。/)
    assert.equal(ledger.activation(ownerOf(credentialA)).state, 'revoked')
    assert.equal(ledger.auditEvents({ action: 'anomaly_disable' }).length, 1)
    assert.equal(control.calls.length, 1)
  })
})

test('J79 拒绝越权字段和端点注入，敏感信息不进入响应、日志或账本', async () => {
  await withGateway(async ({ directory, file, ledger, gateway, control, credentialA, credentialB }) => {
    const code = ledger.issue(1,'test')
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
        assert.equal((await send({ path: '/v1/voucher', headers: auth(credentialA), body })).status, 400)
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
      const malformedVoucher = await send({
        path: '/v1/voucher', headers: auth(credentialA),
        body: await voucherRequest(origin, credentialA, 'not-a-code', 'bad'),
      })
      assert.equal(malformedVoucher.status, 409)
      assert.equal(JSON.parse(malformedVoucher.text).message, '请核对兑换码。')
      const missingVoucher = await send({
        path: '/v1/voucher', headers: auth(credentialA),
        body: await voucherRequest(origin, credentialA, 'f'.repeat(32), 'missing'),
      })
      assert.equal(missingVoucher.status, 409)
      assert.equal(JSON.parse(missingVoucher.text).message, '没有找到这个兑换码。')
      assert.equal(control.calls.length, 0)

      const ok = await send({
        path: '/v1/voucher', headers: auth(credentialA),
        body: await voucherRequest(origin, credentialA, code, 'ok'),
      })
      assert.equal(ok.status, 200)
      const account = JSON.parse(ok.text)
      assert.equal(account.receipt.added, 100_000_000)
      assert.equal(account.balance.balance_tokens, 100_000_000)
      assert.equal(account.activation.state, 'active')
    } finally {
      Object.assign(console, saved)
    }
    assert.deepEqual(logs, [])
    const responseText = responses.join('\n')
    const ownerA = createHash('sha256').update(Buffer.from(credentialA, 'hex')).digest('hex')
    for (const secret of [credentialA, credentialB, ownerA, code, bad, 'test-key', 'first.invalid',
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
    const code = ledger.issue(1,'test')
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

      const small = await raw(origin, {
        path: '/v1/voucher', headers: auth(credentialA),
        body: await voucherRequest(origin, credentialA, code, 'small'),
      })
      assert.equal(small.status, 200)
      assert.equal(JSON.parse(small.text).receipt.added, 100_000_000)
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
    const legacy = deviceClient(ledger, credentialA, provider)
    const firstCode = ledger.issue(1,'test')
    const viaGateway = await clientA.redeem(firstCode)
    assert.equal(viaGateway.added, 100_000_000)
    assert.equal(legacy.balance().activated, true)
    assert.equal(legacy.balance().balance, 100_000_000)
    const secondCode = ledger.issue(1,'test')
    const viaLegacy = legacy.redeem(secondCode)
    assert.equal(viaLegacy.added, 100_000_000)
    assert.equal(viaLegacy.balance, 200_000_000)
    const repeated = await clientA.redeem(secondCode)
    assert.equal(repeated.added, 0)
    assert.equal(repeated.balance, 200_000_000)
    assert.equal(legacy.balance().balance, 200_000_000)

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
    assert.equal(legacy.balance().balance, 199_998_800)
    const replay = await legacy.write({ ...task, operation: 'compat-1', task: 'task-compat' }, () => {
      assert.fail('旧入口不得重发已经结算的调用')
    })
    assert.deepEqual(replay, { status: 'written', slot: 'primary', requested: DEFAULT_MODEL,
      reported: 'writer-v2', usage: { input: 1000, output: 200 }, replayed: true })
  })
})

test('J79 供应商异常与额外字段不透传，网关只回确定业务错误', async () => {
  await withGateway(async ({ ledger, gateway, credentialA, credentialB, clientA, clientB }) => {
    await clientA.redeem(ledger.issue(1,'test'))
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
      assert.equal(after.balance, 100_000_000)
      assert.equal(after.pending, 'unknown')

      await clientB.redeem(ledger.issue(1,'test'))
      const response = await raw(gateway.origin, {
        path: '/v1/write',
        headers: auth(credentialB),
        body: { ...task, operation: 'supplier-clean', task: 'task-clean',
          challenge: await signedChallenge(gateway.origin, credentialB, 'supplier-clean') },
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
  assert.deepEqual(hits, ['/v1/activation', '/v1/challenge', '/v1/usage'])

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
  const replayedReceipt = { ...validReceipt, replayed: true }
  const scripts = new Map([
    ['only-status', receipt({ status: 'written' })],
    ['written-without-text', receipt(validReceipt)],
    ['missing-usage', delta('字') + receipt({ status: 'written', slot: 'primary', requested: 'writer', reported: 'writer-v2' })],
    ['bad-usage', delta('字') + receipt({ ...validReceipt, usage: { input: 5 } })],
    ['written-without-usage', delta('字') + receipt({ ...validReceipt, usage: null })],
    ['whitespace-text', delta('   ') + receipt(validReceipt)],
    ['extra-field', delta('字') + receipt({ ...validReceipt, text: '秘密原文' })],
    ['valid', delta('字') + receipt(validReceipt)],
    ['proposed-valid', receipt(proposedReceipt)],
    ['proposed-with-text', delta('聊') + receipt(proposedReceipt)],
    ['proposed-unrequested', receipt(proposedReceipt)],
    ['proposed-disabled', receipt(proposedReceipt)],
    ['proposed-no-proposal', receipt({ status: 'proposed', slot: 'primary', requested: 'writer',
      reported: 'writer-v2', usage: { input: 5, output: 2 } })],
    ['proposed-no-usage', receipt({ ...proposedReceipt, usage: null })],
    ['proposed-extra-property', receipt({ ...proposedReceipt, proposal: { episode: 1, destination: 'sample', season: 1 } })],
    ['proposed-extra-field', receipt({ ...proposedReceipt, text: '秘密原文' })],
    ['written-with-proposal', delta('字') + receipt({ ...validReceipt, proposal: { episode: 1, destination: 'sample' } })],
    ['incomplete-with-proposal', receipt({ status: 'incomplete', slot: 'primary', requested: 'writer',
      reported: 'writer-v2', usage: null, proposal: { episode: 1, destination: 'sample' } })],
    ['replayed-valid', receipt(replayedReceipt)],
    ['replayed-false', delta('字') + receipt({ ...validReceipt, replayed: false })],
    ['replayed-string', delta('字') + receipt({ ...validReceipt, replayed: 'true' })],
    ['replayed-with-text', delta('字') + receipt(replayedReceipt)],
    ['replayed-with-whitespace', delta('   ') + receipt(replayedReceipt)],
    ['replayed-proposed-with-text', delta('聊') + receipt({ ...proposedReceipt, replayed: true })],
  ])
  await withLoopback(async (req, res) => {
    if (req.url === '/v1/challenge') {
      req.resume()
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ id: 'chal-script', nonce: 'b'.repeat(32), expires_at: Date.now() + 60_000 }))
      return
    }
    const body = await requestJsonBody(req)
    writeHits.push(body.operation)
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
    res.end(scripts.get(body.operation))
  }, async origin => {
    const client = openGatewayClient({ origin, credential, timeouts: { request: 200, write: 200 } })
    for (const [operation, expected, draft] of [
      ['only-status', 'interrupted'],
      ['written-without-text', 'interrupted'],
      ['missing-usage', 'interrupted'],
      ['bad-usage', 'interrupted'],
      ['written-without-usage', 'written'],
      ['whitespace-text', 'interrupted'],
      ['extra-field', 'interrupted'],
      ['valid', 'written'],
      ['proposed-valid', 'proposed', true],
      ['proposed-with-text', 'proposed', true],
      ['proposed-unrequested', 'interrupted'],
      ['proposed-disabled', 'interrupted', false],
      ['proposed-no-proposal', 'interrupted', true],
      ['proposed-no-usage', 'interrupted', true],
      ['proposed-extra-property', 'interrupted', true],
      ['proposed-extra-field', 'interrupted', true],
      ['written-with-proposal', 'interrupted'],
      ['incomplete-with-proposal', 'interrupted'],
      ['replayed-valid', 'written'],
      ['replayed-false', 'interrupted'],
      ['replayed-string', 'interrupted'],
      ['replayed-with-text', 'interrupted'],
      ['replayed-with-whitespace', 'interrupted'],
      ['replayed-proposed-with-text', 'interrupted', true],
    ]) {
      let text = ''
      const result = await client.write({ ...task, operation, ...(draft === undefined ? {} : { episodeDraft: draft }) },
        chunk => { text += chunk })
      assert.equal(result.status, expected, operation)
      if (operation === 'valid') {
        assert.equal(text, '字')
        assert.deepEqual(result, validReceipt)
      }
      if (operation === 'written-without-usage') {
        assert.equal(text, '字')
        assert.deepEqual(result, { ...validReceipt, usage: null })
      }
      if (operation === 'proposed-valid') {
        assert.equal(text, '')
        assert.deepEqual(result, proposedReceipt)
      }
      if (operation === 'proposed-with-text') {
        assert.equal(text, '聊')
        assert.deepEqual(result, proposedReceipt)
      }
      if (operation === 'proposed-unrequested' || operation === 'proposed-disabled') {
        assert.equal(text, '')
        assert.equal(Object.hasOwn(result, 'proposal'), false)
      }
      if (operation === 'replayed-valid') {
        assert.equal(text, '')
        assert.deepEqual(result, replayedReceipt)
      }
      if (operation.startsWith('replayed-') && expected === 'interrupted')
        assert.deepEqual(result, { status: 'interrupted' })
    }
  })
  assert.deepEqual(writeHits, [
    'only-status', 'written-without-text', 'missing-usage', 'bad-usage', 'written-without-usage',
    'whitespace-text', 'extra-field', 'valid',
    'proposed-valid', 'proposed-with-text', 'proposed-unrequested', 'proposed-disabled',
    'proposed-no-proposal', 'proposed-no-usage', 'proposed-extra-property', 'proposed-extra-field',
    'written-with-proposal', 'incomplete-with-proposal',
    'replayed-valid', 'replayed-false', 'replayed-string', 'replayed-with-text',
    'replayed-with-whitespace', 'replayed-proposed-with-text',
  ])
})

test('J127 单集工具提议经回环 HTTP 与客户端交回独立状态和一次真实用量，重复操作不重发不多扣', async () => {
  await withGateway(async ({ ledger, gateway, control, credentialA, clientA }) => {
    await clientA.redeem(ledger.issue(1,'test'))
    const args = JSON.stringify({ episode: 1, destination: 'paper' })
    const request = { ...task, operation: 'proposal-1', task: 'task-proposal', episodeDraft: true }
    const deltas = []
    const writing = clientA.write(request, text => deltas.push(text))
    const call = await control.waitCall(0)
    const [tool] = call.body.tools
    assert.equal(call.body.tools.length, 1)
    assert.equal(tool.type, 'function')
    assert.equal(tool.function.name, 'draft_episode')
    assert.equal(tool.function.parameters.additionalProperties, false)
    assert.deepEqual(tool.function.parameters.required, ['episode', 'destination'])
    assert.deepEqual(tool.function.parameters.properties.destination.enum, ['sample', 'paper'])
    assert.equal(Object.hasOwn(call.body, 'tool_choice'), false)
    pushToolCall(call, [args.slice(0, 10), args.slice(10)])
    const usage = { prompt_tokens: 467, completion_tokens: 57, total_tokens: 524 }
    call.usage(usage)
    call.usage(usage)
    call.stop('tool_calls')
    const result = await writing
    assert.deepEqual(deltas, [])
    assert.deepEqual(result, { status: 'proposed', slot: 'primary', requested: DEFAULT_MODEL,
      reported: 'writer-v2', usage: { input: 467, output: 57 },
      proposal: { episode: 1, destination: 'paper' } })
    const after = await clientA.balance()
    assert.equal(after.balance, 100_000_000 - 524)
    assert.equal(after.pending, undefined)
    assert.equal(after.last[0].state, 'settled')
    assert.equal(after.last[0].model, 'writer-v2')
    assert.deepEqual({ ...await clientA.taskUsage('task-proposal') }, { tokens: 524, paid: 524, pending: 0 })
    const duplicate = await clientA.write(request, () => assert.fail('重复操作不得再次输出'))
    assert.deepEqual(duplicate, { ...result, replayed: true })
    const reconnected = openGatewayClient({ origin: gateway.origin, credential: credentialA })
    assert.deepEqual(await reconnected.write(request, () => assert.fail('重连不得重发旧操作')),
      { ...result, replayed: true })
    assert.equal(control.calls.length, 1)
    assert.equal((await clientA.balance()).balance, 100_000_000 - 524)
  })
})

test('J133 下一集提议经回环网关与调用端原样交回并只结算一次真实用量', async () => {
  await withGateway(async ({ ledger, control, clientA }) => {
    await clientA.redeem(ledger.issue(1,'test'))
    const args = JSON.stringify({ episode: 'next', destination: 'sample' })
    const request = { ...task, operation: 'proposal-next-1', task: 'task-next', episodeDraft: true }
    const writing = clientA.write(request, () => assert.fail('工具参数不得成为正文'))
    const call = await control.waitCall(0)
    pushToolCall(call, args)
    const usage = { prompt_tokens: 110, completion_tokens: 25, total_tokens: 135 }
    call.usage(usage)
    call.stop('tool_calls')
    const result = await writing
    assert.deepEqual(result, { status: 'proposed', slot: 'primary', requested: DEFAULT_MODEL,
      reported: 'writer-v2', usage: { input: 110, output: 25 },
      proposal: { episode: 'next', destination: 'sample' } })
    const after = await clientA.balance()
    assert.equal(after.balance, 100_000_000 - 135)
    assert.equal(after.pending, undefined)
    assert.equal(after.last[0].state, 'settled')
    assert.deepEqual({ ...await clientA.taskUsage('task-next') }, { tokens: 135, paid: 135, pending: 0 })
    assert.equal(control.calls.length, 1)
  })
})

test('J127 普通请求不声明工具，文字与工具同在时文字仍是聊天增量且不冒充成稿', async () => {
  await withGateway(async ({ ledger, control, clientA }) => {
    await clientA.redeem(ledger.issue(1,'test'))
    const plainText = []
    const plain = clientA.write({ ...task, operation: 'plain-1', task: 'task-plain' }, text => plainText.push(text))
    const plainCall = await control.waitCall(0)
    assert.deepEqual(Object.keys(plainCall.body),
      ['model', 'messages', 'max_tokens', 'stream', 'stream_options', 'thinking'])
    assert.deepEqual(plainCall.body.thinking, { type: 'disabled' })
    assert.equal(Object.hasOwn(plainCall.body, 'reasoning_effort'), false)
    assert.equal(Object.hasOwn(plainCall.body, 'tools'), false)
    plainCall.push('普通聊天')
    plainCall.usage({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
    plainCall.stop()
    const plainResult = await plain
    assert.equal(plainResult.status, 'written')
    assert.equal(Object.hasOwn(plainResult, 'proposal'), false)
    assert.deepEqual(plainText, ['普通聊天'])
    assert.equal((await clientA.balance()).balance, 100_000_000 - 15)

    const mixedText = []
    const mixed = clientA.write({ ...task, operation: 'mixed-1', task: 'task-mixed', episodeDraft: true },
      text => mixedText.push(text))
    const call = await control.waitCall(1)
    call.push('先聊两句')
    pushToolCall(call, JSON.stringify({ episode: 2, destination: 'sample' }))
    call.push('再聊一句')
    call.usage({ prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 })
    call.stop('tool_calls')
    const result = await mixed
    assert.deepEqual(mixedText, ['先聊两句', '再聊一句'])
    assert.equal(result.status, 'proposed')
    assert.deepEqual(result.proposal, { episode: 2, destination: 'sample' })
    assert.equal(result.usage.input, 100)
    assert.equal(JSON.stringify(result).includes('先聊两句'), false)
    assert.equal((await clientA.balance()).balance, 100_000_000 - 15 - 120)
    assert.equal(control.calls.length, 2)
  })
})

test('J127 坏工具不交提议仍结算后续真实用量，缺用量记待核，新操作并发停用不重发', async () => {
  await withGateway(async ({ ledger, control, clientA, credentialA }) => {
    await clientA.redeem(ledger.issue(1,'test'))
    const usage524 = { prompt_tokens: 467, completion_tokens: 57, total_tokens: 524 }
    const args = JSON.stringify({ episode: 1, destination: 'paper' })

    const bad = clientA.write({ ...task, operation: 'bad-tool-1', task: 'task-bad-tool', episodeDraft: true },
      () => assert.fail('工具参数不得成为正文'))
    const first = await control.waitCall(0)
    pushToolCall(first, [12, args])
    first.usage(usage524)
    first.stop('tool_calls')
    const badResult = await bad
    assert.deepEqual(badResult, { status: 'incomplete', slot: 'primary', requested: DEFAULT_MODEL,
      reported: 'writer-v2', usage: { input: 467, output: 57 } })
    assert.equal((await clientA.balance()).balance, 100_000_000 - 524)

    const missingRequest = { ...task, operation: 'no-usage-1', task: 'task-no-usage', episodeDraft: true }
    const missing = clientA.write(missingRequest, () => assert.fail('工具参数不得成为正文'))
    const second = await control.waitCall(1)
    pushToolCall(second, args)
    second.stop('tool_calls')
    const missingResult = await missing
    assert.deepEqual(missingResult, { status: 'incomplete', slot: 'primary', requested: DEFAULT_MODEL,
      reported: 'writer-v2', usage: null })
    const status = await clientA.balance()
    assert.equal(status.balance, 100_000_000 - 524)
    assert.equal(status.pending, 'unknown')
    assert.equal(status.last[0].state, 'unknown')
    assert.deepEqual({ ...await clientA.taskUsage('task-bad-tool') }, { tokens: 524, paid: 524, pending: 0 })
    assert.deepEqual({ ...await clientA.taskUsage('task-no-usage') }, { tokens: null, paid: null, pending: 1 })
    assert.deepEqual(await clientA.write(missingRequest, () => assert.fail('重复操作不得重发')),
      { status: 'locked', notSent: true })
    await assert.rejects(clientA.write({ ...missingRequest, operation: 'after-unknown-1' }, () =>
      assert.fail('未知账期间不得再发调用')), /设备并发超限，激活已停用，请联系管理员。/)
    assert.equal(ledger.activation(ownerOf(credentialA)).state, 'revoked')
    assert.equal(ledger.auditEvents({ action: 'anomaly_disable' }).length, 1)
    assert.equal(control.calls.length, 2)
    assert.equal((await clientA.balance()).balance, 100_000_000 - 524)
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
    assert.deepEqual(hits, ['/v1/activation'])
    const result = await client.write({ ...task, operation: 'hung-write' }, () => {
      assert.fail('不可产生成功增量')
    })
    assert.equal(result.status, 'timeout')
    assert.deepEqual(hits, ['/v1/activation', '/v1/challenge'])
  })
  const stalledHits = []
  await withLoopback((req, res) => {
    stalledHits.push(req.url)
    req.resume()
    if (req.url === '/v1/challenge') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ id: 'chal-stalled', nonce: 'a'.repeat(32), expires_at: Date.now() + 60_000 }))
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
    res.write('event: delta\ndata: {"text":"半句"}\n\n')
  }, async origin => {
    const client = openGatewayClient({ origin, credential, timeouts: { request: 1000, write: 35 } })
    let text = ''
    const result = await client.write({ ...task, operation: 'stalled-write' }, chunk => { text += chunk })
    assert.equal(text, '半句')
    assert.equal(result.status, 'timeout')
    assert.deepEqual(stalledHits, ['/v1/challenge', '/v1/write'])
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
    assert.deepEqual(stoppedHits, ['/v1/challenge'])
  })
})

test('J79 调用端只接受回环地址且不跟随重定向，网关停下后释放端口', async () => {
  const credential = newDeviceCredential()
  assert.match(credential, /^[0-9a-f]{64}$/)
  assert.notEqual(newDeviceCredential(), credential)
  assert.doesNotThrow(() => openGatewayClient({ origin: 'http://127.0.0.1:1234/v1', credential }))
  for (const origin of [
    'http://example.com:1234', 'https://127.0.0.1:1234', 'http://localhost:1234',
    'http://127.0.0.1:1234/v2', 'http://127.0.0.1:1234/v1/', 'http://user:pass@127.0.0.1:1234',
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

test('J79 根地址和 /v1 基址都只请求一次固定网关端点', async () => {
  const credential = newDeviceCredential()
  const paths = []
  await withLoopback(async (req, res) => {
    paths.push(req.url)
    if (req.url === '/v1/activation') {
      req.resume()
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({
        activation: { state:'unactivated', code_id:null, device_key_digest:null, first_activation_at:null,
          activation_receipt_id:null, revoked_at:null, expired_at:null },
        balance: { grant_total_tokens:0, consumed_tokens:0, balance_tokens:0, cache_input_tokens:0,
          cache_counted_tokens:0, last:[] },
      }))
      return
    }
    if (req.url === '/v1/usage') {
      req.resume()
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ tokens:0, paid:0, pending:0 }))
      return
    }
    if (req.url === '/v1/challenge') {
      req.resume()
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ id:'path-contract', nonce:'c'.repeat(32), expires_at:Date.now() + 60_000 }))
      return
    }
    if (req.url === '/v1/write') {
      await requestJsonBody(req)
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
      res.end('event: delta\ndata: {"text":"字"}\n\nevent: receipt\ndata: ' + JSON.stringify({
        status:'written', slot:'primary', requested:'writer', reported:'writer-v2', usage:null,
      }) + '\n\n')
      return
    }
    res.writeHead(404)
    res.end()
  }, async origin => {
    for (const [index, base] of [origin, origin + '/v1'].entries()) {
      const client = openGatewayClient({ origin:base, credential })
      await client.balance()
      await client.taskUsage('path-task-' + index)
      await client.write({ operation:'path-write-' + index, task:'path-task-' + index,
        messages:[{ role:'user', content:'路径核对' }], maxTokens:32 }, () => {})
    }
  })
  assert.deepEqual(paths, [
    '/v1/activation', '/v1/usage', '/v1/challenge', '/v1/write',
    '/v1/activation', '/v1/usage', '/v1/challenge', '/v1/write',
  ])
  assert.equal(paths.some(path => path.includes('/v1/v1')), false)
})

function writeModelsFile(directory, primaryBase) {
  const file = join(directory, 'models.txt')
  writeFileSync(file, `${primaryBase}\n\nhttps://second.invalid/v1\n`, 'utf8')
  return file
}

test('#285 明确未计费的 403 拒绝不扣费、不待核，新操作可写且旧操作不重发', async t => {
  const modelsDirectory = createTempDirectory(root, 'gateway-models-')
  t.after(() => removeTempDirectory(root, modelsDirectory))
  const control = supplier()
  let transportCalls = 0
  let rejectedOnce = false
  const transport = (url, options) => {
    transportCalls++
    if (!rejectedOnce) {
      rejectedOnce = true
      return new Response(JSON.stringify({ code: 'INSUFFICIENT_BALANCE', message: 'x' }), {
        status: 403, headers: { 'content-type': 'application/json' },
      })
    }
    return control.transport(url, options)
  }
  const provider = await openModels({
    file: writeModelsFile(modelsDirectory, 'https://api.limingai.top/v1'), transport, readKey,
  })
  await withGateway(async ({ ledger, credentialA, clientA }) => {
    await clientA.redeem(ledger.issue(1,'test'))
    const owner = createHash('sha256').update(Buffer.from(credentialA, 'hex')).digest('hex')
    const rejectedRequest = { ...task, operation: 'rejected-1', task: 'task-rejected' }
    const rejected = await clientA.write(rejectedRequest, () => assert.fail('明确拒绝不得输出正文'))
    assert.equal(rejected.status, 'rejected')
    assert.equal(rejected.http, 403)
    assert.equal(rejected.usage, null)
    assert.equal(Object.hasOwn(rejected, 'billable'), false)
    assert.equal(Object.hasOwn(rejected, 'code'), false)
    assert.equal(Object.hasOwn(rejected, 'replayed'), false)
    assert.equal(transportCalls, 1)
    assert.equal(control.calls.length, 0)
    assert.equal(ledger.balance(owner).balance_tokens, 100_000_000)
    assert.equal(ledger.balance(owner).pending, undefined)
    assert.equal(ledger.balance(owner).last[0].state, 'rejected')
    assert.equal(ledger.pending().some(row => row.call === 'rejected-1'), false)
    assert.deepEqual({ ...await clientA.taskUsage('task-rejected') }, { tokens: 0, paid: 0, pending: 0 })
    const clientBalance = await clientA.balance()
    assert.equal(clientBalance.balance, 100_000_000)
    assert.equal(clientBalance.pending, undefined)
    assert.equal(clientBalance.last[0].state, 'rejected')

    const text = []
    const writing = clientA.write(
      { ...task, operation: 'after-rejected-1', task: 'task-rejected' }, delta => text.push(delta))
    const call = await control.waitCall(0)
    call.push('新正文')
    call.usage({ prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 })
    call.stop()
    const written = await writing
    assert.equal(written.status, 'written')
    assert.deepEqual(text, ['新正文'])
    assert.equal(transportCalls, 2)
    assert.equal(control.calls.length, 1)
    assert.equal(ledger.balance(owner).balance_tokens, 100_000_000 - 120)
    assert.deepEqual({ ...await clientA.taskUsage('task-rejected') }, { tokens: 120, paid: 120, pending: 0 })

    const legacy = deviceClient(ledger, credentialA, provider)
    const rejectedSnapshot = { status: 'rejected', slot: 'primary', requested: DEFAULT_MODEL,
      reported: null, usage: null, http: 403 }
    assert.deepEqual(await legacy.write(rejectedRequest, () => assert.fail('旧操作不得重发')),
      { ...rejectedSnapshot, replayed: true })
    let rejectedText = ''
    const rejectedReplay = await clientA.write(rejectedRequest, chunk => { rejectedText += chunk })
    assert.equal(rejectedText, '')
    assert.equal(rejectedReplay.status, 'rejected')
    assert.equal(rejectedReplay.replayed, true)
    assert.equal(Object.hasOwn(rejectedReplay, 'notSent'), false)
    assert.deepEqual(rejectedReplay, { ...rejectedSnapshot, replayed: true })
    assert.equal(transportCalls, 2)
    assert.equal(control.calls.length, 1)
    assert.equal(ledger.balance(owner).balance_tokens, 100_000_000 - 120)
  }, control, { provider })
})

test('#285 未知码或无体的 403 仍记待核：旧操作锁定，新操作并发停用', async t => {
  const modelsDirectory = createTempDirectory(root, 'gateway-models-')
  t.after(() => removeTempDirectory(root, modelsDirectory))
  for (const [label, body, operation] of [
    ['unknown-code', JSON.stringify({ code: 'INTERNAL_ERROR', message: 'x' }), 'unknown-code-1'],
    ['no-body', null, 'no-body-1'],
  ]) {
    const control = supplier()
    let transportCalls = 0
    const transport = () => {
      transportCalls++
      return new Response(body, { status: 403, headers: { 'content-type': 'application/json' } })
    }
    const provider = await openModels({
      file: writeModelsFile(modelsDirectory, 'https://first.invalid/v1'), transport, readKey,
    })
    await withGateway(async ({ ledger, credentialA, clientA }) => {
      await clientA.redeem(ledger.issue(1,'test'))
      const request = { ...task, operation, task: 'task-' + label }
      const rejected = await clientA.write(request, () => assert.fail('未知拒绝不得输出正文'))
      assert.equal(rejected.status, 'rejected', label)
      assert.equal(rejected.http, 403, label)
      assert.equal(rejected.usage, null, label)
      assert.equal(transportCalls, 1, label)
      const balance = await clientA.balance()
      assert.equal(balance.balance, 100_000_000, label)
      assert.equal(balance.pending, 'unknown', label)
      assert.equal(balance.last[0].state, 'unknown', label)
      assert.deepEqual({ ...await clientA.taskUsage(request.task) },
        { tokens: null, paid: null, pending: 1 }, label)
      assert.deepEqual(await clientA.write(request, () => assert.fail('旧操作不得重发')),
        { status: 'locked', notSent: true }, label)
      await assert.rejects(clientA.write({ ...request, operation: operation + '-next' },
        () => assert.fail('待核期间不得新发')), /设备并发超限，激活已停用，请联系管理员。/, label)
      assert.equal(ledger.activation(ownerOf(credentialA)).state, 'revoked', label)
      assert.equal(ledger.auditEvents({ action: 'anomaly_disable' }).length, 1, label)
      assert.equal(transportCalls, 1, label)
      assert.equal(control.calls.length, 0, label)
    }, control, { provider })
  }
})

test('S3-甲 写请求字段白名单只新增 model 与 reasoningEffort，未知模型与未知字段仍被拒', async () => {
  await withGateway(async ({ gateway, credentialA, control }) => {
    const send = body => raw(gateway.origin, { path: '/v1/write', headers: auth(credentialA), body })
    for (const body of [
      { ...task, model: 'gpt-5' },
      { ...task, model: 42 },
      { ...task, model: null },
      { ...task, modelName: 'gpt-6.3-astra' },
      { ...task, model: 'gpt-6.3-astra', reasoningEffort: 'low' },
      { ...task, model: 'gpt-6.2-sol', reasoningEffort: 'medium' },
      { ...task, reasoningEffort: 'high' },
      { ...task, reasoningEffort: 'disabled' },
      { ...task, reasoningEffort: 'LOW' },
      { ...task, reasoningEffort: 1 },
      { ...task, reasoningEffort: null },
      { ...task, reasoning_effort: 'low' },
      { ...task, thinking: { type: 'enabled' } },
      { ...task, extra: 1 },
    ]) {
      assert.equal((await send(body)).status, 400, JSON.stringify(body))
    }
    assert.equal(control.calls.length, 0)
  })
})

test('S3-甲 写请求的 model 原样透传到上游，回执 requested 等于所选模型', async () => {
  await withGateway(async ({ ledger, control, clientA }) => {
    await clientA.redeem(ledger.issue(1,'test'))
    const writing = clientA.write({ ...task, operation: 'model-1', task: 'task-model',
      model: 'gpt-6.3-astra' }, () => {})
    const call = await control.waitCall(0)
    assert.equal(call.body.model, 'gpt-6.3-astra')
    call.push('正文')
    call.usage({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
    call.stop()
    const result = await writing
    assert.equal(result.status, 'written')
    assert.equal(result.requested, 'gpt-6.3-astra')
    assert.equal(result.reported, 'writer-v2')
  })
})

test('S3-甲 DeepSeek 思考档位经回环网关透传 reasoning_effort，缺省仍禁用思考', async () => {
  await withGateway(async ({ ledger, control, clientA }) => {
    await clientA.redeem(ledger.issue())
    for (const [index, effort] of ['low', 'medium'].entries()) {
      const operation = 'effort-' + effort
      const writing = clientA.write({ ...task, operation, task: 'task-' + effort,
        reasoningEffort: effort }, () => {})
      const call = await control.waitCall(index)
      assert.equal(call.body.model, DEFAULT_MODEL)
      assert.equal(call.body.reasoning_effort, effort)
      assert.equal(Object.hasOwn(call.body, 'thinking'), false)
      call.push('正文')
      call.usage({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
      call.stop()
      const result = await writing
      assert.equal(result.status, 'written')
      assert.equal(result.requested, DEFAULT_MODEL)
      assert.equal(result.reported, 'writer-v2')
    }
    assert.equal((await clientA.balance()).balance, 100_000_000 - 30)
    assert.equal(control.calls.length, 2)
  })
})

test('#285 数据库重开后 rejected 历史不变且新操作可发', async () => {
  const directory = createTempDirectory(root, 'gateway-reopen-')
  const file = join(directory, 'gateway.sqlite')
  const credential = credentialOf('a')
  const owner = ownerOf(credential)
  let ledger = openLedger(file)
  try {
    deviceClient(ledger, credential).redeem(ledger.issue(1,'test'))
    let providerCalls = 0
    const rejectedDevice = deviceClient(ledger, credential, async () => {
      providerCalls++
      return { status: 'rejected', slot: 'primary', requested: 'writer', reported: null,
        usage: null, http: 403, billable: false, code: 'INSUFFICIENT_BALANCE' }
    })
    const rejected = await rejectedDevice.write(
      { ...task, operation: 'reopen-old', task: 'task-reopen' }, () => assert.fail('明确拒绝不得输出'))
    assert.equal(rejected.status, 'rejected')
    assert.equal(providerCalls, 1)
    ledger.close()
    ledger = null

    ledger = openLedger(file)
    assert.equal(ledger.balance(owner).balance_tokens, 100_000_000)
    assert.equal(ledger.balance(owner).pending, undefined)
    assert.equal(ledger.balance(owner).last[0].state, 'rejected')
    assert.deepEqual({ ...ledger.taskUsage(owner, 'task-reopen') }, { tokens: 0, paid: 0, pending: 0 })
    assert.equal(ledger.pending().some(row => row.call === 'reopen-old'), false)

    const device = deviceClient(ledger, credential, async (request, onText) => {
      providerCalls++
      await onText('重开后的正文')
      return { status: 'written', slot: 'primary', requested: 'writer', reported: 'writer-v2',
        usage: { input: 10, output: 5 } }
    })
    assert.deepEqual(await device.write({ ...task, operation: 'reopen-old', task: 'task-reopen' },
      () => assert.fail('旧操作不得重发')), { status: 'rejected', slot: 'primary', requested: 'writer',
      reported: null, usage: null, http: 403, replayed: true })
    assert.equal(providerCalls, 1)
    const written = await device.write({ ...task, operation: 'reopen-new', task: 'task-reopen' }, () => {})
    assert.equal(written.status, 'written')
    assert.equal(providerCalls, 2)
    assert.equal(ledger.balance(owner).balance_tokens, 100_000_000 - 15)
    assert.deepEqual({ ...ledger.taskUsage(owner, 'task-reopen') }, { tokens: 15, paid: 15, pending: 0 })
  } finally {
    try { ledger?.close() } catch {}
    removeTempDirectory(root, directory)
  }
})

test('#306 未知待核重复锁定，reconcile 后重复回结算快照且不重扣', async () => {
  const credential = credentialOf('e')
  const owner = ownerOf(credential)
  const ledger = openLedger(':memory:')
  try {
    deviceClient(ledger, credential).redeem(ledger.issue(1,'test'))
    let calls = 0
    let release
    const device = deviceClient(ledger, credential, async (request, onText) => {
      calls++
      if (request.operation === 's1-unknown-1')
        return { status: 'interrupted', slot: 'primary', requested: 'writer',
          reported: 'writer-v2', usage: null }
      if (request.operation === 's1-running-1')
        await new Promise(resolve => { release = resolve })
      await onText('正文')
      return { status: 'written', slot: 'primary', requested: 'writer',
        reported: 'writer-v2', usage: { input: 10, output: 5 } }
    })
    const unknown = await device.write({ ...task, operation: 's1-unknown-1', task: 'task-s1' }, () => {})
    assert.equal(unknown.status, 'interrupted')
    assert.equal(Object.hasOwn(unknown, 'replayed'), false)
    assert.equal(calls, 1)
    assert.deepEqual({ ...ledger.taskUsage(owner, 'task-s1') }, { tokens: null, paid: null, pending: 1 })
    assert.deepEqual(await device.write({ ...task, operation: 's1-unknown-1', task: 'task-s1' },
      () => assert.fail('待核期间不得重发')), { status: 'locked', notSent: true })
    assert.equal(calls, 1)
    assert.equal(ledger.balance(owner).balance_tokens, 100_000_000)

    ledger.reconcile('s1-unknown-1', { input: 10, output: 5 }, 'writer-v2')
    assert.equal(ledger.balance(owner).balance_tokens, 100_000_000 - 15)
    assert.deepEqual(await device.write({ ...task, operation: 's1-unknown-1', task: 'task-s1' },
      () => assert.fail('已结算不得重发')),
      { status: 'written', slot: 'primary', requested: 'writer-v2', reported: 'writer-v2',
        usage: { input: 10, output: 5 }, replayed: true })
    assert.equal(calls, 1)
    assert.equal(ledger.balance(owner).balance_tokens, 100_000_000 - 15)
    assert.deepEqual({ ...ledger.taskUsage(owner, 'task-s1') }, { tokens: 15, paid: 15, pending: 0 })

    const writing = device.write({ ...task, operation: 's1-running-1', task: 'task-s1' }, () => {})
    assert.equal(calls, 2)
    assert.deepEqual(await device.write({ ...task, operation: 's1-running-1', task: 'task-s1' },
      () => assert.fail('进行中不得重发')), { status: 'locked', notSent: true })
    assert.equal(calls, 2)
    release()
    const written = await writing
    assert.equal(written.status, 'written')
    assert.equal(Object.hasOwn(written, 'replayed'), false)
    assert.deepEqual(await device.write({ ...task, operation: 's1-running-1', task: 'task-s1' },
      () => assert.fail('已结算不得重发')), { ...written, replayed: true })
    assert.equal(calls, 2)
    assert.equal(ledger.balance(owner).balance_tokens, 100_000_000 - 30)
  } finally {
    ledger.close()
  }
})

test('#285 rejected 终态不可被 finish 或 reconcile 改写与结算', async () => {
  const directory = createTempDirectory(root, 'gateway-terminal-')
  const file = join(directory, 'gateway.sqlite')
  const credential = credentialOf('d')
  const owner = ownerOf(credential)
  let ledger = openLedger(file)
  try {
    deviceClient(ledger, credential).redeem(ledger.issue(1,'test'))
    assert.deepEqual(ledger.begin(owner, 'terminal-1', 'primary', 'task-terminal'),
      { state: 'running', send: true })
    ledger.reject(owner, 'terminal-1', 'writer')
    assert.equal(ledger.balance(owner).last[0].state, 'rejected')
    assert.equal(ledger.balance(owner).last[0].model, 'writer')

    assert.throws(() => ledger.finish(owner, 'terminal-1', { input: 10, output: 5 }, 'writer-v2'),
      error => error instanceof RangeError && /回执冲突/.test(error.message))
    assert.equal(ledger.balance(owner).balance_tokens, 100_000_000)
    assert.equal(ledger.balance(owner).last[0].state, 'rejected')
    assert.equal(ledger.balance(owner).last[0].paid, null)

    assert.throws(() => ledger.reconcile('terminal-1', { input: 10, output: 5 }, 'writer-v2'),
      error => error instanceof RangeError && /回执冲突/.test(error.message))
    assert.equal(ledger.balance(owner).balance_tokens, 100_000_000)
    assert.equal(ledger.balance(owner).last[0].state, 'rejected')
    assert.equal(ledger.balance(owner).pending, undefined)

    const returned = ledger.finish(owner, 'terminal-1', null, 'writer-v2')
    assert.equal(returned.last[0].state, 'rejected')
    assert.equal(returned.last[0].model, 'writer')
    assert.equal(ledger.balance(owner).balance_tokens, 100_000_000)
    assert.equal(ledger.balance(owner).pending, undefined)
    assert.deepEqual({ ...ledger.taskUsage(owner, 'task-terminal') }, { tokens: 0, paid: 0, pending: 0 })
    assert.equal(ledger.pending().some(row => row.call === 'terminal-1'), false)
  } finally {
    try { ledger?.close() } catch {}
    removeTempDirectory(root, directory)
  }
})

test('#285 旧谓词索引库升级迁移，重开后索引 sql 不再重建', async () => {
  const directory = createTempDirectory(root, 'gateway-legacy-')
  const file = join(directory, 'gateway.sqlite')
  const mainCredential = credentialOf('b')
  const mainOwner = ownerOf(mainCredential)
  const rejectedOwner = ownerOf(credentialOf('c'))
  let raw = new DatabaseSync(file)
  let ledger = null
  try {
    raw.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE vouchers (
        digest TEXT PRIMARY KEY, owner TEXT, redeemed INTEGER, grant_size INTEGER NOT NULL
      );
      CREATE TABLE accounts (
        owner TEXT PRIMARY KEY, balance INTEGER NOT NULL CHECK(balance>=0)
      );
      CREATE TABLE charges (
        call TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES accounts,
        started INTEGER NOT NULL, route TEXT NOT NULL, state TEXT NOT NULL,
        rate INTEGER NOT NULL DEFAULT 1, model TEXT, task TEXT NOT NULL,
        input INTEGER, output INTEGER, paid INTEGER, closed INTEGER
      );
      CREATE INDEX by_owner ON charges(owner,started DESC);
      CREATE INDEX by_task ON charges(owner,task);
      CREATE UNIQUE INDEX one_active ON charges(owner) WHERE state!='settled';`)
    raw.prepare('INSERT INTO accounts VALUES(?,?)').run(mainOwner, 500)
    raw.prepare('INSERT INTO accounts VALUES(?,?)').run(rejectedOwner, 700)
    const insert = raw.prepare('INSERT INTO charges VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
    insert.run('old-settled-1', mainOwner, 1000, 'primary', 'settled', 1, 'writer',
      'fixture-task', 10, 5, 15, 1001)
    insert.run('old-unknown-1', mainOwner, 2000, 'primary', 'unknown', 1, null,
      'fixture-task', null, null, null, null)
    // 旧唯一索引下每台设备至多一行非 settled，故 rejected 行归另一设备。
    insert.run('old-rejected-1', rejectedOwner, 3000, 'primary', 'rejected', 1, 'writer',
      'fixture-task', null, null, null, 3001)
    raw.close()
    raw = null

    ledger = openLedger(file)
    assert.equal(ledger.balance(mainOwner).balance_tokens, 500)
    assert.equal(ledger.balance(mainOwner).pending, 'unknown')
    assert.deepEqual(ledger.balance(mainOwner).last.map(row => row.state), ['unknown', 'settled'])
    assert.equal(ledger.balance(rejectedOwner).balance_tokens, 700)
    assert.equal(ledger.balance(rejectedOwner).pending, undefined)
    assert.equal(ledger.balance(rejectedOwner).last[0].state, 'rejected')
    // 旧库没有设备公钥：升级后要重新兑换激活，旧余额仍留在账上。
    assert.equal(ledger.activation(mainOwner).state, 'unactivated')
    assert.deepEqual(ledger.pending().map(row => row.call), ['old-unknown-1'])
    assert.deepEqual({ ...ledger.taskUsage(mainOwner, 'fixture-task') }, { tokens: null, paid: null, pending: 1 })
    deviceClient(ledger, mainCredential).redeem(ledger.issue(1,'test'))
    ledger.adjust(mainOwner, -100_000_000, 'operator', '旧余额原样保留')
    assert.equal(ledger.activation(mainOwner).state, 'active')
    assert.equal(ledger.balance(mainOwner).balance_tokens, 500)
    assert.deepEqual(ledger.begin(mainOwner, 'old-unknown-1', 'primary', 'fixture-task'),
      { state: 'unknown', send: false })
    assert.deepEqual(ledger.begin(mainOwner, 'old-settled-1', 'primary', 'fixture-task'),
      { state: 'settled', send: false })

    ledger.reconcile('old-unknown-1', { input: 20, output: 5 }, 'writer-v2')
    assert.equal(ledger.balance(mainOwner).balance_tokens, 475)
    assert.deepEqual(ledger.begin(mainOwner, 'old-unknown-1', 'primary', 'fixture-task'),
      { state: 'settled', send: false, receipt: { status: 'written', slot: 'primary',
        requested: 'writer-v2', reported: 'writer-v2', usage: { input: 20, output: 5 } } })
    assert.equal(ledger.balance(mainOwner).balance_tokens, 475)
    assert.equal(ledger.balance(mainOwner).pending, undefined)
    assert.deepEqual(ledger.begin(mainOwner, 'after-upgrade-1', 'primary', 'fixture-task'),
      { state: 'running', send: true })
    ledger.reject(mainOwner, 'after-upgrade-1', 'writer')
    ledger.close()
    ledger = null

    const readIndexSql = () => {
      const db = new DatabaseSync(file)
      try {
        return db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='one_active'").get()?.sql
      } finally { db.close() }
    }
    const sqlAfterUpgrade = readIndexSql()
    assert.match(sqlAfterUpgrade, /rejected/)
    const receiptColumnCount = () => {
      const db = new DatabaseSync(file)
      try {
        return db.prepare('PRAGMA table_info(charges)').all()
          .filter(row => row.name === 'receipt').length
      } finally { db.close() }
    }
    assert.equal(receiptColumnCount(), 1)
    ledger = openLedger(file)
    ledger.close()
    ledger = null
    assert.equal(readIndexSql(), sqlAfterUpgrade)
    assert.equal(receiptColumnCount(), 1)
  } finally {
    try { raw?.close() } catch {}
    try { ledger?.close() } catch {}
    removeTempDirectory(root, directory)
  }
})

test('#306 日记有稿回放原文，日记缺稿重放记 unverified 不重发不保存', async () => {
  const project = randomUUID()
  const operation = randomUUID()
  const originalText = '林夏把票放进窗缝，雨声压住站台。'
  let providerCalls = 0
  const provider = async (request, onText) => {
    providerCalls++
    await onText(originalText)
    return { status: 'written', slot: 'primary', requested: 'writer', reported: 'writer-v2',
      usage: { input: 10, output: 5 } }
  }
  const memoryShelf = createMemoryShelf()
  const saves = []
  const shelf = async cmd => {
    if (cmd.action === 'save' || cmd.action === 'restore') saves.push(cmd.action)
    if (cmd.action === 'list')
      return { ok: true, value: [{ id: project, title: '末班车', market: 'CN' }] }
    return memoryShelf(cmd)
  }
  const journalWithText = openJournal(':memory:')
  const journalMissingText = openJournal(':memory:')
  const textOf = events => events.filter(event => event.type === 'TEXT_MESSAGE_CONTENT')
    .map(event => event.delta).join('')
  try {
    await withGateway(async ({ ledger, clientA }) => {
      await clientA.redeem(ledger.issue(1,'test'))
      const req = { project, season: 1, part: 1, kind: 'compose', revision: 0, after: null,
        operation, prompt: '写第一集开场。' }
      const key = { project, season: 1 }

      const agent = studioAgent({ shelf, journal: journalWithText, write: clientA.write })
      const firstEvents = []
      await agent.run(req, event => firstEvents.push(event))
      const firstTurn = journalWithText.last(key, 1)
      assert.equal(firstTurn.operation, operation)
      assert.equal(firstTurn.state, 'written')
      assert.equal(firstTurn.body, originalText)
      assert.deepEqual(firstTurn.meta.usage, { input: 10, output: 5 })
      assert.equal(providerCalls, 1)
      assert.equal(firstEvents.some(event => event.type === 'RUN_FINISHED'), true)
      assert.equal((await clientA.balance()).balance, 100_000_000 - 15)

      const replayEvents = []
      await agent.run(req, event => replayEvents.push(event))
      assert.equal(textOf(replayEvents), originalText)
      assert.equal(providerCalls, 1)
      assert.equal(journalWithText.page(key, 1).length, 1)
      const reopenedAgent = studioAgent({ shelf, journal: journalWithText, write: clientA.write })
      const reopenedEvents = []
      await reopenedAgent.run(req, event => reopenedEvents.push(event))
      assert.equal(textOf(reopenedEvents), originalText)
      assert.equal(providerCalls, 1)
      assert.equal(journalWithText.page(key, 1).length, 1)

      const missingAgent = studioAgent({ shelf, journal: journalMissingText, write: clientA.write })
      const missingEvents = []
      await missingAgent.run(req, event => missingEvents.push(event))
      assert.equal(textOf(missingEvents), '')
      assert.equal(missingEvents.some(event => event.type === 'RUN_FINISHED'), false)
      assert.equal(missingEvents.some(event => event.type === 'RUN_ERROR' && event.code === 'unverified'), true)
      assert.equal(providerCalls, 1)
      assert.equal((await clientA.balance()).balance, 100_000_000 - 15)
      assert.equal(journalMissingText.page(key, 1).length, 1)
      const unverified = journalMissingText.last(key, 1)
      assert.equal(unverified.operation, operation)
      assert.equal(unverified.state, 'unverified')
      assert.equal(unverified.body, '')
      assert.equal(unverified.meta.proposal, undefined)
      assert.deepEqual(unverified.meta.usage, { input: 10, output: 5 })
      assert.equal(unverified.meta.route, 'primary')
      assert.equal(unverified.meta.requested, 'writer')
      assert.equal(unverified.meta.model, 'writer-v2')

      await missingAgent.run(req, () => {})
      assert.equal(providerCalls, 1)
      assert.equal(journalMissingText.page(key, 1).length, 1)
      assert.equal(journalMissingText.last(key, 1).state, 'unverified')

      const freshAgent = studioAgent({ shelf, journal: journalMissingText, write: clientA.write })
      await freshAgent.run(req, () => {})
      assert.equal(providerCalls, 1)
      assert.equal(journalMissingText.page(key, 1).length, 1)
      const roomTurn = freshAgent.room({ project, season: 1, part: 1 }).turns
        .find(turn => turn.operation === operation)
      assert.equal(roomTurn.state, 'unverified')
      assert.equal(roomTurn.body, '')

      await assert.rejects(freshAgent.accept({ project, season: 1, part: 1, operation }),
        /操作与当前作品不一致/)
      assert.deepEqual(saves, [])
      const page = (await shelf({ action: 'read', target: { project, season: 1, episode: 1 } })).value
      assert.equal(page.status, 'empty')
      assert.equal(page.text, '')
    }, undefined, { provider })
  } finally {
    journalWithText.close()
    journalMissingText.close()
  }
})

test('#306 首次空正文不改态走 empty_candidate，重放空正文才落 unverified', async () => {
  const project = randomUUID()
  const key = { project, season: 1 }
  const credential = credentialOf('f')
  const owner = ownerOf(credential)
  let providerCalls = 0
  // 假 provider：只交空白正文，全程零真实请求、零读凭据、零费用。
  const provider = async () => {
    providerCalls++
    return { status: 'written', slot: 'primary', requested: 'writer', reported: 'writer-v2',
      usage: { input: 10, output: 5 } }
  }
  const memoryShelf = createMemoryShelf()
  const saves = []
  const shelf = async cmd => {
    if (cmd.action === 'save' || cmd.action === 'restore') saves.push(cmd.action)
    if (cmd.action === 'list')
      return { ok: true, value: [{ id: project, title: '末班车', market: 'CN' }] }
    return memoryShelf(cmd)
  }
  const ledger = openLedger(':memory:')
  const device = deviceClient(ledger, credential, provider)
  const operation = randomUUID()
  const req = { project, season: 1, part: 1, kind: 'compose', revision: 0, after: null,
    operation, prompt: '写第一集开场。' }
  const firstJournal = openJournal(':memory:')
  const replayJournal = openJournal(':memory:')
  try {
    device.redeem(ledger.issue(1,'test'))
    assert.equal(ledger.balance(owner).balance_tokens, 100_000_000)

    // 首次 written 回执正文为空：会话不改态，正文如实留空。
    const firstAgent = studioAgent({ shelf, journal: firstJournal, write: device.write })
    const firstEvents = []
    await firstAgent.run(req, event => firstEvents.push(event))
    assert.equal(providerCalls, 1)
    const firstTurn = firstJournal.last(key, 1)
    assert.equal(firstTurn.state, 'written')
    assert.equal(firstTurn.body, '')
    assert.deepEqual(firstTurn.meta.usage, { input: 10, output: 5 })
    assert.equal(firstEvents.some(event => event.type === 'RUN_FINISHED'), true)
    assert.equal(ledger.balance(owner).balance_tokens, 100_000_000 - 15)

    // 后续采用走既有 empty_candidate 文案：不冒充成稿、不锁死、不重复请求。
    const refused = await firstAgent.accept({ ...key, part: 1, operation })
    assert.equal(refused.ok, false)
    assert.equal(refused.value.code, 'empty_candidate')
    assert.match(refused.value.message, /没有新正文/)
    assert.equal(providerCalls, 1)
    assert.deepEqual(saves, [])
    assert.equal(ledger.balance(owner).balance_tokens, 100_000_000 - 15)

    // 权威重放且正文为空：落 unverified，不重发、不保存、不采纳。
    const replayAgent = studioAgent({ shelf, journal: replayJournal, write: device.write })
    const replayEvents = []
    await replayAgent.run(req, event => replayEvents.push(event))
    assert.equal(providerCalls, 1)
    assert.equal(replayEvents.some(event => event.type === 'RUN_FINISHED'), false)
    assert.equal(replayEvents.some(event => event.type === 'RUN_ERROR' && event.code === 'unverified'), true)
    const replayedTurn = replayJournal.last(key, 1)
    assert.equal(replayedTurn.state, 'unverified')
    assert.equal(replayedTurn.body, '')
    assert.deepEqual(replayedTurn.meta.usage, { input: 10, output: 5 })
    assert.equal(replayedTurn.meta.route, 'primary')
    assert.equal(replayedTurn.meta.requested, 'writer')
    assert.equal(replayedTurn.meta.model, 'writer-v2')
    await assert.rejects(replayAgent.accept({ ...key, part: 1, operation }), RangeError)
    assert.deepEqual(saves, [])
    assert.equal(ledger.balance(owner).balance_tokens, 100_000_000 - 15)
  } finally {
    firstJournal.close()
    replayJournal.close()
    ledger.close()
  }
})

test('#285 非 Sub2API 主机同名码与嵌套冒充中间件码仍记待核，新操作并发停用', async t => {
  for (const [label, primaryBase, body, operation] of [
    ['other-host', 'https://other.example/v1',
      JSON.stringify({ code: 'INSUFFICIENT_BALANCE', message: 'x' }), 'other-host-1'],
    ['nested-spoof', 'https://api.limingai.top/v1',
      JSON.stringify({ error: { code: 'INSUFFICIENT_BALANCE', message: 'x' } }), 'nested-spoof-1'],
  ]) {
    const modelsDirectory = createTempDirectory(root, 'gateway-models-')
    t.after(() => removeTempDirectory(root, modelsDirectory))
    const control = supplier()
    let transportCalls = 0
    const transport = () => {
      transportCalls++
      return new Response(body, { status: 403, headers: { 'content-type': 'application/json' } })
    }
    const provider = await openModels({ file: writeModelsFile(modelsDirectory, primaryBase), transport, readKey })
    await withGateway(async ({ ledger, credentialA, clientA }) => {
      await clientA.redeem(ledger.issue(1,'test'))
      const request = { ...task, operation, task: 'task-' + label }
      const rejected = await clientA.write(request, () => assert.fail('不符形状的拒绝不得当作未计费'))
      assert.equal(rejected.status, 'rejected', label)
      assert.equal(rejected.http, 403, label)
      assert.equal(rejected.usage, null, label)
      assert.equal(transportCalls, 1, label)
      const balance = await clientA.balance()
      assert.equal(balance.balance, 100_000_000, label)
      assert.equal(balance.pending, 'unknown', label)
      assert.equal(balance.last[0].state, 'unknown', label)
      assert.deepEqual({ ...await clientA.taskUsage(request.task) },
        { tokens: null, paid: null, pending: 1 }, label)
      await assert.rejects(clientA.write({ ...request, operation: operation + '-next' },
        () => assert.fail('待核期间不得新发')), /设备并发超限，激活已停用，请联系管理员。/, label)
      assert.equal(ledger.activation(ownerOf(credentialA)).state, 'revoked', label)
      assert.equal(ledger.auditEvents({ action: 'anomaly_disable' }).length, 1, label)
      assert.equal(transportCalls, 1, label)
      assert.equal(control.calls.length, 0, label)
    }, control, { provider })
  }
})
