import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openModels } from '../../apps/gateway/src/providers/chat.mjs'
import { CredentialError } from '../../apps/gateway/src/providers/credential.mjs'
import { DEFAULT_MODEL, MODEL_CATALOG, RouteConfigError, loadRoutes } from '../../apps/gateway/src/providers/routes.mjs'
import { summarize } from '../../apps/gateway/src/usage/receipts.mjs'
import { createTempDirectory, removeTempDirectory, workspaceRoot } from '../../ops/verify/temp.mjs'

const task = { messages: [{ role: 'user', content: '末班车' }], maxTokens: 512 }
const readKey = async () => 'test-key'
// A route block carries one address line only. The model comes from the catalog.
const oneRoute = 'https://first.invalid/v1\n'
const twoRoutes = 'https://first.invalid/v1\n\nhttps://second.invalid\n'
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

async function withRoutes(content, run) {
  const directory = createTempDirectory(workspaceRoot, 'providers-')
  try {
    const path = join(directory, 'models.md')
    await writeFile(path, content, 'utf8')
    return await run(path)
  } finally {
    removeTempDirectory(workspaceRoot, directory)
  }
}

// The provider reads its configuration while opening, so the file may go away afterwards.
async function providerFor(content, options = {}) {
  return withRoutes(content, path => openModels({ file: path, readKey, ...options }))
}

test('主力逐字送达，推理内容和密钥不进入稿纸，最终用量只算一次', async () => {
  const messages = []
  const frames = ': heartbeat\r\n\r\n' + frame({ model: 'writer-v2', choices: [
    { delta: { reasoning_content: '内部片段' } },
  ] }) + delta('票号') + delta('71') + bill + stop + bill + end
  let sent
  const write = await providerFor(twoRoutes, { transport: (url, options) => {
    sent = { url: url.href, ...options }
    return fragmented(frames)
  } })
  const result = await write(task, t => messages.push(t))
  assert.equal(sent.url, 'https://first.invalid/v1/chat/completions')
  assert.equal(sent.redirect, 'error')
  assert.equal(sent.headers.Authorization, 'Bearer test-key')
  assert.equal(JSON.parse(sent.body).model, DEFAULT_MODEL)
  assert.deepEqual(messages, ['票号', '71'])
  assert.deepEqual(result, { status: 'written', slot: 'primary', requested: DEFAULT_MODEL,
    reported: 'writer-v2', usage: { input: 41, output: 16, cache: 39 } })
  const receipt = { ...result.usage, id: 'operation-71' }
  assert.equal(summarize([receipt, receipt]).tokens, 18)
})

test('provider 保留运行时 authority 与边界元数据并随模型请求返回', async () => {
  let sent
  const write = await providerFor(oneRoute, { transport: (url, options) => {
    sent = JSON.parse(options.body)
    return fragmented(delta('边界已带回', 'stop') + end)
  } })
  const authority = {
    authority:'arc-merge',
    inputBoundary:{ source:'goal-selected-material', callerPrompt:true },
    outputBoundary:{ scope:'batch', start:1, end:8, kinds:['preview'] },
  }
  const result = await write({ ...task, ...authority }, () => {})
  assert.equal(sent.authority, undefined)
  assert.deepEqual(result.authority, authority.authority)
  assert.deepEqual(result.inputBoundary, authority.inputBoundary)
  assert.deepEqual(result.outputBoundary, authority.outputBoundary)
})

test('备用线路显式选择，回执的请求模型与上游模型分开，缺用量不报零费用', async () => {
  let urlUsed
  const write = await providerFor(twoRoutes, { transport: url => {
    urlUsed = url.href
    return new Response(frame({ model: 'different' }) + delta('71', 'stop') + end)
  } })
  const result = await write({ ...task, slot: 'backup' }, () => {})
  assert.equal(urlUsed, 'https://second.invalid/v1/chat/completions')
  assert.equal(result.requested, DEFAULT_MODEL)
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
    const write = await providerFor(oneRoute, { transport: () => { calls++; return new Response(tail) } })
    const result = await write(task, t => { text += t })
    assert.equal(result.status, status)
    assert.equal(text, expected)
    assert.equal(calls, 1)
    assert.equal(Boolean(result.usage), charged)
    assert.doesNotMatch(JSON.stringify(result), /秘密|test-key|内部片段/)
  }
})

