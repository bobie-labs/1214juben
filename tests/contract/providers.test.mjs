import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openModels } from '../../apps/gateway/src/providers/chat.mjs'
import { loadRoutes } from '../../apps/gateway/src/providers/routes.mjs'
import { summarize } from '../../apps/gateway/src/usage/receipts.mjs'
import { createTempDirectory, removeTempDirectory, workspaceRoot } from '../../ops/verify/temp.mjs'

const file = new URL('./model-slots.fixture', import.meta.url)
const multikeyFile = new URL('./model-multikey.fixture', import.meta.url)
const task = { messages: [{ role: 'user', content: '末班车' }], maxTokens: 512 }
const frame = value => 'data: ' + JSON.stringify(value) + '\r\n\r\n'
const delta = (content, finish_reason = null) => frame({ choices: [{ delta: { content }, finish_reason }] })
const stop = delta('', 'stop')
const end = 'data: [DONE]\n\n'
const bill = frame({ choices: [], usage: {
  prompt_tokens: 41, completion_tokens: 16, total_tokens: 57,
  prompt_tokens_details: { cached_tokens: 39 },
} })
const toolHead = (name = 'draft_episode', index = 0) => frame({ model: 'writer-v2', choices: [{ delta: {
  role: 'assistant', content: null,
  tool_calls: [{ index, id: 'call_' + index, type: 'function', function: { name, arguments: '' } }],
} }] })
const toolPart = (text, index = 0, name = null) => frame({ choices: [{ delta: {
  tool_calls: [{ index, function: { name, arguments: text } }],
} }] })
const toolFinish = frame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
const toolStream = (args, { pieces = [args], name = 'draft_episode', finish = 'tool_calls' } = {}) =>
  toolHead(name) + pieces.map(piece => toolPart(piece)).join('') +
  frame({ choices: [{ delta: {}, finish_reason: finish }] })
function splitArgs(text, count) {
  const pieces = []
  for (let index = 0; index < count; index++) {
    pieces.push(text.slice(Math.floor(text.length * index / count), Math.floor(text.length * (index + 1) / count)))
  }
  return pieces
}
function assertDraftTool(body) {
  const [tool] = JSON.parse(body).tools
  const parameters = tool.function.parameters
  assert.equal(tool.type, 'function')
  assert.equal(tool.function.name, 'draft_episode')
  assert.equal(parameters.type, 'object')
  assert.deepEqual(parameters.properties.episode.anyOf, [
    { type: 'integer' },
    { type: 'string', enum: ['next'] },
  ])
  assert.equal(parameters.properties.destination.type, 'string')
  assert.deepEqual(parameters.properties.destination.enum, ['sample', 'paper'])
  assert.deepEqual(parameters.required, ['episode', 'destination'])
  assert.equal(parameters.additionalProperties, false)
  assert.equal(Object.keys(parameters.properties).length, 2)
  assert.ok(tool.function.description)
}

function fragmented(text) {
  const bytes = new TextEncoder().encode(text)
  return new Response(new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
      controller.close()
    },
  }))
}

