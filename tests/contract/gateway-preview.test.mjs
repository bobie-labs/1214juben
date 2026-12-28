import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parsePreviewArgs } from '../../ops/preview/options.mjs'
import { openAssistant } from '../../ops/preview/assistant.mjs'
import { startPreview } from '../../ops/preview/host.mjs'
import { GatewayUnavailable, newDeviceCredential, openGatewayClient } from '../../ops/preview/gateway-client.mjs'
import { deviceCredential, deviceIdentity } from '../../apps/desktop/local/windows-device.mjs'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'
import { startGateway } from '../../apps/gateway/src/http/server.mjs'
import { isPublicBusinessMessage, publicErrorMessage } from '../../apps/gateway/src/http/protocol.mjs'
import { createTempDirectory, removeTempDirectory } from '../../ops/verify/temp.mjs'
import { fixture } from './goal-book.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const windows = process.platform === 'win32'
const loopback = 'http://127.0.0.1:42001'

function tempDir(t, prefix) {
  const dir = createTempDirectory(root, prefix)
  t.after(() => removeTempDirectory(root, dir))
  return dir
}

function post(origin, path, body) {
  return fetch(origin + path, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Studio-Request': 'desktop' },
    body: JSON.stringify(body),
  })
}

function supplier() {
  const calls = []
  const waiting = []
  function provider(request, onText) {
    const call = {
      request,
      release: Promise.withResolvers(),
      async write(text) { await onText(text) },
    }
    calls.push(call)
    for (const wake of waiting.splice(0)) wake()
    return new Promise((resolve, reject) => {
      const abort = () => reject(new Error('aborted'))
      if (request.signal?.aborted) return reject(new Error('aborted'))
      request.signal?.addEventListener('abort', abort, { once: true })
      call.release.promise.then(receipt => {
        request.signal?.removeEventListener('abort', abort)
        resolve(receipt)
      }, reject)
    })
  }
  return {
    calls, provider,
    async waitCall(index) {
      while (!calls[index]) await new Promise(resolve => waiting.push(resolve))
      return calls[index]
    },
  }
}

