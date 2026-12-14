import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openModels } from '../../apps/gateway/src/providers/chat.mjs'
import { summarize } from '../../apps/gateway/src/usage/receipts.mjs'

const file = new URL('./model-slots.fixture', import.meta.url)
const task = { messages: [{ role: 'user', content: '末班车' }], maxTokens: 512 }
const frame = value => 'data: ' + JSON.stringify(value) + '\r\n\r\n'
const delta = (content, finish_reason = null) => frame({ choices: [{ delta: { content }, finish_reason }] })
const stop = delta('', 'stop')
const end = 'data: [DONE]\n\n'
const bill = frame({ choices: [], usage: {
  prompt_tokens: 41, completion_tokens: 16, total_tokens: 57,
  prompt_tokens_details: { cached_tokens: 39 },
} })

function fragmented(text) {
  const bytes = new TextEncoder().encode(text)
  return new Response(new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
      controller.close()
    },
  }))
}

test('主力逐字送达，推理内容和密钥不进入稿纸，最终用量只算一次', async () => {
  const messages = []
  const frames = ': heartbeat\r\n\r\n' + frame({ model: 'writer-v2', choices: [
    { delta: { reasoning_content: '内部片段' } },
  ] }) + delta('票号') + delta('71') + bill + stop + bill + end
  let sent
  const write = await openModels({ file, transport: (url, options) => {
    sent = { url: url.href, ...options }
    return fragmented(frames)
  } })
  const result = await write(task, t => messages.push(t))
  assert.equal(sent.url, 'https://first.invalid/v1/chat/completions')
  assert.equal(sent.redirect, 'error')
  assert.equal(sent.headers.Authorization, 'Bearer sample-first')
  assert.equal(JSON.parse(sent.body).model, 'writer')
  assert.deepEqual(messages, ['票号', '71'])
  assert.deepEqual(result, { status: 'written', slot: 'primary', requested: 'writer',
    reported: 'writer-v2', usage: { input: 41, output: 16 } })
  const receipt = { ...result.usage, id: 'operation-71' }
  assert.equal(summarize([receipt, receipt]).tokens, 57)
})

test('备用显式选择，返回别名与请求分开，缺用量不报零费用', async () => {
  let urlUsed
  const write = await openModels({ file, transport: url => {
    urlUsed = url.href
    return new Response(frame({ model: 'different' }) + delta('71', 'stop') + end)
  } })
  const result = await write({ ...task, slot: 'backup' }, () => {})
  assert.equal(urlUsed, 'https://second.invalid/v1/chat/completions')
  assert.equal(result.requested, 'spare')
  assert.equal(result.reported, 'different')
  assert.equal(result.usage, null)
  assert.equal(result.status, 'written')
})

test('只有思考、截断、缺尾或损坏不能交卷，已有字保留，失败不换线', async () => {
  for (const [tail, status, expected, charged] of [
    [frame({ choices: [{ delta: { reasoning_content: '…' } }] }) + stop + bill + end, 'empty', '', true],
    [delta('一半', 'length') + bill + end, 'truncated', '一半', true],
    [delta('一半', 'length') + stop + end, 'incomplete', '一半', false],
    [delta('一半') + stop + bill, 'incomplete', '一半', false],
    [delta('一半') + end, 'incomplete', '一半', false],
    [delta('一半') + 'data: {"bad"\n\n', 'interrupted', '一半', false],
    [frame({ error: { message: '秘密' } }), 'provider_error', '', false],
  ]) {
    let text = ''
    let calls = 0
    const write = await openModels({ file, transport: () => { calls++; return new Response(tail) } })
    const result = await write(task, t => { text += t })
    assert.equal(result.status, status)
    assert.equal(text, expected)
    assert.equal(calls, 1)
    assert.equal(Boolean(result.usage), charged)
    assert.doesNotMatch(JSON.stringify(result), /秘密|sample-first|内部片段/)
  }
})

test('停止后不收迟到字，异常不会打印供应商响应，本地错误不伪装成网络失败', async () => {
  const control = new AbortController()
  const write = await openModels({ file, transport: () => new Response(delta('甲') + delta('乙') + stop + end) })
  const seen = []
  const result = await write({ ...task, signal: control.signal }, t => { seen.push(t); control.abort() })
  assert.deepEqual(seen, ['甲'])
  assert.equal(result.status, 'stopped')
  await assert.rejects(write(task, () => { throw new Error('写盘失败') }), /写盘失败/)
  const reject = await openModels({ file, transport: () => new Response('秘密', { status: 429 }) })
  const response = await reject(task, () => {})
  assert.equal(response.http, 429)
  assert.equal(response.status, 'rejected')
  assert.doesNotMatch(JSON.stringify(response), /秘密|sample|invalid/)
})

test('错误的配置和自选地址不会联网，冲突的总用量待核', async () => {
  await assert.rejects(openModels({ file: import.meta.url + '.missing' }), /^Error: 网关无法读取模型配置文件$/)
  await assert.rejects(openModels({ file: new URL('./studio.test.mjs', import.meta.url) }), /模型配置无效/)
  const incorrect = frame({ usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 1 } })
  let calls = 0
  const write = await openModels({ file, transport: () => {
    calls++
    return new Response(delta('正文') + stop + incorrect + end)
  } })
  await assert.rejects(write({ ...task, slot: 'https://bad.invalid' }, () => {}), /无效/)
  assert.equal(calls, 0)
  assert.equal((await write(task, () => {})).usage, null)
})