async function withModelFile(content, run) {
  const directory = createTempDirectory(workspaceRoot, 'providers-')
  try {
    const path = join(directory, 'models.md')
    await writeFile(path, content, 'utf8')
    return await run(path)
  } finally {
    removeTempDirectory(workspaceRoot, directory)
  }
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

test('J127 仅在明确请求时声明固定单集工具，14 片原件以提议和原用量交回', async () => {
  const args = JSON.stringify({ episode: 1, destination: 'paper' })
  const pieces = splitArgs(args, 13)
  let sent
  const text = []
  const write = await openModels({ file, transport: (url, options) => {
    sent = options.body
    return fragmented(toolStream(args, { pieces }) + bill + end)
  } })
  const result = await write({ ...task, episodeDraft: true }, chunk => text.push(chunk))
  assertDraftTool(sent)
  assert.equal(sent.includes('"tool_choice"'), false)
  assert.deepEqual(text, [])
  assert.deepEqual(result, { status: 'proposed', slot: 'primary', requested: 'writer',
    reported: 'writer-v2', usage: { input: 41, output: 16 }, proposal: { episode: 1, destination: 'paper' } })
})

test('J133 工具声明支持字面 next，下一集提议连同原用量交回', async () => {
  const args = JSON.stringify({ episode: 'next', destination: 'paper' })
  const pieces = splitArgs(args, 13)
  let sent
  const write = await openModels({ file, transport: (url, options) => {
    sent = options.body
    return fragmented(toolStream(args, { pieces }) + bill + end)
  } })
  const result = await write({ ...task, episodeDraft: true }, () => assert.fail('工具参数不得成为正文'))
  assertDraftTool(sent)
  assert.deepEqual(result, { status: 'proposed', slot: 'primary', requested: 'writer',
    reported: 'writer-v2', usage: { input: 41, output: 16 }, proposal: { episode: 'next', destination: 'paper' } })
})

test('J127 普通请求逐字节保持，提供工具的普通聊天仍可直接结束', async () => {
  const bodies = []
  const write = await openModels({ file, transport: (url, options) => {
    bodies.push(options.body)
    return new Response(delta('聊天') + stop + bill + end)
  } })
  const first = await write(task, () => {})
  const second = await write({ ...task, episodeDraft: false }, () => {})
  assert.equal(bodies[0], JSON.stringify({ model: 'writer', messages: task.messages, max_tokens: 512,
    stream: true, stream_options: { include_usage: true } }))
  assert.equal(bodies[1], bodies[0])
  assert.equal(first.status, 'written')
  assert.equal(second.status, 'written')
  assert.equal('proposal' in first, false)
  let sent
  const chatty = await openModels({ file, transport: (url, options) => {
    sent = options.body
    return new Response(delta('先聊') + stop + bill + end)
  } })
  let text = ''
  const result = await chatty({ ...task, episodeDraft: true }, chunk => { text += chunk })
  assertDraftTool(sent)
  assert.equal(text, '先聊')
  assert.equal(result.status, 'written')
  assert.equal('proposal' in result, false)
})

test('J127 文字和工具同在时文字仍是聊天增量，工具参数不进入正文', async () => {
  const args = JSON.stringify({ episode: 4294967295, destination: 'sample' })
  const sameChunk = frame({ model: 'writer-v2', choices: [{ delta: {
    content: '先聊两句',
    tool_calls: [{ index: 0, id: 'call_0', type: 'function', function: { name: 'draft_episode', arguments: '' } }],
  } }] })
  const missingName = frame({ choices: [{ delta: {
    tool_calls: [{ index: 0, function: { arguments: args } }],
  } }] })
  const stream = sameChunk + missingName + delta('，') + delta('再聊') + toolFinish + bill + end
  let text = ''
  const write = await openModels({ file, transport: () => fragmented(stream) })
  const result = await write({ ...task, episodeDraft: true }, chunk => { text += chunk })
  assert.equal(text, '先聊两句，再聊')
  assert.equal(result.status, 'proposed')
  assert.deepEqual(result.proposal, { episode: 4294967295, destination: 'sample' })
  assert.deepEqual(result.usage, { input: 41, output: 16 })
  assert.doesNotMatch(text, /episode|destination|sample|draft_episode/)
})

test('J127 歧义、无效参数、坏片段或缺完整结束都不交提议', async () => {
  const ok = { episode: 1, destination: 'sample' }
  const withArgs = (value, {
    name = 'draft_episode', finish = 'tool_calls', usage = bill, ending = end,
  } = {}) => toolStream(typeof value === 'string' ? value : JSON.stringify(value), { name, finish }) +
    usage + ending
  const incorrect = frame({ usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 1 } })
  const multi = toolHead('draft_episode', 0) + toolHead('draft_episode', 1) +
    toolPart(JSON.stringify(ok), 0) + toolPart(JSON.stringify(ok), 1) + toolFinish + bill + end
  const cases = [
    ['多份调用', multi, 'incomplete', { input: 41, output: 16 }],
    ['集号为零', withArgs({ episode: 0, destination: 'paper' }), 'incomplete', { input: 41, output: 16 }],
    ['集号超上限', withArgs({ episode: 4294967296, destination: 'paper' }), 'incomplete', { input: 41, output: 16 }],
    ['集号小数', withArgs({ episode: 1.5, destination: 'paper' }), 'incomplete', { input: 41, output: 16 }],
    ['集号字符串', withArgs({ episode: '1', destination: 'paper' }), 'incomplete', { input: 41, output: 16 }],
    ['下一集大小写不同', withArgs({ episode: 'Next', destination: 'paper' }), 'incomplete', { input: 41, output: 16 }],
    ['下一集带空白', withArgs({ episode: ' next', destination: 'paper' }), 'incomplete', { input: 41, output: 16 }],
    ['下一集写成中文', withArgs({ episode: '下一集', destination: 'paper' }), 'incomplete', { input: 41, output: 16 }],
    ['缺去向', withArgs({ episode: 1 }), 'incomplete', { input: 41, output: 16 }],
    ['去向未知', withArgs({ episode: 1, destination: 'draft' }), 'incomplete', { input: 41, output: 16 }],
    ['多余参数', withArgs({ ...ok, season: 1 }), 'incomplete', { input: 41, output: 16 }],
    ['参数不是对象', withArgs('[1]'), 'incomplete', { input: 41, output: 16 }],
    ['坏参数', withArgs('{"episode":1'), 'interrupted', { input: 41, output: 16 }],
    ['工具序号越界', toolHead('draft_episode', 4) + toolPart(JSON.stringify(ok), 4) + toolFinish + bill + end,
      'incomplete', { input: 41, output: 16 }],
    ['工具参数不是文本', toolHead() + frame({ choices: [{ delta: {
      tool_calls: [{ index: 0, function: { arguments: 12 } }],
    } }] }) + toolPart(JSON.stringify(ok)) + toolFinish + bill + end, 'incomplete', { input: 41, output: 16 }],
    ['非固定工具', withArgs(ok, { name: 'write_episode' }), 'incomplete', { input: 41, output: 16 }],
    ['工具始终无名', toolHead(null) + toolPart(JSON.stringify(ok)) + toolFinish + bill + end,
      'incomplete', { input: 41, output: 16 }],
    ['工具名称非文本', toolHead(12) + toolPart(JSON.stringify(ok)) + toolFinish + bill + end,
      'incomplete', { input: 41, output: 16 }],
    ['工具结束无调用', toolFinish + bill + end, 'incomplete', { input: 41, output: 16 }],
    ['缺结束标记', withArgs(ok, { ending: '' }), 'incomplete', null],
    ['缺真实用量', withArgs(ok, { usage: '' }), 'incomplete', null],
    ['用量冲突', withArgs(ok, { usage: incorrect }), 'incomplete', null],
    ['截断工具提议', withArgs(ok, { finish: 'length' }), 'truncated', { input: 41, output: 16 }],
    ['停止原因带工具', withArgs(ok, { finish: 'stop' }), 'incomplete', { input: 41, output: 16 }],
    ['文字和工具却按停止收尾', delta('正文') + toolHead() + toolPart(JSON.stringify(ok)) +
      frame({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + bill + end, 'incomplete', { input: 41, output: 16 }],
    ['工具片段带未知类型', toolHead() + toolPart('{"episode":1}') + frame({ choices: [{ delta: {
      tool_calls: [{ index: 0, type: 'other', function: { name: 'draft_episode' } }],
    } }] }) + toolFinish + bill + end, 'incomplete', { input: 41, output: 16 }],
    ['工具片段没有索引', toolHead() + frame({ choices: [{ delta: {
      tool_calls: [{ function: { arguments: '{"episode":1,"destination":"paper"}' } }],
    } }] }) + toolFinish + bill + end, 'incomplete', { input: 41, output: 16 }],
    ['工具流中途供应商报错', toolHead() + toolPart('{"episode":1') +
      frame({ error: { message: '秘密' } }), 'provider_error', null],
    ['工具流未知结束原因', withArgs(ok, { finish: 'content_filter' }), 'incomplete', { input: 41, output: 16 }],
  ]
  for (const [label, stream, status, usage] of cases) {
    let text = ''
    let calls = 0
    const write = await openModels({ file, transport: () => { calls++; return new Response(stream) } })
    const result = await write({ ...task, episodeDraft: true }, chunk => { text += chunk })
    assert.equal(result.status, status, label)
    assert.equal(Object.hasOwn(result, 'proposal'), false, label)
    assert.deepEqual(result.usage, usage, label)
    assert.equal(calls, 1, label)
    assert.doesNotMatch(text, /episode|destination|draft_episode|write_episode|paper|sample/, label)
  }
})

test('J127 未声明工具时同一工具流不交提议', async () => {
  const stream = toolStream(JSON.stringify({ episode: 1, destination: 'paper' })) + bill + end
  for (const request of [task, { ...task, episodeDraft: false }]) {
    let sent
    let text = ''
    const write = await openModels({ file, transport: (url, options) => {
      sent = JSON.parse(options.body)
      return new Response(stream)
    } })
    const result = await write(request, chunk => { text += chunk })
    assert.equal(Object.hasOwn(sent, 'tools'), false)
    assert.equal(result.status, 'incomplete')
    assert.equal(Object.hasOwn(result, 'proposal'), false)
    assert.deepEqual(result.usage, { input: 41, output: 16 })
    assert.equal(text, '')
  }
})

test('J127 工具流断流、取消和缺失收尾不交提议', async () => {
  const broken = await openModels({ file, transport: () => new Response(
    toolHead() + toolPart('{"episode":1') + 'data: {"bad"\n\n',
  ) })
  const brokenResult = await broken({ ...task, episodeDraft: true }, () => assert.fail('不得输出正文'))
  assert.equal(brokenResult.status, 'interrupted')
  assert.equal(Object.hasOwn(brokenResult, 'proposal'), false)
  assert.equal(brokenResult.usage, null)

  const dropped = await openModels({ file, transport: () => new Response(new ReadableStream({
    start(controller) { controller.error(new Error('上游秘密断流')) },
  })) })
  const droppedResult = await dropped({ ...task, episodeDraft: true }, () => assert.fail('不得输出正文'))
  assert.equal(droppedResult.status, 'interrupted')
  assert.equal(Object.hasOwn(droppedResult, 'proposal'), false)
  assert.doesNotMatch(JSON.stringify(droppedResult), /上游秘密断流/)

  const encoder = new TextEncoder()
  const control = new AbortController()
  let pulls = 0
  const stoppable = await openModels({ file, transport: () => new Response(new ReadableStream({
    pull(controller) {
      if (pulls++ === 0) controller.enqueue(encoder.encode(toolHead() + toolPart('{"episode":1')))
      else {
        control.abort()
        controller.enqueue(encoder.encode(toolPart(',"destination":"sample"}') + toolFinish + bill + end))
      }
    },
  })) })
  const stopped = await stoppable({ ...task, episodeDraft: true, signal: control.signal }, () => {
    assert.fail('工具参数不得作为正文')
  })
  assert.equal(stopped.status, 'stopped')
  assert.equal(Object.hasOwn(stopped, 'proposal'), false)
  assert.equal(stopped.usage, null)
})

test('多密钥 402 换下一个并记住可用密钥，后续只打可用密钥', async () => {
  const calls = []
  let cancelled = 0
  const encoder = new TextEncoder()
  const write = await openModels({ file: multikeyFile, transport: (url, options) => {
    const authorization = options.headers.Authorization
    calls.push(authorization)
    if (authorization === 'Bearer multi-first') {
      return new Response(new ReadableStream({
        start(controller) { controller.enqueue(encoder.encode('余额不足')) },
        cancel() { cancelled++ },
      }), { status: 402 })
    }
    if (authorization === 'Bearer multi-second') {
      return new Response(frame({ model: 'eco-v2', choices: [{ delta: { content: '正文' } }] }) +
        stop + bill + end)
    }
    return new Response('unexpected', { status: 500 })
  } })
  const seen = []
  const first = await write(task, text => { seen.push(text) })
  assert.deepEqual(calls, ['Bearer multi-first', 'Bearer multi-second'])
  assert.equal(cancelled, 1)
  assert.deepEqual(seen, ['正文'])
  assert.deepEqual(first, { status: 'written', slot: 'primary',
    requested: 'deepseek-v4.1-flash-eco-1214', reported: 'eco-v2', usage: { input: 41, output: 16 } })
  calls.length = 0
  const second = await write(task, () => {})
  assert.deepEqual(calls, ['Bearer multi-second'])
  assert.equal(second.status, 'written')
  for (const result of [first, second]) {
    assert.doesNotMatch(JSON.stringify(result), /multi-first|multi-second|multi-third|primary\.invalid/)
  }
})

test('全部密钥 402 尝试所有密钥并返回 rejected 402', async () => {
  const calls = []
  const write = await openModels({ file: multikeyFile, transport: (url, options) => {
    calls.push(options.headers.Authorization)
    return new Response('余额不足：secret-balance', { status: 402 })
  } })
  const result = await write(task, () => assert.fail('402 不得输出正文'))
  assert.deepEqual(calls, ['Bearer multi-first', 'Bearer multi-second', 'Bearer multi-third'])
  assert.deepEqual(result, { status: 'rejected', slot: 'primary',
    requested: 'deepseek-v4.1-flash-eco-1214', reported: null, usage: null, http: 402 })
  assert.doesNotMatch(JSON.stringify(result), /multi-first|multi-second|multi-third|primary\.invalid|secret-balance/)
})

test('多密钥 403 换下一个并记住可用密钥，后续只打可用密钥', async () => {
  const calls = []
  let cancelled = 0
  const encoder = new TextEncoder()
  const write = await openModels({ file: multikeyFile, transport: (url, options) => {
    const authorization = options.headers.Authorization
    calls.push(authorization)
    if (authorization === 'Bearer multi-first') {
      return new Response(new ReadableStream({
        start(controller) { controller.enqueue(encoder.encode('tier_model_not_entitled secret-denied')) },
        cancel() { cancelled++ },
      }), { status: 403 })
    }
    if (authorization === 'Bearer multi-second') {
      return new Response(frame({ model: 'eco-v2', choices: [{ delta: { content: '正文' } }] }) +
        stop + bill + end)
    }
    return new Response('unexpected', { status: 500 })
  } })
  const seen = []
  const first = await write(task, text => { seen.push(text) })
  assert.deepEqual(calls, ['Bearer multi-first', 'Bearer multi-second'])
  assert.equal(cancelled, 1)
  assert.deepEqual(seen, ['正文'])
  assert.deepEqual(first, { status: 'written', slot: 'primary',
    requested: 'deepseek-v4.1-flash-eco-1214', reported: 'eco-v2', usage: { input: 41, output: 16 } })
  calls.length = 0
  const second = await write(task, () => {})
  assert.deepEqual(calls, ['Bearer multi-second'])
  assert.equal(second.status, 'written')
  for (const result of [first, second]) {
    assert.doesNotMatch(JSON.stringify(result),
      /multi-first|multi-second|multi-third|primary\.invalid|tier_model_not_entitled|secret-denied/)
  }
})

test('全部密钥 403 尝试所有密钥并返回 rejected 403', async () => {
  const calls = []
  const write = await openModels({ file: multikeyFile, transport: (url, options) => {
    calls.push(options.headers.Authorization)
    return new Response('tier_model_not_entitled secret-denied', { status: 403 })
  } })
  const result = await write(task, () => assert.fail('403 不得输出正文'))
  assert.deepEqual(calls, ['Bearer multi-first', 'Bearer multi-second', 'Bearer multi-third'])
  assert.deepEqual(result, { status: 'rejected', slot: 'primary',
    requested: 'deepseek-v4.1-flash-eco-1214', reported: null, usage: null, http: 403 })
  assert.doesNotMatch(JSON.stringify(result),
    /multi-first|multi-second|multi-third|primary\.invalid|tier_model_not_entitled|secret-denied/)
})

test('402 后下一个密钥 429 不重试也不跳到第三个密钥', async () => {
  const calls = []
  const write = await openModels({ file: multikeyFile, transport: (url, options) => {
    const authorization = options.headers.Authorization
    calls.push(authorization)
    if (authorization === 'Bearer multi-first') return new Response('余额不足', { status: 402 })
    if (authorization === 'Bearer multi-second') return new Response('限流秘密', { status: 429 })
    return new Response(delta('不该到这里') + stop + end)
  } })
  const result = await write(task, () => assert.fail('拒绝响应不得输出正文'))
  assert.deepEqual(calls, ['Bearer multi-first', 'Bearer multi-second'])
  assert.deepEqual(result, { status: 'rejected', slot: 'primary',
    requested: 'deepseek-v4.1-flash-eco-1214', reported: null, usage: null, http: 429 })
  assert.doesNotMatch(JSON.stringify(result), /multi-first|multi-second|multi-third|primary\.invalid|限流秘密/)
})

test('永不结束的拒绝流在停止信号下终止等待，不误报未计费', async () => {
  const calls = []
  let cancelled = 0
  const control = new AbortController()
  const encoder = new TextEncoder()
  const write = await openModels({ file: multikeyFile, transport: (url, options) => {
    calls.push(options.headers.Authorization)
    if (options.headers.Authorization === 'Bearer multi-third') control.abort()
    return new Response(new ReadableStream({
      start(controller) { controller.enqueue(encoder.encode('余额不足')) },
      cancel() { cancelled++ },
    }), { status: 402 })
  } })
  const result = await write({ ...task, signal: control.signal },
    () => assert.fail('停止不得输出正文'))
  assert.equal(result.status, 'stopped')
  assert.deepEqual(calls, ['Bearer multi-first', 'Bearer multi-second', 'Bearer multi-third'])
  // 两次换钥各自取消；最后一把的正文读取被 stop 终止等待，其响应体此时已被 text() 锁定。
  assert.equal(cancelled, 2)
  assert.equal(Object.hasOwn(result, 'billable'), false)
  assert.doesNotMatch(JSON.stringify(result), /multi-first|multi-second|multi-third/)
})

test('多密钥网络异常不换密钥，错误不泄露密钥或地址', async () => {
  let calls = 0
  const write = await openModels({ file: multikeyFile, transport: () => {
    calls++
    throw new Error('上游秘密 https://primary.invalid/v1 Bearer multi-first')
  } })
  const result = await write(task, () => assert.fail('异常不得输出正文'))
  assert.equal(calls, 1)
  assert.equal(result.status, 'interrupted')
  assert.doesNotMatch(JSON.stringify(result), /multi-first|multi-second|multi-third|primary\.invalid|上游秘密/)
})

test('新格式支持多密钥与备用单密钥，旧三行兼容且忽略备注块', async () => {
  const routes = await loadRoutes(multikeyFile)
  const legacy = await loadRoutes(file)
  assert.deepEqual(routes.primary.keys, ['multi-first', 'multi-second', 'multi-third'])
  assert.equal(routes.primary.model, 'deepseek-v4.1-flash-eco-1214')
  assert.deepEqual(routes.backup.keys, ['multi-backup-only'])
  assert.equal(routes.backup.model, 'deepseek-v4.1-flash-1017')
  assert.deepEqual(legacy.primary.keys, ['sample-first'])
  assert.equal(legacy.primary.model, 'writer')
  assert.deepEqual(legacy.backup.keys, ['sample-second'])
  assert.equal(legacy.backup.model, 'spare')
  let sent
  const write = await openModels({ file: multikeyFile, transport: (url, options) => {
    sent = { url: url.href, authorization: options.headers.Authorization, model: JSON.parse(options.body).model }
    return new Response(delta('备用') + stop + end)
  } })
  const result = await write({ ...task, slot: 'backup' }, () => {})
  assert.deepEqual(sent, { url: 'https://backup.invalid/v1/chat/completions',
    authorization: 'Bearer multi-backup-only', model: 'deepseek-v4.1-flash-1017' })
  assert.equal(result.status, 'written')
  assert.equal(result.requested, 'deepseek-v4.1-flash-1017')
})

test('无效模型配置拒绝且不泄露配置内容', async () => {
  const valid = 'https://one.invalid/v1\nleak-key-one\nmodel-one'
  const cases = [
    ['不足两块', valid],
    ['缺密钥', 'https://one.invalid/v1\nleak-model-one\n\nhttps://two.invalid\nleak-key-two\nmodel-two'],
    ['空字段', 'https://one.invalid/v1\nleak-key-one\n\u00a0\nmodel-one\n\nhttps://two.invalid\nleak-key-two\nmodel-two'],
    ['非法密钥含空格', 'https://one.invalid/v1\nleak key one\nmodel-one\n\nhttps://two.invalid\nleak-key-two\nmodel-two'],
    ['非法密钥非 ASCII', 'https://one.invalid/v1\n密钥一\nmodel-one\n\nhttps://two.invalid\nleak-key-two\nmodel-two'],
    ['非法模型名', 'https://one.invalid/v1\nleak-key-one\nbad model\n\nhttps://two.invalid\nleak-key-two\nmodel-two'],
    ['备注含地址', valid + '\n\nhttps://two.invalid\nleak-key-two\nmodel-two\n\n备注 https://note.invalid/secret'],
    ['非 HTTPS', 'http://one.invalid/v1\nleak-key-one\nmodel-one\n\nhttps://two.invalid\nleak-key-two\nmodel-two'],
    ['地址带凭据', 'https://user:pass@one.invalid/v1\nleak-key-one\nmodel-one\n\nhttps://two.invalid\nleak-key-two\nmodel-two'],
    ['地址路径非法', 'https://one.invalid/api\nleak-key-one\nmodel-one\n\nhttps://two.invalid\nleak-key-two\nmodel-two'],
    ['地址带查询', 'https://one.invalid/v1?leak=1\nleak-key-one\nmodel-one\n\nhttps://two.invalid\nleak-key-two\nmodel-two'],
  ]
  for (const [label, content] of cases) {
    await withModelFile(content, async path => {
      let calls = 0
      await assert.rejects(openModels({ file: path, transport: () => { calls++; return new Response('') } }),
        error => {
          assert.match(error.message, /^模型配置无效/, label)
          assert.doesNotMatch(error.message, /leak|one\.invalid|two\.invalid|note\.invalid/, label)
          return true
        })
      assert.equal(calls, 0, label)
    })
  }
})