test('J84 操作员命令行显式选择独立网关，旧入口保留并拒绝混用、额外参数和回环外地址', () => {
  assert.deepEqual(parsePreviewArgs(['studio-local.exe', 'books'], {}),
    { bin: 'studio-local.exe', root: 'books', researchDir: undefined })
  assert.deepEqual(parsePreviewArgs(['studio-local.exe', 'books', 'research'], {}),
    { bin: 'studio-local.exe', root: 'books', researchDir: 'research' })
  assert.deepEqual(parsePreviewArgs(['studio-local.exe', 'books', '--gateway', loopback, '--device', 'device-dir'], {}),
    { bin: 'studio-local.exe', root: 'books', researchDir: undefined, gateway: loopback, device: 'device-dir' })
  assert.deepEqual(parsePreviewArgs(['studio-local.exe', 'books', '--gateway', loopback + '/v1', '--device', 'device-dir'], {}),
    { bin: 'studio-local.exe', root: 'books', researchDir: undefined, gateway: loopback + '/v1', device: 'device-dir' })
  assert.deepEqual(parsePreviewArgs(['--gateway', loopback, '--device', 'device-dir', 'studio-local.exe', 'books', 'research'], {}),
    { bin: 'studio-local.exe', root: 'books', researchDir: 'research', gateway: loopback, device: 'device-dir' })
  assert.deepEqual(parsePreviewArgs(['studio-local.exe', 'books'], { STUDIO_GATEWAY: loopback }),
    { bin: 'studio-local.exe', root: 'books', researchDir: undefined })
  assert.deepEqual(parsePreviewArgs(['studio-local.exe', 'base/作品', '--gateway', loopback, '--device', 'base/设备'], {}),
    { bin: 'studio-local.exe', root: 'base/作品', researchDir: undefined, gateway: loopback, device: 'base/设备' })
  for (const [rootPath, devicePath] of [
    ['books', 'books'], ['books', 'books/device'], ['books', '.'], ['books', './books'],
    ['books', 'books/../books'], ['base/作品', 'base'],
  ]) {
    assert.throws(() => parsePreviewArgs(['bin', rootPath, '--gateway', loopback, '--device', devicePath], {}),
      /凭据目录必须与作品目录独立/, rootPath + ' / ' + devicePath)
  }

  for (const origin of [
    'http://localhost:42001', 'https://127.0.0.1:42001', 'http://127.0.0.1:42001/v2',
    'http://127.0.0.1:42001/v1/',
    'http://user:pass@127.0.0.1:42001', 'http://127.0.0.1', 'http://127.0.0.1:0',
    'http://127.0.0.1:65536', 'http://[::1]:42001', 'http://192.168.1.2:42001', 'not-an-address',
  ]) {
    assert.throws(() => parsePreviewArgs(['bin', 'books', '--gateway', origin, '--device', 'device-dir'], {}), /本机回环/, origin)
  }
  for (const [argv, env, pattern] of [
    [['bin', 'books', '--gateway', loopback], {}, /同时指定/],
    [['bin', 'books', '--device', 'device-dir'], {}, /同时指定/],
    [['bin', 'books', '--gateway', loopback, '--device', 'device-dir'], { STUDIO_CREDITS_DIR: 'ledger-dir' }, /同时配置/],
    [['bin', 'books', '--gateway', loopback, '--device', 'device-dir'], { STUDIO_MODELS_FILE: 'models.md' }, /同时配置/],
    [['bin', 'books', '--gateway'], {}, /--gateway/],
    [['bin', 'books', '--device', '--gateway', loopback], {}, /--device/],
    [['bin', 'books', '--gateway', loopback, '--gateway', loopback, '--device', 'device-dir'], {}, /只能指定一次/],
    [['bin', 'books', '--device', 'a', '--device', 'b', '--gateway', loopback], {}, /只能指定一次/],
    [['bin', 'books', '--gateway', loopback, '--device', 'device-dir', '--other'], {}, /无法识别/],
    [['bin', 'books', 'research', 'extra'], {}, /作品库程序/],
  ]) {
    assert.throws(() => parsePreviewArgs(argv, env), pattern, argv.join(' '))
  }

  for (const [argv, env, pattern] of [
    [['studio-local.exe', 'books', '--gateway', 'http://localhost:42001', '--device', 'device-dir'], {}, /本机回环/],
    [['studio-local.exe', 'books', '--gateway', loopback, '--device', 'device-dir'],
      { ...process.env, STUDIO_MODELS_FILE: 'models.md' }, /同时配置/],
    [['studio-local.exe', 'books', '--gateway', loopback, '--device', 'books'], {}, /凭据目录必须与作品目录独立/],
  ]) {
    const result = spawnSync(process.execPath, ['ops/preview/studio.mjs', ...argv], {
      cwd: root, env, encoding: 'utf8', windowsHide: true, timeout: 10000,
    })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, pattern)
  }
})