test('停止后不收迟到字，异常不会打印供应商响应，本地错误不伪装成网络失败', async () => {
  const control = new AbortController()
  const write = await providerFor(oneRoute, { transport: () => new Response(delta('甲') + delta('乙') + stop + end) })
  const seen = []
  const result = await write({ ...task, signal: control.signal }, t => { seen.push(t); control.abort() })
  assert.deepEqual(seen, ['甲'])
  assert.equal(result.status, 'stopped')
  await assert.rejects(write(task, () => { throw new Error('写盘失败') }), /写盘失败/)
  const reject = await providerFor(oneRoute, { transport: () => new Response('秘密', { status: 429 }) })
  const response = await reject(task, () => {})
  assert.equal(response.http, 429)
  assert.equal(response.status, 'rejected')
  assert.doesNotMatch(JSON.stringify(response), /秘密|sample|invalid/)
})

test('错误的配置和自选地址不会联网，冲突的总用量待核', async () => {
  await assert.rejects(openModels({ file: import.meta.url + '.missing', readKey }), /^Error: 网关无法读取模型配置文件$/)
  await assert.rejects(openModels({ file: new URL('./studio.test.mjs', import.meta.url), readKey }), /模型配置无效/)
  const incorrect = frame({ usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 1 } })
  let calls = 0
  const write = await providerFor(oneRoute, { transport: () => {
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
  const write = await providerFor(oneRoute, { transport: (url, options) => {
    sent = options.body
    return fragmented(toolStream(args, { pieces }) + bill + end)
  } })
  const result = await write({ ...task, episodeDraft: true }, chunk => text.push(chunk))
  assertDraftTool(sent)
  assert.equal(sent.includes('"tool_choice"'), false)
  assert.deepEqual(text, [])
  assert.deepEqual(result, { status: 'proposed', slot: 'primary', requested: DEFAULT_MODEL,
    reported: 'writer-v2', usage: { input: 41, output: 16, cache: 39 }, proposal: { episode: 1, destination: 'paper' } })
})

test('J133 工具声明支持字面 next，下一集提议连同原用量交回', async () => {
  const args = JSON.stringify({ episode: 'next', destination: 'paper' })
  const pieces = splitArgs(args, 13)
  let sent
  const write = await providerFor(oneRoute, { transport: (url, options) => {
    sent = options.body
    return fragmented(toolStream(args, { pieces }) + bill + end)
  } })
  const result = await write({ ...task, episodeDraft: true }, () => assert.fail('工具参数不得成为正文'))
  assertDraftTool(sent)
  assert.deepEqual(result, { status: 'proposed', slot: 'primary', requested: DEFAULT_MODEL,
    reported: 'writer-v2', usage: { input: 41, output: 16, cache: 39 }, proposal: { episode: 'next', destination: 'paper' } })
})

test('J127 普通请求逐字节保持，提供工具的普通聊天仍可直接结束', async () => {
  const bodies = []
  const write = await providerFor(oneRoute, { transport: (url, options) => {
    bodies.push(options.body)
    return new Response(delta('聊天') + stop + bill + end)
  } })
  const first = await write(task, () => {})
  const second = await write({ ...task, episodeDraft: false }, () => {})
  assert.equal(bodies[0], JSON.stringify({ model: DEFAULT_MODEL, messages: task.messages, max_tokens: 512,
    stream: true, stream_options: { include_usage: true } }))
  assert.equal(bodies[1], bodies[0])
  assert.equal(first.status, 'written')
  assert.equal(second.status, 'written')
  assert.equal('proposal' in first, false)
  let sent
  const chatty = await providerFor(oneRoute, { transport: (url, options) => {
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
  const write = await providerFor(oneRoute, { transport: () => fragmented(stream) })
  const result = await write({ ...task, episodeDraft: true }, chunk => { text += chunk })
  assert.equal(text, '先聊两句，再聊')
  assert.equal(result.status, 'proposed')
  assert.deepEqual(result.proposal, { episode: 4294967295, destination: 'sample' })
  assert.deepEqual(result.usage, { input: 41, output: 16, cache: 39 })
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
    ['多份调用', multi, 'incomplete', { input: 41, output: 16, cache: 39 }],
    ['集号为零', withArgs({ episode: 0, destination: 'paper' }), 'incomplete', { input: 41, output: 16, cache: 39 }],
    ['集号超上限', withArgs({ episode: 4294967296, destination: 'paper' }), 'incomplete', { input: 41, output: 16, cache: 39 }],
    ['集号小数', withArgs({ episode: 1.5, destination: 'paper' }), 'incomplete', { input: 41, output: 16, cache: 39 }],
    ['集号字符串', withArgs({ episode: '1', destination: 'paper' }), 'incomplete', { input: 41, output: 16, cache: 39 }],
    ['下一集大小写不同', withArgs({ episode: 'Next', destination: 'paper' }), 'incomplete', { input: 41, output: 16, cache: 39 }],
    ['下一集带空白', withArgs({ episode: ' next', destination: 'paper' }), 'incomplete', { input: 41, output: 16, cache: 39 }],
    ['下一集写成中文', withArgs({ episode: '下一集', destination: 'paper' }), 'incomplete', { input: 41, output: 16, cache: 39 }],
    ['缺去向', withArgs({ episode: 1 }), 'incomplete', { input: 41, output: 16, cache: 39 }],
    ['去向未知', withArgs({ episode: 1, destination: 'draft' }), 'incomplete', { input: 41, output: 16, cache: 39 }],
    ['多余参数', withArgs({ ...ok, season: 1 }), 'incomplete', { input: 41, output: 16, cache: 39 }],
    ['参数不是对象', withArgs('[1]'), 'incomplete', { input: 41, output: 16, cache: 39 }],
    ['坏参数', withArgs('{"episode":1'), 'interrupted', { input: 41, output: 16, cache: 39 }],
    ['工具序号越界', toolHead('draft_episode', 4) + toolPart(JSON.stringify(ok), 4) + toolFinish + bill + end,
      'incomplete', { input: 41, output: 16, cache: 39 }],
    ['工具参数不是文本', toolHead() + frame({ choices: [{ delta: {
      tool_calls: [{ index: 0, function: { arguments: 12 } }],
    } }] }) + toolPart(JSON.stringify(ok)) + toolFinish + bill + end, 'incomplete', { input: 41, output: 16, cache: 39 }],
    ['非固定工具', withArgs(ok, { name: 'write_episode' }), 'incomplete', { input: 41, output: 16, cache: 39 }],
    ['工具始终无名', toolHead(null) + toolPart(JSON.stringify(ok)) + toolFinish + bill + end,
      'incomplete', { input: 41, output: 16, cache: 39 }],
    ['工具名称非文本', toolHead(12) + toolPart(JSON.stringify(ok)) + toolFinish + bill + end,
      'incomplete', { input: 41, output: 16, cache: 39 }],
    ['工具结束无调用', toolFinish + bill + end, 'incomplete', { input: 41, output: 16, cache: 39 }],
    ['缺结束标记', withArgs(ok, { ending: '' }), 'incomplete', null],
    ['缺真实用量', withArgs(ok, { usage: '' }), 'incomplete', null],
    ['用量冲突', withArgs(ok, { usage: incorrect }), 'incomplete', null],
    ['截断工具提议', withArgs(ok, { finish: 'length' }), 'truncated', { input: 41, output: 16, cache: 39 }],
    ['停止原因带工具', withArgs(ok, { finish: 'stop' }), 'incomplete', { input: 41, output: 16, cache: 39 }],
    ['文字和工具却按停止收尾', delta('正文') + toolHead() + toolPart(JSON.stringify(ok)) +
      frame({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + bill + end, 'incomplete', { input: 41, output: 16, cache: 39 }],
    ['工具片段带未知类型', toolHead() + toolPart('{"episode":1}') + frame({ choices: [{ delta: {
      tool_calls: [{ index: 0, type: 'other', function: { name: 'draft_episode' } }],
    } }] }) + toolFinish + bill + end, 'incomplete', { input: 41, output: 16, cache: 39 }],
    ['工具片段没有索引', toolHead() + frame({ choices: [{ delta: {
      tool_calls: [{ function: { arguments: '{"episode":1,"destination":"paper"}' } }],
    } }] }) + toolFinish + bill + end, 'incomplete', { input: 41, output: 16, cache: 39 }],
    ['工具流中途供应商报错', toolHead() + toolPart('{"episode":1') +
      frame({ error: { message: '秘密' } }), 'provider_error', null],
    ['工具流未知结束原因', withArgs(ok, { finish: 'content_filter' }), 'incomplete', { input: 41, output: 16, cache: 39 }],
  ]
  for (const [label, stream, status, usage] of cases) {
    let text = ''
    let calls = 0
    const write = await providerFor(oneRoute, { transport: () => { calls++; return new Response(stream) } })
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
    const write = await providerFor(oneRoute, { transport: (url, options) => {
      sent = JSON.parse(options.body)
      return new Response(stream)
    } })
    const result = await write(request, chunk => { text += chunk })
    assert.equal(Object.hasOwn(sent, 'tools'), false)
    assert.equal(result.status, 'incomplete')
    assert.equal(Object.hasOwn(result, 'proposal'), false)
    assert.deepEqual(result.usage, { input: 41, output: 16, cache: 39 })
    assert.equal(text, '')
  }
})

test('J127 工具流断流、取消和缺失收尾不交提议', async () => {
  const broken = await providerFor(oneRoute, { transport: () => new Response(
    toolHead() + toolPart('{"episode":1') + 'data: {"bad"\n\n',
  ) })
  const brokenResult = await broken({ ...task, episodeDraft: true }, () => assert.fail('不得输出正文'))
  assert.equal(brokenResult.status, 'interrupted')
  assert.equal(Object.hasOwn(brokenResult, 'proposal'), false)
  assert.equal(brokenResult.usage, null)

  const dropped = await providerFor(oneRoute, { transport: () => new Response(new ReadableStream({
    start(controller) { controller.error(new Error('上游秘密断流')) },
  })) })
  const droppedResult = await dropped({ ...task, episodeDraft: true }, () => assert.fail('不得输出正文'))
  assert.equal(droppedResult.status, 'interrupted')
  assert.equal(Object.hasOwn(droppedResult, 'proposal'), false)
  assert.doesNotMatch(JSON.stringify(droppedResult), /上游秘密断流/)

  const encoder = new TextEncoder()
  const control = new AbortController()
  let pulls = 0
  const stoppable = await providerFor(oneRoute, { transport: () => new Response(new ReadableStream({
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

test('S3-甲 模型目录是唯一口径：四个模型固定，缺省用目录第一个', () => {
  assert.deepEqual(MODEL_CATALOG, ['deepseek-v4.1-flash-eco-1214', 'deepseek-v4.1-flash-1214',
    'gpt-6.3-astra', 'gpt-6.2-sol'])
  assert.equal(DEFAULT_MODEL, 'deepseek-v4.1-flash-eco-1214')
})

test('S3-甲 显式选模：请求体与回执都精确等于所选模型', async () => {
  const calls = []
  const write = await providerFor(twoRoutes, { transport: (url, options) => {
    calls.push(JSON.parse(options.body))
    return new Response(delta('正文') + stop + bill + end)
  } })
  const result = await write({ ...task, model: 'gpt-6.3-astra' }, () => {})
  assert.equal(calls.length, 1)
  assert.equal(calls[0].model, 'gpt-6.3-astra')
  assert.equal(result.requested, 'gpt-6.3-astra')
  assert.equal(result.status, 'written')
})

test('S3-甲 未知模型本地拒绝：错误含模型名，transport 零调用，不换默认模型', async () => {
  let calls = 0
  const write = await providerFor(twoRoutes, { transport: () => { calls++; return new Response('') } })
  await assert.rejects(write({ ...task, model: 'gpt-5' }, () => {}), error => {
    assert.match(error.message, /gpt-5/)
    assert.doesNotMatch(error.message, /test-key|密钥|deepseek-v4\.1-flash-eco-1214/)
    return true
  })
  assert.equal(calls, 0)
})

test('S3-甲 不传模型时用目录默认模型', async () => {
  let sent
  const write = await providerFor(twoRoutes, { transport: (url, options) => {
    sent = JSON.parse(options.body)
    return new Response(delta('正文') + stop + end)
  } })
  const result = await write(task, () => {})
  assert.equal(sent.model, 'deepseek-v4.1-flash-eco-1214')
  assert.equal(result.requested, 'deepseek-v4.1-flash-eco-1214')
})

test('DeepSeek 显式思考档位发 reasoning_effort，缺省直接回答与其他模型保持原请求体', async () => {
  const bodies = []
  const write = await providerFor(oneRoute, { transport: (url, options) => {
    bodies.push(JSON.parse(options.body))
    return new Response(delta('正文') + stop + bill + end)
  } })
  const defaultResult = await write({ ...task, direct: true }, () => {})
  assert.equal(defaultResult.requested, DEFAULT_MODEL)
  assert.deepEqual(bodies[0], {
    model: DEFAULT_MODEL, messages: task.messages, max_tokens: 512,
    stream: true, stream_options: { include_usage: true },
    thinking: { type: 'disabled' },
  })

  const low = await write({ ...task, direct: true, reasoningEffort: 'low' }, () => {})
  assert.equal(low.status, 'written')
  assert.deepEqual(bodies[1], {
    model: DEFAULT_MODEL, messages: task.messages, max_tokens: 512,
    stream: true, stream_options: { include_usage: true },
    reasoning_effort: 'low',
  })
  assert.equal(Object.hasOwn(bodies[1], 'thinking'), false)

  const medium = await write({ ...task, model: 'deepseek-v4.1-flash-1214', reasoningEffort: 'medium' }, () => {})
  assert.equal(medium.requested, 'deepseek-v4.1-flash-1214')
  assert.equal(bodies[2].reasoning_effort, 'medium')
  assert.equal(Object.hasOwn(bodies[2], 'thinking'), false)

  const other = await write({ ...task, model: 'gpt-6.3-astra', direct: true }, () => {})
  assert.equal(other.requested, 'gpt-6.3-astra')
  assert.deepEqual(bodies[3], {
    model: 'gpt-6.3-astra', messages: task.messages, max_tokens: 512,
    stream: true, stream_options: { include_usage: true },
    thinking: { type: 'disabled' },
  })
})

test('DeepSeek 以外模型与非法思考档位本地拒绝，transport 零调用', async () => {
  let calls = 0
  const write = await providerFor(oneRoute, { transport: () => { calls++; return new Response('') } })
  for (const request of [
    { ...task, model: 'gpt-6.3-astra', reasoningEffort: 'low' },
    { ...task, model: 'gpt-6.2-sol', reasoningEffort: 'medium' },
    { ...task, reasoningEffort: 'high' },
    { ...task, reasoningEffort: 'disabled' },
    { ...task, reasoningEffort: 'LOW' },
    { ...task, reasoningEffort: '' },
    { ...task, reasoningEffort: 1 },
    { ...task, reasoningEffort: null },
  ]) {
    await assert.rejects(write(request, () => {}), TypeError)
  }
  assert.equal(calls, 0)
})

test('S3-甲 单块配置可加载并完成一次请求，不再要求备用块', async () => {
  let calls = 0
  const write = await providerFor('https://only.invalid/v1\n', { transport: () => {
    calls++
    return new Response(delta('正文') + stop + end)
  } })
  const result = await write(task, () => {})
  assert.equal(calls, 1)
  assert.equal(result.status, 'written')
})

test('S3-甲 旧格式配置（块内留模型行）报错，文件里的任何行都不被取用', async () => {
  const content = 'https://one.invalid/v1\nfile-key-should-not-leak\nmodel-one\n\nhttps://two.invalid/v1\nmodel-two'
  await withRoutes(content, async path => {
    const calls = []
    await assert.rejects(openModels({ file: path, readKey, transport: (url, options) => {
      calls.push(options.headers.Authorization)
      return new Response(delta('正文') + stop + end)
    } }), error => {
      assert.ok(error instanceof RouteConfigError)
      assert.match(error.message, /^模型配置无效/)
      assert.match(error.message, /配置只保留地址一行，模型由调用方选择/)
      assert.doesNotMatch(error.message, /file-key-should-not-leak|model-one|one\.invalid|two\.invalid|密钥/)
      return true
    })
    assert.deepEqual(calls, [])
  })
})

test('S3-甲 备用线路未配置时明确报错，不静默回落到主力', async () => {
  let calls = 0
  const write = await providerFor(oneRoute, { transport: () => { calls++; return new Response(delta('正文') + stop + end) } })
  await assert.rejects(write({ ...task, slot: 'backup' }, () => {}), /模型线路未配置：backup/)
  assert.equal(calls, 0)
})

test('S3-甲 两块配置两槽共用同一凭据，模型由目录决定而不是按槽各写一个', async () => {
  const content = 'https://primary.invalid/v1\n\nhttps://backup.invalid/v1/\n'
  const routes = await withRoutes(content, path => loadRoutes(path, readKey))
  assert.equal(routes.primary.key, 'test-key')
  assert.equal(routes.backup.key, 'test-key')
  assert.equal(Object.hasOwn(routes.primary, 'model'), false)
  assert.equal(Object.hasOwn(routes.backup, 'model'), false)
  const calls = []
  const write = await providerFor(content, { transport: (url, options) => {
    calls.push({ url: url.href, authorization: options.headers.Authorization, model: JSON.parse(options.body).model })
    return new Response(delta('正文') + stop + bill + end)
  } })
  const primary = await write(task, () => {})
  const backup = await write({ ...task, slot: 'backup' }, () => {})
  assert.deepEqual(calls, [
    { url: 'https://primary.invalid/v1/chat/completions', authorization: 'Bearer test-key', model: DEFAULT_MODEL },
    { url: 'https://backup.invalid/v1/chat/completions', authorization: 'Bearer test-key', model: DEFAULT_MODEL },
  ])
  assert.equal(primary.status, 'written')
  assert.equal(primary.requested, DEFAULT_MODEL)
  assert.equal(backup.status, 'written')
  assert.equal(backup.requested, DEFAULT_MODEL)
  for (const result of [primary, backup]) {
    assert.doesNotMatch(JSON.stringify(result), /test-key|primary\.invalid|backup\.invalid/)
  }
})

test('S2 凭据假端口抛错或返回空时 openModels 拒绝，错误含目标名不含密钥字样，transport 零调用', async () => {
  const target = 'Bobie.1214juben.Sub2API.v1'
  const failures = [
    async () => { throw new Error('port boom test-key') },
    async () => { throw new CredentialError(`无法读取本机凭据（${target}）：目标不存在`, { cause: new Error('missing') }) },
    async () => '',
    async () => undefined,
  ]
  for (const failingReadKey of failures) {
    let calls = 0
    await assert.rejects(providerFor(twoRoutes, { readKey: failingReadKey, transport: () => { calls++; return new Response('') } }), error => {
      assert.ok(error instanceof CredentialError, error?.message)
      assert.match(error.message, /Bobie\.1214juben\.Sub2API\.v1/)
      assert.doesNotMatch(error.message, /test-key|密钥|port boom/)
      return true
    })
    assert.equal(calls, 0)
  }
  await assert.rejects(providerFor(twoRoutes, { readKey: async () => { throw new Error('original-cause') }, transport: () => new Response('') }),
    error => error instanceof CredentialError && error.cause?.message === 'original-cause' && /读取失败/.test(error.message))
  await withRoutes(twoRoutes, async path => {
    await assert.rejects(loadRoutes(path),
      error => error instanceof CredentialError && /Bobie\.1214juben\.Sub2API\.v1/.test(error.message))
    await assert.rejects(loadRoutes(path, 'not-a-function'), CredentialError)
  })
  await assert.rejects(providerFor(twoRoutes, { readKey: null, transport: () => new Response('') }), CredentialError)
})

test('S2 凭据端口只调用一次，两槽共用同一凭据', async () => {
  let reads = 0
  const countingReadKey = async () => { reads++; return 'test-key' }
  const calls = []
  const write = await providerFor(twoRoutes, { readKey: countingReadKey, transport: (url, options) => {
    calls.push(options.headers.Authorization)
    return new Response(delta('正文') + stop + end)
  } })
  assert.equal((await write(task, () => {})).status, 'written')
  assert.equal((await write({ ...task, slot: 'backup' }, () => {})).status, 'written')
  assert.equal(reads, 1)
  assert.deepEqual(calls, ['Bearer test-key', 'Bearer test-key'])
})

test('S3-甲 上游 403 只调一次并原样保留状态与已知业务码，不换 key 不重试', async () => {
  const content = 'https://api.limingai.top/v1\n'
  await withRoutes(content, async path => {
    const calls = []
    const write = await openModels({ file: path, readKey, transport: (url, options) => {
      calls.push(options.headers.Authorization)
      return new Response(JSON.stringify({ code: 'INSUFFICIENT_BALANCE', message: 'x secret-denied' }), {
        status: 403, headers: { 'content-type': 'application/json' },
      })
    } })
    const result = await write(task, () => assert.fail('403 不得输出正文'))
    assert.deepEqual(calls, ['Bearer test-key'])
    assert.deepEqual(result, { status: 'rejected', slot: 'primary', requested: DEFAULT_MODEL,
      reported: null, usage: null, http: 403, billable: false, code: 'INSUFFICIENT_BALANCE' })
    assert.doesNotMatch(JSON.stringify(result), /test-key|secret-denied/)
  })
})

test('S3-甲 上游 402 只调一次并原样保留状态，不换 key 不重试', async () => {
  const calls = []
  const write = await providerFor(twoRoutes, { transport: (url, options) => {
    calls.push(options.headers.Authorization)
    return new Response('余额不足：secret-balance', { status: 402 })
  } })
  const result = await write(task, () => assert.fail('402 不得输出正文'))
  assert.deepEqual(calls, ['Bearer test-key'])
  assert.deepEqual(result, { status: 'rejected', slot: 'primary',
    requested: DEFAULT_MODEL, reported: null, usage: null, http: 402 })
  assert.doesNotMatch(JSON.stringify(result), /test-key|secret-balance/)
})

test('S2 凭据单值永不结束的拒绝流在停止信号下终止等待，不误报未计费', async () => {
  const calls = []
  const control = new AbortController()
  const encoder = new TextEncoder()
  const write = await providerFor(twoRoutes, { transport: (url, options) => {
    calls.push(options.headers.Authorization)
    control.abort()
    return new Response(new ReadableStream({
      start(controller) { controller.enqueue(encoder.encode('余额不足')) },
      cancel() {},
    }), { status: 402 })
  } })
  const result = await write({ ...task, signal: control.signal }, () => assert.fail('停止不得输出正文'))
  assert.equal(result.status, 'stopped')
  assert.deepEqual(calls, ['Bearer test-key'])
  assert.equal(Object.hasOwn(result, 'billable'), false)
  assert.doesNotMatch(JSON.stringify(result), /test-key/)
})

test('S2 凭据单值网络异常不重试，错误不泄露凭据或地址', async () => {
  let calls = 0
  const write = await providerFor('https://primary.invalid/v1\n', { transport: () => {
    calls++
    throw new Error('上游秘密 https://primary.invalid/v1 Bearer test-key')
  } })
  const result = await write(task, () => assert.fail('异常不得输出正文'))
  assert.equal(calls, 1)
  assert.equal(result.status, 'interrupted')
  assert.doesNotMatch(JSON.stringify(result), /test-key|primary\.invalid|上游秘密/)
})

test('无效模型配置拒绝且不泄露配置内容', async () => {
  const valid = 'https://one.invalid/v1\n\nhttps://two.invalid/v1\n'
  const cases = [
    ['块留有模型行', 'https://one.invalid/v1\nmodel-one\n\nhttps://two.invalid/v1\n'],
    ['块含三行', 'https://one.invalid/v1\nleak-key-one\nmodel-one\n\nhttps://two.invalid/v1\n'],
    ['块里有空行', 'https://one.invalid/v1\n\u00a0\n\nhttps://two.invalid/v1\n'],
    ['模型名含空格', 'https://one.invalid/v1\nbad model\n\nhttps://two.invalid/v1\n'],
    ['模型名非 ASCII', 'https://one.invalid/v1\n模型一\n\nhttps://two.invalid/v1\n'],
    ['两块地址挤在一块', 'https://one.invalid/v1\nhttps://two.invalid/v1\n'],
    ['备注含地址', valid + '\n\n备注 https://note.invalid/secret'],
    ['非 HTTPS', 'http://one.invalid/v1\n\nhttps://two.invalid/v1\n'],
    ['地址带凭据', 'https://user:pass@one.invalid/v1\n\nhttps://two.invalid/v1\n'],
    ['地址路径非法', 'https://one.invalid/api\n\nhttps://two.invalid/v1\n'],
    ['地址带查询', 'https://one.invalid/v1?leak=1\n\nhttps://two.invalid/v1\n'],
    ['文件为空', '\n'],
  ]
  for (const [label, content] of cases) {
    await withRoutes(content, async path => {
      let calls = 0
      await assert.rejects(openModels({ file: path, readKey, transport: () => { calls++; return new Response('') } }),
        error => {
          assert.match(error.message, /^模型配置无效/, label)
          assert.doesNotMatch(error.message, /leak|test-key|one\.invalid|two\.invalid|note\.invalid/, label)
          return true
        })
      assert.equal(calls, 0, label)
    })
  }
})

test('S3-甲 拒绝码仍按主机与形状白名单透传，不因重构放宽', async () => {
  for (const [label, base, body] of [
    ['同主机同形状', 'https://api.limingai.top/v1',
      JSON.stringify({ code: 'INSUFFICIENT_BALANCE', message: 'x' })],
    ['换主机同形状', 'https://other.example/v1',
      JSON.stringify({ code: 'INSUFFICIENT_BALANCE', message: 'x' })],
    ['同主机嵌套冒充', 'https://api.limingai.top/v1',
      JSON.stringify({ error: { code: 'INSUFFICIENT_BALANCE', message: 'x' } })],
  ]) {
    const write = await providerFor(base + '\n', { transport: () => new Response(body, {
      status: 403, headers: { 'content-type': 'application/json' },
    }) })
    const result = await write(task, () => assert.fail('拒绝不得输出正文'))
    assert.equal(result.status, 'rejected', label)
    assert.equal(result.http, 403, label)
    assert.equal(result.code ?? null, label === '同主机同形状' ? 'INSUFFICIENT_BALANCE' : null, label)
    assert.equal(Object.hasOwn(result, 'billable'), label === '同主机同形状', label)
  }
})

test('S3-甲 旧口径已清零：文档不再描述密钥行与多密钥轮换，旧配置夹具已删除', () => {
  const doc = readFileSync(fileURLToPath(new URL('../../docs/设计/架构与目录.md', import.meta.url)), 'utf8')
  for (const stale of ['末行为模型名', '中间 1 到多个非空行都是密钥', '切换下一个密钥', '多个密钥时按文件顺序使用',
    '旧三行单密钥格式仍兼容', '多密钥']) {
    assert.equal(doc.includes(stale), false, stale + ' 不得再描述已删除的旧行为')
  }
  for (const current of ['Windows 凭据管理器', '配置只保留地址一行', '模型目录', '显式选模', '不回落主力']) {
    assert.ok(doc.includes(current), current + ' 必须写明现行口径')
  }
  for (const fixture of ['./model-slots.fixture', './model-multikey.fixture']) {
    assert.equal(existsSync(new URL(fixture, import.meta.url)), false, fixture + ' 旧配置夹具应已删除')
  }
})