test('J84 目录独立检查核验真实路径，拒绝经 junction 重叠、未创建子目录与坏链或普通文件路径',
  { skip: !windows, timeout: 30000 }, async t => {
    const base = tempDir(t, 'preview-links-')
    const books = join(base, 'books')
    const nested = join(books, 'sub')
    const opaque = join(base, 'opaque')
    const empty = join(base, 'device')
    const plainFile = join(base, 'plain-file')
    const broken = join(base, 'broken')
    mkdirSync(nested, { recursive: true })
    mkdirSync(empty)
    writeFileSync(plainFile, 'not a directory')
    symlinkSync(books, opaque, 'junction')
    symlinkSync(join(base, 'missing'), broken, 'junction')

    const freshDevice = join(base, 'new-device')
    assert.deepEqual(parsePreviewArgs(['studio-local.exe', books, '--gateway', loopback, '--device', empty], {}),
      { bin: 'studio-local.exe', root: books, researchDir: undefined, gateway: loopback, device: empty })
    assert.deepEqual(parsePreviewArgs(['studio-local.exe', books, '--gateway', loopback, '--device', freshDevice], {}),
      { bin: 'studio-local.exe', root: books, researchDir: undefined, gateway: loopback, device: freshDevice })

    const overlap = /凭据目录必须与作品目录独立/
    const unverifiedPath = /无法核实凭据目录与作品目录的真实路径/
    const rejections = [
      [books, opaque, overlap],
      [books, join(opaque, 'device'), overlap],
      [books, join(opaque, 'new', 'device'), overlap],
      [opaque, join(books, 'device'), overlap],
      [nested, opaque, overlap],
      [join(opaque, 'sub'), books, overlap],
      [books, broken, unverifiedPath],
      [books, join(broken, 'device'), unverifiedPath],
      [broken, empty, unverifiedPath],
      [books, plainFile, unverifiedPath],
      [plainFile, empty, unverifiedPath],
      [books, join(plainFile, 'device'), unverifiedPath],
    ]
    for (const [rootPath, devicePath, pattern] of rejections) {
      assert.throws(() => parsePreviewArgs(['studio-local.exe', rootPath, '--gateway', loopback, '--device', devicePath], {}),
        pattern, rootPath + ' / ' + devicePath)
    }

    for (const [rootPath, devicePath, pattern] of rejections) {
      const result = spawnSync(process.execPath, ['ops/preview/studio.mjs', 'studio-local.exe', rootPath,
        '--gateway', loopback, '--device', devicePath], { cwd: root, env: {}, encoding: 'utf8', windowsHide: true, timeout: 10000 })
      assert.notEqual(result.status, 0, devicePath)
      assert.match(result.stderr, pattern, devicePath)
    }

    const shelf = async () => ({ ok: true, value: {} })
    for (const [rootPath, devicePath, pattern] of rejections) {
      let assistant, failure
      try {
        assistant = await openAssistant(shelf, rootPath, undefined, undefined, { origin: loopback, device: devicePath })
      } catch (error) { failure = error }
      await assistant?.close()
      assert.ok(failure instanceof RangeError, devicePath)
      assert.match(failure.message, pattern, devicePath)
    }
    assert.equal(existsSync(join(books, 'device')), false)
    assert.equal(existsSync(join(books, 'device', 'device-v1.bin')), false)
    assert.equal(existsSync(join(empty, 'device-v1.bin')), false)
    assert.deepEqual(readdirSync(books), ['sub'])
    assert.deepEqual(readdirSync(nested), [])
    assert.deepEqual(readdirSync(empty), [])

    let assistant
    try {
      assistant = await openAssistant(shelf, books, undefined, undefined, { origin: loopback, device: empty })
      assert.equal(existsSync(join(empty, 'device-v1.bin')), true)
      assert.equal(existsSync(join(books, 'device-v1.bin')), false)
    } finally {
      await assistant?.close()
    }
  })

test('J84 预览只转达网关白名单业务拒绝，任意响应文案不出现，断网不冒充零积分', async t => {
  let mode = 'bound'
  const server = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      if (mode === 'offline') return res.destroy()
      const message = mode === 'bound' ? '兑换码已绑定另一台电脑。' : '秘密响应文案 SECRET_RESPONSE'
      res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ message }))
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => {
    server.closeAllConnections()
    server.close(resolve)
  }))
  const origin = 'http://127.0.0.1:' + server.address().port
  const credential = newDeviceCredential()
  const client = openGatewayClient({ origin, credential })
  const errors = []
  t.mock.method(console, 'error', (...args) => errors.push(args.map(String).join(' ')))
  const host = await startPreview({ shelf: async () => ({ ok: true, value: {} }), credits: client })
  t.after(host.close)

  const bound = await post(host.origin, '/api/credits', { voucher: 'a'.repeat(32) })
  assert.equal(bound.status, 409)
  assert.deepEqual(await bound.json(), { message: '兑换码已绑定另一台电脑。' })
  assert.equal(errors.length, 0)

  mode = 'arbitrary'
  await assert.rejects(client.redeem('a'.repeat(32)), error =>
    !String(error.message).includes('SECRET_RESPONSE') && /网关请求未完成/.test(error.message))
  const arbitrary = await post(host.origin, '/api/credits', { voucher: 'a'.repeat(32) })
  assert.equal(arbitrary.status, 503)
  const arbitraryText = await arbitrary.text()
  assert.doesNotMatch(arbitraryText, /SECRET_RESPONSE|余额.*0|enabled|作品库/)
  assert.match(arbitraryText, /积分服务暂时无法响应/)

  mode = 'offline'
  const offline = await post(host.origin, '/api/credits', {})
  assert.equal(offline.status, 503)
  const offlineText = await offline.text()
  assert.match(offlineText, /积分服务暂时无法响应/)
  assert.doesNotMatch(offlineText, /余额.*0|enabled|作品库/)
  const all = [arbitraryText, offlineText, ...errors].join('\n')
  assert.equal(all.includes(credential), false)
})

test('J84 业务拒绝清单只在协议一处维护，服务端仍只认 RangeError，客户端不接收任意文案', () => {
  assert.equal(isPublicBusinessMessage('兑换码已绑定另一台电脑。'), true)
  assert.equal(isPublicBusinessMessage('任意响应文案'), false)
  assert.equal(isPublicBusinessMessage(undefined), false)
  assert.equal(publicErrorMessage(new RangeError('兑换码已绑定另一台电脑。')), '兑换码已绑定另一台电脑。')
  assert.equal(publicErrorMessage(new Error('兑换码已绑定另一台电脑。')), null)
  assert.equal(publicErrorMessage(new RangeError('任意响应文案')), null)
})

test('J174 正式 /api/write 接受 written 的待核用量和有效用量', async t => {
  const receipts = new Map([
    ['write-unknown', { status:'written', slot:'primary', requested:'writer', reported:'writer-v2', usage:null }],
    ['write-settled', { status:'written', slot:'primary', requested:'writer', reported:'writer-v2',
      usage:{ input:5, output:2 } }],
  ])
  const gateway = createServer(async (req, res) => {
    if (req.url === '/v1/challenge') {
      req.resume()
      res.writeHead(200, { 'Content-Type':'application/json; charset=utf-8' })
      res.end(JSON.stringify({ id:'api-write-contract', nonce:'d'.repeat(32), expires_at:Date.now() + 60_000 }))
      return
    }
    if (req.url !== '/v1/write') {
      req.resume()
      res.writeHead(404)
      res.end()
      return
    }
    const body = JSON.parse(Buffer.concat(await (async () => {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      return chunks
    })()).toString('utf8'))
    const receipt = receipts.get(body.operation)
    assert.ok(receipt, body.operation)
    res.writeHead(200, { 'Content-Type':'text/event-stream; charset=utf-8' })
    res.end('event: delta\ndata: {"text":"正文"}\n\nevent: receipt\ndata: ' + JSON.stringify(receipt) + '\n\n')
  })
  gateway.listen(0, '127.0.0.1')
  await once(gateway, 'listening')
  t.after(() => new Promise(resolve => {
    gateway.closeAllConnections()
    gateway.close(resolve)
  }))
  const client = openGatewayClient({ origin:'http://127.0.0.1:' + gateway.address().port, credential:newDeviceCredential() })
  const events = []
  const agent = {
    async run(request, send) {
      const receipt = await client.write({ operation:request.operation, task:request.task,
        messages:[{ role:'user', content:request.prompt }], maxTokens:32 }, text => send({ type:'delta', text }, 1))
      send({ type:'receipt', receipt }, 2)
    },
  }
  const host = await startPreview({ shelf:async () => ({ ok:true, value:{} }), agent, credits:client })
  t.after(host.close)
  for (const operation of receipts.keys()) {
    const response = await post(host.origin, '/api/write', {
      operation, task:operation, prompt:'写一段正文。', kind:'talk', project:randomUUID(), season:1,
    })
    assert.equal(response.status, 200, operation)
    const text = await response.text()
    const data = text.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)))
    assert.deepEqual(data.map(event => event.type), ['delta', 'receipt'], operation)
    assert.equal(data[1].receipt.status, 'written', operation)
    assert.deepEqual(data[1].receipt.usage, receipts.get(operation).usage, operation)
    events.push(text)
  }
  assert.equal(events.join('\n').includes('RUN_ERROR'), false)
})

test('J84 Windows 设备凭据沿用同一受保护 32 字节，旧 deviceIdentity 摘要不变且磁盘不露明文',
  { skip: !windows }, t => {
    const dir = tempDir(t, 'device-')
    const credential = deviceCredential(dir)
    assert.match(credential, /^[0-9a-f]{64}$/)
    const owner = deviceIdentity(dir)
    assert.equal(owner, createHash('sha256').update(Buffer.from(credential, 'hex')).digest('hex'))
    assert.equal(deviceCredential(dir), credential)
    assert.equal(deviceIdentity(dir), owner)
    assert.deepEqual(readdirSync(dir), ['device-v1.bin'])
    const stored = readFileSync(join(dir, 'device-v1.bin'))
    assert.equal(stored.includes(Buffer.from(credential, 'hex')), false)
    assert.equal(stored.includes(Buffer.from(credential, 'utf8')), false)
    assert.equal(stored.equals(Buffer.from(credential, 'hex')), false)
  })

test('J84 独立网关经 openAssistant 原组合接入预览，兑换、流式用量、同号重放、断服和响应均守住边界',
  { skip: !windows, timeout: 20000 }, async t => {
    const work = tempDir(t, 'preview-work-')
    const service = tempDir(t, 'preview-service-')
    const device = tempDir(t, 'preview-device-')
    const books = join(work, 'books')
    mkdirSync(books)
    const credential = deviceCredential(device)
    const owner = deviceIdentity(device)
    const otherCredential = newDeviceCredential()
    const ledger = openLedger(join(service, 'gateway.sqlite'))
    const control = supplier()
    const gateway = await startGateway({ ledger, provider: control.provider })
    const other = openGatewayClient({ origin: gateway.origin, credential: otherCredential })
    const project = randomUUID()
    const shelfCalls = []
    const shelf = async request => {
      shelfCalls.push(request.action)
      if (request.action === 'catalog') return { ok: true, value: [{ project: { id: project, title: '末班车', market: 'CN' }, updated_ms: 0, entries: [] }] }
      if (request.action === 'list') return { ok: true, value: [{ id: project, title: '末班车', market: 'CN' }] }
      if (request.action === 'read') return { ok: true, value: { status: 'empty', revision: { number: 0 }, text: '' } }
      if (request.action === 'episodes') return { ok: true, value: [] }
      return { ok: true, value: {} }
    }
    const responses = []
    const logs = []
    const saved = { error: console.error, warn: console.warn, log: console.log }
    for (const key of Object.keys(saved)) console[key] = (...args) => logs.push(args.map(String).join(' '))
    let assistant, host
    try {
      assistant = await openAssistant(shelf, books, undefined, undefined, { origin: gateway.origin, device })
      host = await startPreview({ shelf, agent: assistant.agent, credits: assistant.credits })
      const creditsPost = async body => {
        const response = await post(host.origin, '/api/credits', body)
        responses.push(await response.clone().text())
        return response
      }
      const send = async (path, body) => {
        const response = await post(host.origin, path, body)
        const text = await response.text()
        responses.push(text)
        return { response, text }
      }

      const fresh = await creditsPost({})
      assert.equal(fresh.status, 200)
      assert.deepEqual(await fresh.json(), { enabled: true, activated: false, balance: 0, last: [] })

      const otherCode = ledger.issue(1,'test')
      assert.equal((await other.redeem(otherCode)).added, 100_000_000)
      const bound = await creditsPost({ voucher: otherCode })
      assert.equal(bound.status, 409)
      assert.deepEqual(await bound.json(), { message: '兑换码已绑定另一台电脑。' })

      const malformed = await creditsPost({ voucher: 'not-a-code' })
      assert.equal(malformed.status, 409)
      assert.deepEqual(await malformed.json(), { message: '请核对兑换码。' })

      const missing = await creditsPost({ voucher: 'f'.repeat(32) })
      assert.equal(missing.status, 409)
      assert.deepEqual(await missing.json(), { message: '没有找到这个兑换码。' })

      const code = ledger.issue(1,'test')
      const paid = await creditsPost({ voucher: code })
      assert.equal(paid.status, 200)
      const record = await paid.json()
      assert.deepEqual([record.enabled, record.activated, record.added, record.balance],
        [true, true, 100_000_000, 100_000_000])
      const replayCode = await creditsPost({ voucher: code })
      assert.equal(replayCode.status, 200)
      assert.deepEqual([(await replayCode.json()).added, (await other.balance()).activated], [0, true])
      assert.equal((await other.balance()).balance, 100_000_000)

      const request = {
        project, season: 1, kind: 'talk', operation: randomUUID(), prompt: '姐妹俩坐末班车。', after: null,
      }
      const writing = await post(host.origin, '/api/write', request)
      assert.equal(writing.status, 200)
      const reader = writing.body.getReader()
      const decoder = new TextDecoder()
      let text = ''
      let ended = false
      const readUntil = async (check, label) => {
        const started = Date.now()
        while (!check()) {
          if (ended) throw new Error('预览流提前结束：' + label)
          if (Date.now() - started > 4000) throw new Error('等待预览流超时：' + label)
          const { done, value } = await reader.read()
          if (done) { ended = true; break }
          text += decoder.decode(value, { stream: true })
        }
        if (!check()) throw new Error('预览流没有出现：' + label)
      }
      const finish = async () => {
        while (!ended) {
          const { done, value } = await reader.read()
          if (done) { ended = true; break }
          text += decoder.decode(value, { stream: true })
        }
        text += decoder.decode()
        responses.push(text)
      }
      const call = await control.waitCall(0)
      assert.equal(call.request.messages.at(-1).content, request.prompt)
      await call.write('妹妹捏紧车票，')
      await readUntil(() => text.includes('妹妹捏紧车票，'), '第一段文字')
      assert.equal(ended, false)
      const mid = await assistant.credits.balance()
      assert.equal(mid.balance, 100_000_000)
      assert.equal(mid.pending, 'running')
      await call.write('她是怕姐姐看见谁的名字？')
      call.release.resolve({
        status: 'written', slot: 'primary', requested: 'writer', reported: 'writer-v2',
        usage: { input: 20, output: 6 },
      })
      await finish()
      assert.match(text, /RUN_STARTED/)
      assert.match(text, /RUN_FINISHED/)
      assert.doesNotMatch(text, /RUN_ERROR/)
      const settled = await assistant.credits.balance()
      assert.equal(settled.balance, 99_999_974)
      assert.equal(settled.pending, undefined)
      assert.deepEqual([settled.last[0].state, settled.last[0].input, settled.last[0].output, settled.last[0].model],
        ['settled', 20, 6, 'writer-v2'])
      assert.equal(ledger.balance(owner).balance_tokens, 99_999_974)
      assert.equal(control.calls.length, 1)

      const replay = await send('/api/write', request)
      assert.equal(replay.response.status, 200)
      assert.match(replay.text, /妹妹捏紧车票，.*她是怕姐姐看见谁的名字？/s)
      assert.match(replay.text, /RUN_FINISHED/)
      assert.equal(control.calls.length, 1)
      assert.equal((await assistant.credits.balance()).balance, 99_999_974)

      await gateway.close()
      await ledger.close()
      const shelfDown = await send('/api/shelf', { action: 'catalog' })
      assert.equal(shelfDown.response.status, 200)
      assert.deepEqual(JSON.parse(shelfDown.text), [{ project: { id: project, title: '末班车', market: 'CN' }, updated_ms: 0, entries: [] }])
      assert.ok(shelfCalls.includes('catalog'))

      const offline = await creditsPost({})
      assert.equal(offline.status, 503)
      const notice = await offline.text()
      assert.match(notice, /积分服务暂时无法响应/)
      assert.doesNotMatch(notice, /作品库|余额.*0|enabled/)

      const stopped = await send('/api/write', {
        ...request, operation: randomUUID(), prompt: '网关停了。', after: request.operation,
      })
      assert.equal(stopped.response.status, 200)
      assert.match(stopped.text, /RUN_ERROR/)
      assert.doesNotMatch(stopped.text, /RUN_FINISHED/)
      assert.equal(control.calls.length, 1)
      assert.equal(existsSync(join(books, 'gateway.sqlite')), false)

      const output = responses.join('\n') + '\n' + logs.join('\n')
      assert.equal(output.includes(credential), false)
      assert.equal(output.includes(owner), false)
      assert.equal(output.includes(otherCredential), false)
      assert.equal(existsSync(join(work, 'gateway.sqlite')), false)
    } finally {
      Object.assign(console, saved)
      await host?.close()
      await assistant?.close()
      await gateway.close()
      try { ledger.close() } catch {}
    }
  })

test('#349 独立网关余额读回经 connectGateway 写入激活投影', async t => {
  const work = tempDir(t, 'activation-work-')
  const service = tempDir(t, 'activation-service-')
  const device = tempDir(t, 'activation-device-')
  const shelf = async () => ({ ok: true, value: {} })
  const ledger = openLedger(join(service, 'gateway.sqlite'))
  const control = supplier()
  const gateway = await startGateway({ ledger, provider: control.provider })
  let assistant
  try {
    assistant = await openAssistant(shelf, work, undefined, undefined, { origin: gateway.origin, device })
    const account = await assistant.credits.balance()
    assert.deepEqual({ activated: account.activated, balance: account.balance, last: account.last },
      { activated: false, balance: 0, last: [] })
    const file = join(device, 'activation-projection.json')
    assert.equal(existsSync(file), true)
    const projection = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(projection.owner, deviceIdentity(device))
    assert.equal(projection.state, 'unactivated')
    assert.equal(projection.balance, 0)
  } finally {
    await assistant?.close()
    await gateway.close()
    ledger.close()
  }
})

test('J84 openAssistant 独立网关分支也拒绝进程内模型或账本环境混入', { skip: !windows, timeout: 10000 }, async t => {
  const work = tempDir(t, 'preview-mix-')
  const device = tempDir(t, 'preview-mix-device-')
  const shelf = async () => ({ ok: true, value: {} })
  await assert.rejects(openAssistant(shelf, work, undefined, undefined,
    { origin: loopback, device: work }), /凭据目录必须与作品目录独立/)
  assert.equal(existsSync(join(work, 'device-v1.bin')), false)
  for (const key of ['STUDIO_MODELS_FILE', 'STUDIO_CREDITS_DIR']) {
    const old = process.env[key]
    process.env[key] = join(work, 'operator-config')
    try {
      await assert.rejects(openAssistant(shelf, work, undefined, undefined,
        { origin: loopback, device }), /同时配置/)
    } finally {
      if (old === undefined) delete process.env[key]
      else process.env[key] = old
    }
  }
  assert.equal(existsSync(join(work, 'gateway.sqlite')), false)
  assert.equal(existsSync(join(work, 'operator-config')), false)
})

test('J84 独立网关断线后实际组合仍读回已完成 Goal，用量未核实，恢复不重发',
  { skip: !windows, timeout: 20000 }, async t => {
    const work = tempDir(t, 'goal-work-')
    const service = tempDir(t, 'goal-service-')
    const device = tempDir(t, 'goal-device-')
    const books = join(work, 'books')
    mkdirSync(books)
    const credential = deviceCredential(device)
    const owner = deviceIdentity(device)
    const ledger = openLedger(join(service, 'gateway.sqlite'))
    const calls = []
    async function provider(request, onText) {
      calls.push(request)
      await onText('妹妹把 71 号票夹进本子。')
      return {
        status: 'written', slot: 'primary', requested: 'writer', reported: 'writer-v2',
        usage: { input: 20, output: 6 },
      }
    }
    let gateway = await startGateway({ ledger, provider })
    const origin = gateway.origin
    const port = Number(new URL(origin).port)
    const book = fixture(t)
    const request = { ...book.request, start: 1, end: 1, prompt: '写第一集。' }
    const outputs = []
    const saved = { error: console.error, warn: console.warn, log: console.log }
    for (const key of Object.keys(saved)) console[key] = (...args) => outputs.push(args.map(String).join(' '))
    let assistant, host
    try {
      assistant = await openAssistant(book.shelf, books, undefined, undefined, { origin, device })
      host = await startPreview({ shelf: book.shelf, agent: assistant.agent, credits: assistant.credits })
      const goal = async body => {
        const response = await post(host.origin, '/api/goal', body)
        const text = await response.text()
        outputs.push(text)
        return { status: response.status, body: JSON.parse(text) }
      }
      const paid = await post(host.origin, '/api/credits', { voucher: ledger.issue(1,'test') })
      outputs.push(await paid.text())
      assert.equal(paid.status, 200)
      assert.equal((await goal(request)).status, 200)
      const started = Date.now()
      let done
      for (;;) {
        const current = await goal({ ...request, action: 'status' })
        assert.equal(current.status, 200)
        if (current.body.state === 'done') { done = current.body; break }
        if (Date.now() - started > 5000) throw new Error('Goal 未完成')
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      assert.equal(done.saved, 1)
      assert.deepEqual({ ...done.usage }, { tokens: 26, paid: 26, pending: 0 })
      assert.equal(calls.length, 1)
      assert.equal(book.pages.get(1).text, '妹妹把 71 号票夹进本子。')

      await gateway.close()
      const raw = openGatewayClient({ origin, credential })
      await assert.rejects(raw.taskUsage(request.id), GatewayUnavailable)
      assert.equal(await assistant.credits.taskUsage(request.id), null)
      await assert.rejects(assistant.credits.balance(), GatewayUnavailable)
      await assert.rejects(assistant.credits.redeem('a'.repeat(32)), GatewayUnavailable)
      const down = await goal({ ...request, action: 'status' })
      assert.equal(down.status, 200)
      assert.equal(down.body.state, 'done')
      assert.equal(down.body.saved, 1)
      assert.equal(down.body.usage, null)
      assert.equal(calls.length, 1)
      assert.equal(book.pages.get(1).text, '妹妹把 71 号票夹进本子。')

      gateway = await startGateway({ ledger, provider, port })
      assert.equal(gateway.origin, origin)
      const recovered = await goal({ ...request, action: 'status' })
      assert.equal(recovered.status, 200)
      assert.equal(recovered.body.state, 'done')
      assert.equal(recovered.body.saved, 1)
      assert.deepEqual({ ...recovered.body.usage }, { tokens: 26, paid: 26, pending: 0 })
      const again = await goal(request)
      assert.equal(again.status, 200)
      assert.equal(again.body.state, 'done')
      assert.equal(again.body.saved, 1)
      assert.equal(calls.length, 1)
      assert.equal(book.pages.get(1).text, '妹妹把 71 号票夹进本子。')
      const output = outputs.join('\n')
      assert.equal(output.includes(credential), false)
      assert.equal(output.includes(owner), false)
    } finally {
      Object.assign(console, saved)
      await host?.close()
      await assistant?.close()
      await gateway.close()
      try { ledger.close() } catch {}
    }
  })
