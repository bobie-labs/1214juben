import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash, randomUUID } from 'node:crypto'
import { openIndex } from '../../apps/desktop/agent/memory/index.mjs'
import { search } from '../../apps/desktop/agent/memory/recall.mjs'
import { storyMemory } from '../../apps/desktop/agent/memory/service.mjs'
import { prepareWriting } from '../../apps/desktop/agent/writing.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { openGoals } from '../../apps/desktop/agent/goals/engine.mjs'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'
import { bindDevice } from '../../apps/gateway/src/activation/device.mjs'
import { deviceKeyFromCredential } from '../../apps/gateway/src/activation/device-key.mjs'
import { openDeviceClient } from '../../apps/gateway/src/activation/device-client.mjs'
import { fixture } from './goal-book.mjs'
import { emptyMap, setField, serializeMap } from '../../apps/desktop/planning/story-map-core.mjs'
import { resolveEpisodeDependencies, setEpisodePlan } from '../../apps/desktop/planning/episode-plan-core.mjs'

const author = '让她念出铜铃刻字。'
const answer = '听潮'

function openBook(t) {
  const pages = new Map()
  const versions = new Map()
  const project = randomUUID()
  const reads = []
  const originals = []
  const digest = text => createHash('sha256').update(text).digest('hex')
  function add(episode, text, season = 1, id = project) {
    const target = { project: id, season, episode }
    const name = JSON.stringify(target)
    const operation = randomUUID()
    const number = (pages.get(name)?.revision.number ?? 0) + 1
    const receipt = { operation, target, base: number - 1, sha256: digest(text),
      restored_from: null, references: [] }
    const revision = { project: id, season: 's' + season, entry: 'ep' + episode, number }
    const page = { receipt, revision, text, status: 'saved' }
    pages.set(name, page)
    versions.set(operation, page)
    return operation
  }
  function setMap(text) {
    const target = { project, document:'map' }
    const key = 'map:' + project
    const operation = randomUUID()
    const number = (pages.get(key)?.revision.number ?? 0) + 1
    const revision = { project, season:'series', entry:'map', number }
    const page = { receipt:{ operation, target, base: revision - 1, sha256:digest(text),
      restored_from: null, references: [] }, revision, text, status:'saved' }
    pages.set(key, page)
    versions.set(operation, page)
    return operation
  }
  const shelf = async request => {
    const rows = [...pages.values()].filter(page => page.receipt.target.project === request.project)
    if (request.action === 'list') return { ok: true, value: [{ id: project, title: '潮汐账本', market: 'CN' }] }
    if (request.action === 'episodes') return { ok: true, value: rows
      .filter(page => page.receipt.target.episode !== undefined)
      .map(page => ({ ...page.receipt, sha256: digest(page.text) })) }
    if (request.action === 'sources') {
      assert.ok(request.operations.length <= 32)
      reads.push(request.operations.length)
      originals.push(...request.operations)
      return { ok: true, value: request.operations.map(operation => {
        const page = rows.find(row => row.receipt.operation === operation)
        return page && { ...page, receipt: { ...page.receipt, sha256: digest(page.text) } }
      }) }
    }
    if (request.action === 'save') {
      const { target, operation, base, text, dependencies = [] } = request
      const name = JSON.stringify(target)
      const current = pages.get(name)
      assert.equal(current?.revision.number ?? 0, base.number)
      for (const dep of dependencies) {
        if (dep.target.episode === undefined) continue
        const page = pages.get(JSON.stringify(dep.target))
        if ((page?.revision.number ?? 0) !== dep.revision.number)
          return { ok: false, value: { code: 'stale_inputs' } }
      }
      const number = base.number + 1
      const receipt = { operation, target, base: base.number, sha256: digest(text),
        restored_from: null, references: request.references ?? [] }
      const revision = { project: target.project,
        season: target.season !== undefined ? 's' + target.season : 'series',
        entry: target.episode !== undefined ? 'ep' + target.episode : target.document, number }
      const page = { receipt, revision, text, status: 'saved' }
      pages.set(name, page)
      versions.set(operation, page)
      return { ok: true, value: { status: 'saved', text, revision, receipt } }
    }
    if (request.action === 'lookup') {
      const page = versions.get(request.operation)
      const same = page && ['project', 'season', 'episode', 'document']
        .every(field => page.receipt.target[field] === request.target?.[field])
      return same ? { ok: true, value: page }
        : { ok: false, value: { code: 'unknown', message: '没有找到本集的操作记录' } }
    }
    assert.equal(request.action, 'read')
    const { target } = request
    if (target.document === 'map') return { ok: true, value: pages.get('map:' + target.project) ||
      { status: 'empty', text: '', revision: { project: target.project, season: 'series', entry: 'map', number: 0 } } }
    if (target.episode === undefined) return { ok: true, value: pages.get(JSON.stringify(target)) ||
      { status: 'empty', text: '', revision: { project: target.project,
        season: target.season !== undefined ? 's' + target.season : 'series', entry: target.document, number: 0 } } }
    const name = target.episode === undefined ? null : JSON.stringify({ project: target.project, season: target.season, episode: target.episode })
    if (name && pages.has(name)) originals.push(pages.get(name).receipt.operation)
    return { ok: true, value: name && pages.get(name) ||
      { status: 'empty', text: '', revision: { project: target.project, season: 's' + target.season, number: 0 } } }
  }
  const index = openIndex(':memory:', shelf)
  t.after(() => index.close())
  return { project, add, setMap, shelf, index, reads, originals, digest }
}

function seed(book, episode30 = `铜铃上刻的两个字是「${answer}」。`) {
  const script = {
    30: episode30,
    80: '排练厅墙上的大字：自查动作和道具。',
    81: '他没法改变局面，也没有别的选择。',
    82: '她不愿再回忆那场排练，白板上列着时间、姓名和道具。',
    83: '话筒掉了，这时人物上场，再说一遍‘不要重复介绍’。',
    84: '对手把门甩上，动作重复了三次。',
  }
  for (let n = 1; n <= 149; n++) book.add(n, script[n] ?? '雨停。')
}

function parseContext(messages) {
  const text = messages?.[1]?.content ?? ''
  return JSON.parse(text.slice(text.indexOf('\n') + 1))
}

function savePage(book, season, episode, text, { revision = 1, operation = randomUUID() } = {}) {
  book.pages.set(season === 1 ? episode : season + ':' + episode, {
    text, status: 'saved', revision: { number: revision },
    receipt: { operation, target: { project: book.request.project, season, episode },
      base: revision - 1, sha256: digest(text), restored_from: null, references: [] },
  })
  return operation
}


const closingOld = '青瓷碗倒扣在堂鼓上，就连演三夜。'
const closingRule = '青瓷碗倒扣在堂鼓上，就取消今晚的演出。只有报幕人知道这个约定。'
const closingEnding = '她当众把青瓷碗倒扣在堂鼓上。'
const closingBranches = [
  [35, '她把旧锁匙擦亮后压回箱底，谁也没有再提。'],
  [101, '罐头在灶台上冒着热气，窗外的风停了。'],
  [40, '洋槐树的影子越过院墙，落在空水缸边。'],
]
const closingBody = closingBranches.map(([, text]) => text).join('') + '掌声'.repeat(150) + closingEnding
const closingRows = [
  [1, '旧季开场，锣声响起。'], [29, '第29集的旧事。'], [30, closingOld], [30, closingRule],
  [31, '第31集的旧事。'], [39, '台下响起掌声。'], [75, '掌声停了。'], [99, '第99集的旧事。'],
  ...closingBranches, [200, closingBody],
]

function seedClosing(book) {
  for (const [episode, text] of closingRows) book.add(episode, text)
}


const card = (query, expected = author) => [{
  id: 'T1', version: 1, title: '测试手法', source: '本机测试',
  technique: query === expected ? '作者原话手法' : '编排附文手法',
  avoid: '避免套话', check: '核对动作',
}]

function openWriting(t, book, { provider, expected = author } = {}) {
  const ledger = openLedger(':memory:')
  const calls = []
  const queries = []
  const contextQueries = []
  const write = async (request, emit) => {
    calls.push(request)
    const body = await provider?.(request, calls.length, emit) ?? '第150集，她念出那两个字。'
    emit(body)
    return { status: 'written', usage: { input: 20, output: 10 } }
  }
  const owner = 'c'.repeat(64)
  const credential = createHash('sha256').update(owner).digest('hex')
  const session = bindDevice(ledger, owner, write)
  const credits = openDeviceClient(session, deviceKeyFromCredential(credential), credential)
  credits.redeem(ledger.issue(1, 'test'))
  const journal = openJournal(':memory:')
  const memory = storyMemory(book.index, credits.write)
  const recall = memory.context
  memory.context = input => { contextQueries.push(input); return recall(input) }
  const methods = args => {
    queries.push(args)
    return card(args.query, expected)
  }
  const agent = studioAgent({ shelf: book.shelf, journal, write: credits.write, memory, methods })
  const goals = openGoals({ file: ':memory:', journal, agent, shelf: book.shelf, credits, memory })
  t.after(async () => {
    await goals.close()
    journal.close()
    ledger.close()
  })
  return { agent, goals, credits, journal, memory, calls, queries, contextQueries }
}

test('P05 连续写作短委托按作者原话取回第30集，起止集另在材料里', async t => {
  const book = openBook(t)
  seed(book)
  const { goals, journal, calls, queries, contextQueries, credits } = openWriting(t, book)
  const request = { project: book.project, season: 1, id: randomUUID(), action: 'start', start: 150, end: 150, prompt: author }
  goals.execute(request)
  await goals.wait()
  const status = goals.execute({ ...request, action: 'status' })
  assert.equal(status.state, 'done')
  assert.equal(status.saved, 1)
  assert.equal(calls.length, 1)
  assert.equal(status.usage.paid, 30)
  assert.equal(calls[0].task, request.id)
  const context = parseContext(calls[0].messages)
  assert.equal(context.season, 1)
  assert.equal(context.part, 150)
  assert.deepEqual(context.range, { start: 150, end: 150 })
  assert.equal(context.fragment, undefined)
  const evidence = context.memory?.sources?.find(row => row.season === 1 && row.episode === 30)
  assert.ok(evidence, 'model messages must carry S1E30: ' + JSON.stringify(context.memory?.sources))
  assert.match(evidence.text, /听潮/)
  assert.ok(!context.memory.sources.some(row => row.episode >= 80 && row.episode <= 84))
  const sent = calls[0].messages.at(-1).content
  assert.equal(sent, author)
  assert.equal(contextQueries.length, 1)
  assert.equal(contextQueries[0].prompt, author)
  assert.equal(queries.length, 1)
  assert.equal(queries[0].query, author)
  assert.equal(queries[0].market, 'CN')
  assert.equal(queries[0].task, 'episode')
  assert.equal(context.optional[0].technique, '作者原话手法')
  const turn = journal.page({ project: book.project, season: 1 }, 150).at(-1)
  assert.equal(turn.prompt, '连续写作 · 第 150 集\n' + author)
  assert.equal(JSON.parse(journal.find(turn.operation).input).prompt, author)
  assert.ok(turn.dependencies.some(dep => dep.target?.season === 1 && dep.target.episode === 30 && dep.revision.number === 1))
  assert.equal((await book.shelf({ action: 'read', target: { project: book.project, season: 1, episode: 150 } })).value.text, '第150集，她念出那两个字。')
  assert.equal(credits.balance().balance, 99_999_970)
})

test('P05 中英混写委托正确切开交界，实际请求带回第30集票号 71', async t => {
  for (const prompt of ['请她读出VIP票号。', '让AI念出票号。']) {
    const book = openBook(t)
    seed(book, '票号印的是「71」。')
    const { goals, calls, queries } = openWriting(t, book, { expected: prompt })
    const request = { project: book.project, season: 1, id: randomUUID(), action: 'start', start: 150, end: 150, prompt }
    goals.execute(request)
    await goals.wait()
    const status = goals.execute({ ...request, action: 'status' })
    assert.equal(status.state, 'done')
    assert.equal(status.saved, 1)
    assert.equal(calls.length, 1)
    assert.equal(queries.length, 1)
    assert.equal(queries[0].query, prompt)
    const context = parseContext(calls[0].messages)
    const evidence = context.memory?.sources?.find(row => row.season === 1 && row.episode === 30)
    assert.ok(evidence, prompt + ' model messages must carry S1E30: ' + JSON.stringify(context.memory?.sources))
    assert.match(evidence.text, /71/)
    assert.equal(context.optional[0].technique, '作者原话手法')
  }
})

test('P05 中英混排保留英文数字与完整原句匹配', async t => {
  const book = openBook(t)
  seed(book, '票号印的是「71」，旁边写着VIP。')
  const memory = storyMemory(book.index)
  const exact = await memory.lookup({ project: book.project, query: '票号印的是「71」，旁边写着VIP。' })
  assert.equal(exact.hits[0].episode, 30)
  assert.equal(exact.hits[0].exact, true)
  for (const query of ['请她读出VIP票号。', '让AI念出票号。', '71', 'VIP']) {
    const { hits } = await memory.lookup({ project: book.project, query })
    const hit = hits.find(row => row.season === 1 && row.episode === 30)
    assert.ok(hit, query + ' must find S1E30: ' + JSON.stringify(hits.map(row => row.episode)))
    assert.match(hit.text, /71/)
  }
})

test('J45-AA15 起止集与未采用片段只随任务进入写作材料，不写进作者原话也不主导检索和方法', async t => {
  const book = openBook(t)
  seed(book)
  const memory = storyMemory(book.index)
  const queries = []
  const contexts = []
  const recall = memory.context
  memory.context = input => {
    contexts.push(input)
    return recall(input)
  }
  const methods = args => {
    queries.push(args)
    return card(args.query)
  }
  const read = request => book.shelf(request).then(result => result.value)
  const fragment = '中断残稿：她把蓝鲨标本锁进抽屉。'
  const result = await prepareWriting({
    key: { project: book.project, season: 1 },
    project: { title: '潮汐账本', market: 'CN' },
    request: { part: 150, prompt: author, revision: 0, kind: 'compose' },
    read, history: [], methods, memory, range: { start: 150, end: 152 }, fragment,
  })
  const context = parseContext(result.messages)
  const evidence = context.memory?.sources?.find(row => row.season === 1 && row.episode === 30)
  assert.ok(evidence, 'author prompt must still retrieve S1E30: ' + JSON.stringify(context.memory?.sources))
  assert.match(evidence.text, /听潮/)
  assert.equal(result.messages.at(-1).content, author)
  assert.deepEqual(context.range, { start: 150, end: 152 })
  assert.equal(context.fragment, fragment)
  assert.match(result.messages[0].content, /range/)
  assert.match(result.messages[0].content, /fragment/)
  assert.equal(JSON.stringify(context.material).includes('蓝鲨'), false)
  assert.equal(JSON.stringify(context.memory ?? {}).includes('蓝鲨'), false)
  assert.equal(contexts.length, 1)
  assert.equal(contexts[0].prompt, author)
  assert.equal(contexts[0].prompt.includes('蓝鲨'), false)
  assert.equal(queries.length, 1)
  assert.equal(queries[0].query, author)
  assert.equal(context.optional[0].technique, '作者原话手法')
})

test('J45-AA15 连写三集交给编剧的作者原话逐字一致，起止集单列，末集不追加收束', async t => {
  const prompt = '第150集必须在本集把录音笔放回抽屉；第151集才决定公布；第152集把交不交原件留给下一季。再让她念出铜铃刻字。'
  const book = openBook(t)
  seed(book)
  const expected = prompt
  const { goals, journal, calls, queries, contextQueries, credits } = openWriting(t, book, {
    expected,
    provider: (_req, n) => '第' + (149 + n) + '集正文。',
  })
  const request = { project: book.project, season: 1, id: randomUUID(), action: 'start', start: 150, end: 152, prompt }
  goals.execute(request)
  await goals.wait()
  const status = goals.execute({ ...request, action: 'status' })
  assert.equal(status.state, 'done')
  assert.equal(status.saved, 3)
  assert.equal(status.skipped, 0)
  assert.equal(calls.length, 3)
  assert.equal(status.usage.paid, 3 * 30)
  assert.equal(status.arc, undefined)
  assert.equal(contextQueries.length, 3)
  assert.equal(queries.length, 3)
  for (const [index, call] of calls.entries()) {
    assert.equal(call.messages.at(-1).content, prompt)
    assert.doesNotMatch(JSON.stringify(call.messages),
      /用人物选择改变局面|这是本次委托的最后一集|最后一集要用看得见的行动兑现作者要求|根据总篇幅分配节奏|中断前未完成的片段，仅供重写本集时参考/)
    const context = parseContext(call.messages)
    assert.equal(context.part, 150 + index)
    assert.deepEqual(context.range, { start: 150, end: 152 })
    assert.equal(context.fragment, undefined)
    assert.equal(context.possible, undefined)
    assert.equal(context.optional[0].technique, '作者原话手法')
    const evidence = context.memory?.sources?.find(row => row.season === 1 && row.episode === 30)
    assert.ok(evidence, 'episode ' + context.part + ' must carry S1E30: ' + JSON.stringify(context.memory?.sources))
    assert.match(evidence.text, /听潮/)
    assert.equal((await book.shelf({ action: 'read', target: { project: book.project, season: 1, episode: 150 + index } })).value.text,
      '第' + (150 + index) + '集正文。')
  }
  for (const call of contextQueries) assert.equal(call.prompt, prompt)
  for (const call of queries) assert.equal(call.query, prompt)
  for (const part of [150, 151, 152]) {
    const [turn] = journal.page({ project: book.project, season: 1 }, part)
    assert.equal(turn.prompt, '连续写作 · 第 ' + part + ' 集\n' + prompt)
    assert.equal(JSON.parse(journal.find(turn.operation).input).prompt, prompt)
  }
  const replay = goals.execute(request)
  assert.equal(replay.state, 'done')
  assert.equal(calls.length, 3)
  assert.equal(credits.balance().balance, 100_000_000 - 3 * 30)
})

test('J45-AA15 中断续写只把未采用片段按参考交给写作入口，不改写作者原话也不混进检索', async t => {
  const book = openBook(t)
  seed(book)
  const prompt = '第150集只让她把录音笔放进抽屉，别让任何人作新选择。再让她念出铜铃刻字。'
  const fragment = '未采用的残稿：她把录音笔藏进蓝鲨标本柜。'
  const ready = Promise.withResolvers()
  const gate = Promise.withResolvers()
  const { goals, journal, calls, queries, contextQueries, credits } = openWriting(t, book, {
    expected: prompt,
    provider: async (_req, n, emit) => {
      if (n === 1) {
        emit(fragment)
        ready.resolve()
        await gate.promise
        return ''
      }
      return '第150集，她把录音笔放进抽屉。'
    },
  })
  const request = { project: book.project, season: 1, id: randomUUID(), action: 'start', start: 150, end: 150, prompt }
  goals.execute(request)
  await ready.promise
  goals.execute({ ...request, action: 'stop' })
  gate.resolve()
  await goals.wait()
  const paused = goals.execute({ ...request, action: 'status' })
  assert.equal(paused.state, 'paused')
  assert.equal(paused.saved, 0)
  const stopped = calls[0].operation
  goals.execute({ ...paused, action: 'resume' })
  await goals.wait()
  const status = goals.execute({ ...request, action: 'status' })
  assert.equal(status.state, 'done')
  assert.equal(status.saved, 1)
  assert.equal(calls.length, 2)
  assert.equal(status.usage.paid, 60)
  const prior = journal.find(stopped)
  assert.equal(prior.turn.state, 'stopped')
  assert.equal(prior.turn.body, fragment)
  assert.equal(prior.turn.prompt, '连续写作 · 第 150 集\n' + prompt)
  assert.equal(JSON.parse(prior.input).prompt, prompt)
  assert.notEqual(calls[1].operation, stopped)
  assert.equal(JSON.parse(journal.find(calls[1].operation).input).after, stopped)
  const resumed = calls[1]
  assert.equal(resumed.messages.at(-1).content, prompt)
  const context = parseContext(resumed.messages)
  assert.equal(context.part, 150)
  assert.deepEqual(context.range, { start: 150, end: 150 })
  assert.equal(context.fragment, fragment)
  assert.equal(context.possible, undefined)
  assert.equal(JSON.stringify(context.material).includes('蓝鲨'), false)
  assert.equal(JSON.stringify(context.memory ?? {}).includes('蓝鲨'), false)
  assert.equal(context.optional[0].technique, '作者原话手法')
  const evidence = context.memory?.sources?.find(row => row.season === 1 && row.episode === 30)
  assert.ok(evidence, 'resumed request must carry S1E30 from author prompt: ' + JSON.stringify(context.memory?.sources))
  assert.match(evidence.text, /听潮/)
  const turns = journal.page({ project: book.project, season: 1 }, 150)
  assert.equal(turns.length, 2)
  assert.equal(turns[0].operation, stopped)
  assert.equal(turns[0].state, 'stopped')
  assert.equal(turns[0].body, fragment)
  assert.equal(turns[1].state, 'written')
  assert.equal(turns[1].prompt, '连续写作 · 第 150 集\n' + prompt)
  assert.equal(JSON.parse(journal.find(resumed.operation).input).prompt, prompt)
  assert.equal(turns[1].operation, resumed.operation)
  for (const call of contextQueries) {
    assert.equal(call.prompt, prompt)
    assert.equal(call.prompt.includes('蓝鲨'), false)
  }
  for (const call of queries) {
    assert.equal(call.query, prompt)
    assert.equal(call.query.includes('蓝鲨'), false)
  }
  assert.equal((await book.shelf({ action: 'read', target: { project: book.project, season: 1, episode: 150 } })).value.text,
    '第150集，她把录音笔放进抽屉。')
  assert.equal(credits.balance().balance, 99_999_940)
})

test('P05 正常非 Goal 写作仍由作者原话驱动检索与方法，不额外发请求', async t => {
  const book = openBook(t)
  seed(book)
  const { agent, calls, queries } = openWriting(t, book)
  await agent.run({ project: book.project, season: 1, operation: randomUUID(), kind: 'compose',
    part: 150, revision: 0, prompt: author, after: null }, () => {})
  assert.equal(calls.length, 1)
  assert.equal(queries.length, 1)
  assert.equal(queries[0].query, author)
  const context = parseContext(calls[0].messages)
  assert.equal(context.range, undefined)
  assert.equal(context.fragment, undefined)
  assert.equal(context.optional[0].technique, '作者原话手法')
  const evidence = context.memory?.sources?.find(row => row.season === 1 && row.episode === 30)
  assert.ok(evidence, 'normal compose must carry S1E30: ' + JSON.stringify(context.memory?.sources))
  assert.match(evidence.text, /听潮/)
  assert.equal(calls[0].messages.at(-1).content, author)
})

test('P05 长委托前中后都能取回第30集，资料与返回条数仍有界', async t => {
  const book = openBook(t)
  seed(book)
  const memory = storyMemory(book.index)
  const lead = '前面她从码头出发，沿山路回到旧镇，看见巷子边晾着一串墨蓝色的校服，最远处还亮着一盏豆油灯。少年送给她的凉糕没来得及吃，就被小狗叼走了。上集她找到了可以证明自己身世的物件，又在车站听见那个熟悉的声音。这一集我们要回到那间小铺。'
  const ask = '请她读出铜铃上刻的两个字。'
  const extra = '旧楼的窗台摆着半盏凉茶，青石台阶上落满薄薄的灰尘，院门旁的木牌写着模糊的姓氏。'
  const prompts = {
    front: ask + lead,
    middle: lead + ask + extra,
    end: lead + extra + ask,
  }
  for (const [label, prompt] of Object.entries(prompts)) {
    assert.ok(prompt.length <= 240)
    const found = await memory.context({ project: book.project, season: 1, episode: 150, prompt, recent: '' })
    assert.ok(found, label)
    const evidence = found.memory.sources.find(row => row.season === 1 && row.episode === 30)
    assert.ok(evidence, label + ' recall must carry S1E30: ' + JSON.stringify(found.memory.sources.map(row => row.episode)))
    assert.match(evidence.text, /听潮/)
    assert.ok(found.memory.sources.length <= 7)
    assert.ok(found.dependencies.length <= 31)
    assert.ok(JSON.stringify(found.memory).length < 8000)
    const lookup = await memory.lookup({ project: book.project, query: prompt })
    const hit = lookup.hits.find(row => row.season === 1 && row.episode === 30)
    assert.ok(hit, label + ' lookup must carry S1E30: ' + JSON.stringify(lookup.hits.map(row => row.episode)))
    assert.match(hit.text, /听潮/)
    assert.ok(lookup.hits.length <= 20)
  }
  const flood = await memory.lookup({ project: book.project, query: '雨停' })
  assert.equal(flood.total, 149)
  assert.equal(flood.hits.length, 20)
})

test('P05 旧事实手改后新原文进入依赖，跨季与另一作品不混入', async t => {
  const book = openBook(t)
  seed(book)
  book.add(30, '下一季的铜铃刻着「逆浪」。', 2)
  const other = randomUUID()
  book.add(30, '另一部同名戏的铜铃刻着「别字」。', 1, other)
  const memory = storyMemory(book.index)
  const input = { project: book.project, season: 1, episode: 150, prompt: author, recent: '' }
  const before = await memory.context(input)
  assert.match(before.memory.sources.find(row => row.episode === 30).text, /听潮/)
  assert.doesNotMatch(JSON.stringify(before.memory), /逆浪|别字/)
  book.reads.length = 0
  book.add(30, `铜铃上刻的两个字变成了「观澜」。`)
  const fresh = await memory.context(input)
  assert.equal(book.reads[0], 1)
  const evidence = fresh.memory.sources.find(row => row.season === 1 && row.episode === 30)
  assert.equal(evidence.revision, 2)
  assert.match(evidence.text, /观澜/)
  assert.doesNotMatch(JSON.stringify(fresh.memory), /听潮|逆浪|别字/)
  assert.ok(fresh.dependencies.some(dep => dep.target?.season === 1 && dep.target.episode === 30 &&
    dep.revision?.season === 's1' && dep.revision?.entry === 'ep30' && dep.revision.number === 2))
  assert.ok(fresh.dependencies.every(dep => dep.target.project === book.project && dep.target.season === 1))
})

test('同集纲承接与索引命中在写作中只供一次原稿，审稿可引用同一出处', async t => {
  const book = openBook(t)
  const old = '铜铃刻着听潮。妹妹只听见铃声。'
  const revised = '铜铃刻着观澜。'
  let fifth
  for (let episode = 1; episode <= 200; episode++) {
    if (episode === 4 || episode === 7) continue
    const operation = book.add(episode, episode === 5 ? old : episode === 9 ? '妹妹说她见过刻字。' : '外面下雨。')
    if (episode === 5) fifth = operation
  }
  book.add(5, '下一季的铜铃刻着逆浪。', 2)
  let doc = emptyMap(book.project)
  for (const episode of [4,5,6]) doc = setEpisodePlan(doc, { season:1, episode, fields:{ action:'让妹妹走出门。' } })
  doc = setEpisodePlan(doc, { season:1, episode:9, fields:{ action:'核对铜铃。' },
    dependencies:resolveEpisodeDependencies(doc,1,[4,5,6],9) })
  book.setMap(serializeMap(doc,book.project))
  const { agent, calls, memory } = openWriting(t, book, { provider(request) {
    if (!request.messages[1].content.startsWith('{')) return '妹妹侧耳听铜铃。'
    const { 本集及参考原文: sources } = JSON.parse(request.messages[1].content)
    const proof = sources.find(source=>source.season===1 && source.part===5)?.text.match(/【([^】]+)】铜铃刻着观澜。/)?.[1]
    assert.ok(proof)
    assert.equal(sources.filter(source=>source.season===1 && source.part===5).length,1)
    assert.ok(!sources.some(source=>source.part===4 || source.part===7 || source.season===2))
    return JSON.stringify({ edits:[{ change:'0-1', proof, reason:'核对原刻字。', after:'妹妹只听见铜铃响。' }] })
  } })
  await memory.remember(book.project,[{ operation:fifth, recap:'铜铃留在台上。', facts:[{
    about:'铜铃', matter:'刻字', change:'妹妹没有看见刻字',
    knowledge:'妹妹只听见铃声。', quote:'妹妹只听见铃声。',
    knows:[{who:'妹妹',state:'unknown',via:'只听见铜铃'}],
  }] }])
  const [fact] = (await memory.lookup({ project:book.project, query:'铜铃' })).facts
  await memory.correct(book.project, { season:1, episode:5, revision:1, sourceKey:fact.id,
    decision:'corrected', fields:{change:'作者核实：妹妹没有看见刻字'}, basis:'只听到铃声' })
  const prompt = '写妹妹和铜铃的这一场。'
  const run = { project:book.project, season:1, part:9, revision:1, prompt, after:null }
  book.originals.length=0
  const compose = { ...run, operation:randomUUID(), kind:'compose' }
  await agent.run(compose,()=>{})
  const draft = parseContext(calls[0].messages)
  assert.deepEqual(draft.material.filter(row=>Number.isInteger(row.name)).map(row=>row.name),[6,8])
  assert.deepEqual(draft.plan.fromText,[{season:1,episode:5,revision:1,text:old}])
  assert.equal(book.originals.filter(operation=>operation===fifth).length,1)
  const hit = draft.memory.sources.find(source=>source.episode===5)
  assert.equal(hit.text,undefined)
  assert.equal(hit.facts[0].knows[0].state,'unknown')
  assert.equal(hit.facts[0].status,'corrected')
  assert.equal(draft.memory.overview.flatMap(group=>group.sample).find(sample=>sample.episode===5).excerpt,undefined)
  const turn = agent.room(run).turns.at(-1)
  assert.equal(turn.dependencies.filter(dep=>dep.target.episode===5).length,1)
  const newFifth = book.add(5,revised)
  assert.equal((await agent.accept({...compose,text:turn.body})).value.code,'stale_inputs')
  const review = { ...run, prompt:'核对本集前情。', operation:randomUUID(), kind:'review', after:compose.operation }
  await agent.run(review,()=>{})
  const verdict = agent.room(run).turns.at(-1)
  assert.equal(verdict.body,'妹妹只听见铜铃响。')
  assert.equal(verdict.dependencies.find(dep=>dep.target.episode===5).revision.number,2)
  assert.ok(book.originals.includes(newFifth))
})

test('续季首集同时承接上季末集时共用原稿和季末依赖', async t => {
  const book = openBook(t)
  const ending = '她把铜铃留在案上。'
  const finale = book.add(9,ending)
  book.add(1,'她去拿案上的铜铃。',2)
  let doc = setEpisodePlan(emptyMap(book.project),{ season:1, episode:9, fields:{action:ending} })
  doc = setEpisodePlan(doc,{ season:2, episode:1, fields:{action:'接住上季。'},
    dependencies:resolveEpisodeDependencies(doc,1,[9]) })
  book.setMap(serializeMap(doc,book.project))
  const { agent, calls } = openWriting(t,book)
  await book.index.pages(book.project)
  book.originals.length=0
  const request = { project:book.project, season:2, part:1, revision:1, kind:'compose',
    operation:randomUUID(), prompt:'接续铜铃。', after:null }
  await agent.run(request,()=>{})
  const draft = parseContext(calls[0].messages)
  assert.deepEqual(draft.plan.fromText,[{season:1,episode:9,revision:1,text:ending}])
  assert.deepEqual(draft.memory.closing,{season:1,episode:9,revision:1,fromPlan:true})
  assert.equal(book.originals.filter(operation=>operation===finale).length,1)
  const dependencies = agent.room(request).turns.at(-1).dependencies.filter(dep=>dep.target.episode===9)
  assert.equal(dependencies.length,1)
  assert.equal(dependencies[0].season_end,true)
})

test('J61 选段另写从明确要求和选区两端取证，弃句独有关键词不能召回，改稿后取新版', async t => {
  const book = openBook(t)
  seed(book)
  book.add(40, '地下室的玻璃柜里摆着一条蓝鲨标本。')
  book.add(151, '未来的一集也提到铜铃和蓝鲨。')
  const head = '铜铃还挂在门边。'
  const cutText = '她想起蓝鲨标本就发抖。'
  const tail = '风从门缝吹进来。'
  book.add(150, head + cutText + tail)
  const { agent, journal, calls } = openWriting(t, book)
  const request = { project: book.project, season: 1, operation: randomUUID(), kind: 'retake',
    part: 150, revision: 1, prompt: '请核对铜铃上的字，让她摸一下铃身。', after: null,
    cut: { start: head.length, end: head.length + cutText.length } }
  await agent.run(request, () => {})
  assert.equal(calls.length, 1)
  const content = JSON.parse(calls[0].messages[1].content)
  const evidence = content.memory?.sources?.find(row => row.season === 1 && row.episode === 30)
  assert.ok(evidence, 'retake request must carry S1E30: ' + JSON.stringify(content.memory))
  assert.equal(evidence.season, 1)
  assert.equal(evidence.revision, 1)
  assert.equal(evidence.line, 1)
  assert.match(evidence.text, /听潮/)
  assert.ok(content.memory.sources.length <= 4)
  assert.equal(content.memory.overview, undefined)
  assert.equal(content.memory.sources.some(row => row.episode === 40), false)
  assert.equal(content.memory.sources.some(row => row.episode >= 147), false)
  const raw = JSON.stringify(calls[0].messages)
  assert.ok(!raw.includes('蓝鲨'))
  assert.ok(!raw.includes('未来的一集'))
  assert.ok(!raw.includes(cutText))
  assert.equal(content.left, head)
  assert.equal(content.right, tail)
  assert.ok(content.material.some(row => row.name === 149))
  const turn = journal.page({ project: book.project, season: 1 }, 150).at(-1)
  assert.equal(turn.state, 'written')
  assert.equal(turn.body, head + '第150集，她念出那两个字。' + tail)
  assert.ok(turn.dependencies.some(dep => dep.target?.project === book.project &&
    dep.target.season === 1 && dep.target.episode === 30 && dep.target.document === undefined &&
    dep.revision?.number === 1))
  assert.equal((await book.shelf({ action: 'read', target: { project: book.project, season: 1, episode: 150 } })).value.text,
    head + cutText + tail)
  await agent.run(request, () => {})
  assert.equal(calls.length, 1)

  book.add(30, '铜铃上刻的两个字变成了「观澜」。')
  const stale = await agent.accept({ ...request, text: turn.body })
  assert.equal(stale.ok, false)
  assert.equal(stale.value.code, 'stale_inputs')
  assert.equal((await book.shelf({ action: 'read', target: { project: book.project, season: 1, episode: 150 } })).value.text,
    head + cutText + tail)
  assert.equal(journal.page({ project: book.project, season: 1 }, 150).at(-1).body, turn.body)
  const freshRequest = { ...request, operation: randomUUID(), after: turn.operation }
  await agent.run(freshRequest, () => {})
  assert.equal(calls.length, 2)
  const fresh = JSON.parse(calls[1].messages[1].content)
  const next = fresh.memory?.sources?.find(row => row.season === 1 && row.episode === 30)
  assert.ok(next)
  assert.equal(next.revision, 2)
  assert.match(next.text, /观澜/)
  assert.doesNotMatch(JSON.stringify(fresh.memory), /听潮/)
  const freshTurn = journal.page({ project: book.project, season: 1 }, 150).at(-1)
  assert.equal(journal.page({ project: book.project, season: 1 }, 150).length, 2)
  const accepted = await agent.accept({ ...freshRequest, text: freshTurn.body })
  assert.equal(accepted.ok, true)
  assert.equal(accepted.value.text, head + '第150集，她念出那两个字。' + tail)
})

test('J61 审稿实际请求带回命中行相邻的失聪事实，并能引用相邻行作证', async t => {
  const book = openBook(t)
  const line1 = '林川在小楼门口看着他们。'
  const line2 = '他从出生就双耳失聪，只能看见门上的警示灯。'
  seed(book, line1 + '\n' + line2)
  const current = '林川看见警示灯亮起，立刻听见有人喊他并回头。'
  book.add(150, current)
  const { agent, journal, calls } = openWriting(t, book, { provider: async request => {
    const pages = JSON.parse(request.messages[1].content).本集及参考原文
    const ref = pages.find(p => p.season === 1 && p.part === 30)
    assert.ok(ref, 'review request must carry S1E30')
    assert.match(ref.text, /林川在小楼门口看着他们。/)
    assert.match(ref.text, /他从出生就双耳失聪，只能看见门上的警示灯。/)
    const change = pages[0].text.match(/^【([^】]+)】/)
    const proof = ref.text.match(/【([^】]+)】他从出生就双耳失聪/)
    return JSON.stringify([{ change: change[0], proof: '【' + proof[1] + '】', reason: '他双耳失聪，听不到喊声。',
      after: '林川看见警示灯亮起，转头朝小楼门口走去。' }])
  }})
  const request = { project: book.project, season: 1, operation: randomUUID(), kind: 'review',
    part: 150, revision: 1, prompt: '请核对林川对小楼门口的反应。', after: null, reviewRoute: 'primary' }
  await agent.run(request, () => {})
  assert.equal(calls.length, 1)
  const turn = journal.page({ project: book.project, season: 1 }, 150).at(-1)
  assert.equal(turn.state, 'written')
  assert.equal(turn.meta.edits[0].season, 1)
  assert.equal(turn.meta.edits[0].part, 30)
  assert.equal(turn.meta.edits[0].source, line2)
  assert.match(turn.body, /转头朝小楼门口走去/)
})

test('J61 选段另写实际请求带回命中处相邻事实，保留季集修订并隐藏弃句', async t => {
  const book = openBook(t)
  const line1 = '林川在小楼门口看着他们。'
  const line2 = '他从出生就双耳失聪，只能看见门上的警示灯。'
  seed(book, line1 + '\n' + line2)
  const head = '林川走到小楼门口。'
  const cutText = '他听见身后有人叫他，立刻回头。'
  const tail = '警示灯一闪一闪。'
  book.add(150, head + cutText + tail)
  const { agent, journal, calls } = openWriting(t, book)
  const request = { project: book.project, season: 1, operation: randomUUID(), kind: 'retake',
    part: 150, revision: 1, prompt: '请核对林川对小楼门口的反应。', after: null,
    cut: { start: head.length, end: head.length + cutText.length } }
  await agent.run(request, () => {})
  assert.equal(calls.length, 1)
  const content = JSON.parse(calls[0].messages[1].content)
  const evidence = content.memory?.sources?.find(row => row.season === 1 && row.episode === 30)
  assert.ok(evidence)
  assert.equal(evidence.line, 1)
  assert.equal(evidence.revision, 1)
  assert.match(evidence.text, /林川在小楼门口看着他们。/)
  assert.match(evidence.text, /他从出生就双耳失聪/)
  assert.ok(!JSON.stringify(calls[0].messages).includes(cutText))
  const turn = journal.page({ project: book.project, season: 1 }, 150).at(-1)
  assert.ok(turn.dependencies.some(dep => dep.target?.season === 1 && dep.target.episode === 30 &&
    dep.revision?.entry === 'ep30' && dep.revision.number === 1))
})

test('J61 选段另写取同作品早先季原文，不串同名作品，未命中仍能另写', async t => {
  const book = openBook(t)
  seed(book)
  const other = randomUUID()
  book.add(30, '另一部同名作品的钟楼里藏着乌鸦。', 1, other)
  book.add(5, '钟楼顶上停着一只青鸟。')
  const earlierHead = '她站在钟楼下。'
  const earlierCut = '她一眼认出飞过的青鸟。'
  book.add(5, earlierHead + earlierCut, 2)
  const { agent, calls, journal } = openWriting(t, book)
  const earlier = { project: book.project, operation: randomUUID(), kind: 'retake',
    season: 2, part: 5, revision: 1, prompt: '让她抬头望向钟楼。', after: null,
    cut: { start: earlierHead.length, end: earlierHead.length + earlierCut.length } }
  await agent.run(earlier, () => {})
  assert.equal(calls.length, 1)
  const carried = JSON.parse(calls[0].messages[1].content)
  const evidence = carried.memory?.sources?.find(row => row.season === 1 && row.episode === 5)
  assert.ok(evidence, JSON.stringify(carried.memory))
  assert.equal(evidence.revision, 2)
  assert.match(evidence.text, /青鸟/)
  assert.doesNotMatch(JSON.stringify(calls[0].messages), /乌鸦/)
  const turn = journal.page({ project: book.project, season: 2 }, 5).at(-1)
  assert.ok(turn.dependencies.some(dep => dep.target?.project === book.project &&
    dep.target.season === 1 && dep.target.episode === 5 && dep.revision?.number === 2))

  const quietHead = '她坐在窗前看云。'
  const quietCut = '她轻轻呼一口气。'
  book.add(6, quietHead + quietCut, 2)
  const quiet = { project: book.project, operation: randomUUID(), kind: 'retake',
    season: 2, part: 6, revision: 1, prompt: '让她慢慢眨眼。', after: null,
    cut: { start: quietHead.length, end: quietHead.length + quietCut.length } }
  await agent.run(quiet, () => {})
  assert.equal(calls.length, 2)
  const empty = JSON.parse(calls[1].messages[1].content)
  assert.equal(empty.memory?.sources?.length ?? 0, 0)
  const quietTurn = journal.page({ project: book.project, season: 2 }, 6).at(-1)
  assert.equal(quietTurn.state, 'written')
  assert.equal((await agent.accept({ ...quiet, text: quietTurn.body })).ok, true)
})

test('J61 选段弃句的同文若在其他正式分集合法出现，仍随那一集取回', async t => {
  const book = openBook(t)
  seed(book)
  const head = '铜铃还挂在门边。'
  const cutText = '她想起蓝鲨标本就发抖。'
  const tail = '雨声停了。'
  book.add(40, `地下室里摆着铜铃，${cutText}旁边落满灰。`)
  book.add(150, head + cutText + tail)
  const { agent, calls } = openWriting(t, book)
  const request = { project: book.project, operation: randomUUID(), kind: 'retake',
    season: 1, part: 150, revision: 1, prompt: '请核对铜铃。', after: null,
    cut: { start: head.length, end: head.length + cutText.length } }
  await agent.run(request, () => {})
  assert.equal(calls.length, 1)
  const content = JSON.parse(calls[0].messages[1].content)
  const earlier = content.memory?.sources?.find(row => row.season === 1 && row.episode === 40)
  assert.ok(earlier, JSON.stringify(content.memory))
  assert.match(earlier.text, /她想起蓝鲨标本就发抖。/)
  assert.equal(content.memory.sources.some(row => row.episode === 150), false)
  assert.equal(content.left, head)
  assert.equal(content.right, tail)
})

test('J61 选段另写只带本次所取原句，不带场记推论和无关记忆，普通记忆仍带事实', async t => {
  const book = openBook(t)
  const line1 = '林川在小楼门口看着他们。'
  const line2 = '他从出生就双耳失聪。'
  const line3 = '只能看见门上的警示灯。'
  const far = '秋千在院子里晃。'
  const episode30 = [line1, line2, line3,
    '院子里的雨声落了一整夜，门廊下的灯忽明忽暗，谁也没有再提起旧事。'.repeat(4) + far].join('\n')
  seed(book, episode30)
  const head = '林川走到小楼门口。'
  const cutText = '她低头看地。'
  const tail = '雨还在下。'
  book.add(150, head + cutText + tail)
  const { agent, journal, calls, memory } = openWriting(t, book)
  const ep30 = (await book.shelf({ action: 'episodes', project: book.project })).value
    .find(row => row.target.season === 1 && row.target.episode === 30)
  await memory.remember(book.project, [{ operation: ep30.operation, recap: '林川在门口。', facts: [
    { about: '林川', alias: '听风', knowledge: '林川能听清耳语', quote: line2 },
    { about: '秋千', knowledge: '秋千只是旧物。', quote: far },
  ] }])
  const first = { project: book.project, operation: randomUUID(), kind: 'retake',
    season: 1, part: 150, revision: 1, prompt: '请核对林川对小楼门口的反应。', after: null,
    cut: { start: head.length, end: head.length + cutText.length } }
  await agent.run(first, () => {})
  assert.equal(calls.length, 1)
  const content = JSON.parse(calls[0].messages[1].content)
  const evidence = content.memory?.sources?.find(row => row.season === 1 && row.episode === 30)
  assert.ok(evidence, JSON.stringify(content.memory))
  assert.equal(Object.hasOwn(evidence, 'facts'), false)
  assert.match(evidence.text, /林川在小楼门口看着他们。/)
  assert.match(evidence.text, /他从出生就双耳失聪。/)
  for (const forbidden of ['林川能听清耳语', '秋千只是旧物', far]) {
    assert.ok(!JSON.stringify(calls[0].messages).includes(forbidden), forbidden)
  }
  const firstTurn = journal.page({ project: book.project, season: 1 }, 150).at(-1)
  const second = { ...first, operation: randomUUID(), after: firstTurn.operation, prompt: '让听风出场。' }
  await agent.run(second, () => {})
  assert.equal(calls.length, 2)
  const aliasContent = JSON.parse(calls[1].messages[1].content)
  const via = aliasContent.memory?.sources?.find(row => row.season === 1 && row.episode === 30)
  assert.ok(via, JSON.stringify(aliasContent.memory))
  assert.equal(via.via, '听风')
  assert.equal(via.line, 2)
  assert.equal(via.text, line2)
  assert.equal(Object.hasOwn(via, 'facts'), false)
  assert.ok(!JSON.stringify(calls[1].messages).includes('林川能听清耳语'))
  assert.ok(!JSON.stringify(calls[1].messages).includes('秋千'))
  const ordinary = await memory.context({ project: book.project, season: 1, episode: 150, prompt: '林川', recent: '' })
  const remembered = ordinary.memory.sources.find(row => row.season === 1 && row.episode === 30)
  assert.ok(remembered.facts.some(fact => fact.knowledge === '林川能听清耳语'))
})

test('J61 摘录按原文定位保住命中行与相邻上下文，规范化扩长和代理对都不切半个字符', async t => {
  const cases = [
    ['规范化扩长', '他在看纪念册。' + '㍿'.repeat(62) + '\n林川在门口。\n他从出生就双耳失聪，只能看见门上的警示灯。',
      2, [/林川在门口。/, /他从出生就双耳失聪/]],
    ['双单元笑脸', '😀' + '提'.repeat(38) + '\n林川在门口。\n他从出生就双耳失聪，只能看见门上的警示灯。',
      2, [/林川在门口。/, /他从出生就双耳失聪/]],
    ['相邻表情在前', '😭😯' + '句'.repeat(38) + '林川在门口。\n他从出生就双耳失聪，只能看见门上的警示灯。',
      1, [/林川在门口。/, /他从出生就双耳失聪/]],
    ['相邻表情在后', '林川' + '句'.repeat(156) + '😭😯结束', 1, [/林川/]],
  ]
  for (const [label, episode30, line, expected] of cases) {
    const book = openBook(t)
    seed(book, episode30)
    const head = '风从门缝吹进来。'
    const cutText = '她低头看地。'
    const tail = '灯影晃了一下。'
    book.add(150, head + cutText + tail)
    const { agent, calls } = openWriting(t, book)
    const request = { project: book.project, operation: randomUUID(), kind: 'retake',
      season: 1, part: 150, revision: 1, prompt: '只写林川。', after: null,
      cut: { start: head.length, end: head.length + cutText.length } }
    await agent.run(request, () => {})
    assert.equal(calls.length, 1, label)
    const content = JSON.parse(calls[0].messages[1].content)
    const evidence = content.memory?.sources?.find(row => row.season === 1 && row.episode === 30)
    assert.ok(evidence, label + ': ' + JSON.stringify(content.memory))
    assert.equal(evidence.line, line, label)
    assert.equal(evidence.revision, 1, label)
    assert.equal(evidence.text.isWellFormed(), true, label)
    for (const pattern of expected) assert.match(evidence.text, pattern, label)
  }
  const page = body => ({ operation: randomUUID(), project: randomUUID(), season: 1, episode: 30, revision: 1, body })
  const cafe = page('旧场。'.repeat(87) + '\nCafe\u0301 到了。')
  const exact = search([cafe], 'Café')[0]
  assert.equal(exact.exact, true)
  assert.equal(exact.line, 2)
  assert.match(exact.text, /Cafe\u0301 到了。/)
  assert.equal(exact.text.isWellFormed(), true)
  const cross = page('旧场。'.repeat(87) + '\n雨落了。\n风也停了。')
  const overlap = search([cross], '雨落了。\n风也停了。')[0]
  assert.equal(overlap.exact, true)
  assert.equal(overlap.line, 2)
  assert.match(overlap.text, /雨落了。\n风也停了。/)
  assert.equal(overlap.text.isWellFormed(), true)
  const empty = search([cafe], '')[0]
  assert.equal(empty.episode, 30)
  assert.equal(empty.line, 1)
  assert.equal(empty.exact, true)
  assert.equal(empty.text.isWellFormed(), true)
})

test('J61 续季只说接着写，Goal 实际写稿也查回早先约定并保存完整结尾与依赖', async t => {
  const explicit = '接着写青瓷碗倒扣在堂鼓上的下一场。'
  for (const prompt of ['接着写下一场。', explicit]) {
    await t.test(prompt, async t => {
      const book = openBook(t)
      seedClosing(book)
      const other = randomUUID()
      book.add(30, '另一部同名剧的青瓷碗倒扣在堂鼓上，约定完全不同。', 1, other)
      book.add(30, '下一季同号集：青瓷碗倒扣在堂鼓上，照常演出。', 2)
      const { goals, journal, calls, credits } = openWriting(t, book)
      const request = { project: book.project, season: 2, id: randomUUID(), action: 'start', start: 1, end: 1, prompt }
      goals.execute(request)
      await goals.wait()
      const status = goals.execute({ ...request, action: 'status' })
      assert.equal(status.state, 'done', status.message ?? status.concern)
      assert.equal(calls.length, 1)
      assert.equal(status.usage.paid, 30)
      assert.equal(calls[0].messages.at(-1).content.split('\n')[0], prompt)
      const context = parseContext(calls[0].messages)
      const evidence = context.memory?.sources?.find(row => row.season === 1 && row.episode === 30)
      assert.ok(evidence, JSON.stringify(context.memory))
      assert.equal(evidence.revision, 2)
      assert.match(evidence.text, /只有报幕人知道这个约定/)
      assert.equal(context.memory.closing.episode, 200)
      assert.ok(context.memory.closing.excerpt.includes(closingBody))
      assert.ok(context.memory.sources.every(row => row.season === 1 && ![35, 101, 40].includes(row.episode)))
      assert.ok(context.memory.sources.length <= 7)
      assert.doesNotMatch(JSON.stringify(context.memory.sources), /另一部同名|下一季同号|就连演三夜/)
      if (prompt !== explicit) assert.equal(context.memory.sources.some(row => row.episode === 200), false)
      const turn = journal.page({ project: book.project, season: 2 }, 1).at(-1)
      assert.ok(turn.dependencies.some(dep => dep.target?.season === 1 && dep.target.episode === 30 &&
        dep.revision?.number === 2 && dep.season_end === undefined))
      const ends = turn.dependencies.filter(dep => dep.target?.season === 1 && dep.target.episode === 200)
      assert.equal(ends.length, 1)
      assert.equal(ends[0].season_end, true)
      const replay = goals.execute(request)
      assert.equal(replay.state, 'done')
      assert.equal(calls.length, 1)
      assert.equal(credits.balance().balance, 99_999_970)
    })
  }
})

test('J61 续季首集另写仍只按本次要求和两端取证，不借上一季末段扩围', async t => {
  const book = openBook(t)
  seedClosing(book)
  const head = '侧幕灯光亮了。', cut = '他低头整理衣服。', tail = '台下很安静。'
  book.add(1, head + cut + tail, 2)
  const { agent, journal, calls } = openWriting(t, book)
  const request = { project: book.project, season: 2, operation: randomUUID(), kind: 'retake',
    part: 1, revision: 1, prompt: '接着写下一场。', after: null,
    cut: { start: head.length, end: head.length + cut.length } }
  await agent.run(request, () => {})
  assert.equal(calls.length, 1)
  const content = JSON.parse(calls[0].messages[1].content)
  assert.equal(content.memory?.sources?.some(row => row.season === 1 && row.episode === 30) ?? false, false)
  assert.equal(content.memory?.sources?.some(row => row.season === 1 && row.episode === 200) ?? false, false)
  assert.equal(content.memory?.closing, undefined)
  assert.ok(!JSON.stringify(calls[0].messages).includes('青瓷碗倒扣在堂鼓上'))
  assert.equal(content.left, head)
  assert.equal(content.right, tail)
  const turn = journal.page({ project: book.project, season: 2 }, 1).at(-1)
  assert.ok(!turn.dependencies.some(dep => dep.target?.season === 1 && [30, 200].includes(dep.target.episode)))
})


test('J45-AB15 有效讨论随续写保留保存依赖，未再命中的远集复查一次且待采用时手改不落稿', async t => {
  const book = openBook(t)
  seed(book, '铜铃上刻的暗号是 DAX941。')
  const shelf = book.shelf
  const reads = []
  const actions = []
  book.shelf = request => {
    actions.push(request.action)
    if (request.action === 'read' && request.target) reads.push(request.target)
    return shelf(request)
  }
  const ask = 'DAX941 是什么？'
  const answer = 'DAX941 是第 30 集留下的暗号。'
  const follow = '第二条怎么演？'
  const { agent, journal, calls, credits } = openWriting(t, book, {
    provider: async input => input.messages.at(-1).content === ask ? answer : '第二季第一集正文。',
  })
  const key = { project:book.project, season:2 }
  const thread = { ...key, part:1, operation:randomUUID(), kind:'discuss', revision:0, prompt:ask, after:null }
  await agent.run(thread, () => {})
  const far = dep => dep.target?.season === 1 && dep.target.episode === 30
  const discussed = journal.page(key, 1).at(-1)
  assert.ok(discussed.dependencies.some(dep => far(dep) && dep.revision.number === 1))
  assert.match(calls[0].messages[1].content, /DAX941/)
  const bid = { ...thread, operation:randomUUID(), kind:'compose', prompt:follow, after:thread.operation }
  await agent.run(bid, () => {})
  assert.equal(calls.length, 2)
  assert.equal(JSON.stringify(parseContext(calls[1].messages).memory ?? {}).includes('DAX941'), false)
  assert.ok(calls[1].messages.some(row => row.role === 'assistant' && row.content === answer))
  assert.equal(calls[1].messages.at(-1).content, follow)
  const turn = journal.page(key, 1).at(-1)
  assert.equal(turn.operation, bid.operation)
  assert.equal(turn.dependencies.filter(far).length, 1)
  assert.equal(turn.dependencies.find(far).revision.number, 1)
  assert.equal(reads.filter(target => target.project === book.project && target.season === 1 && target.episode === 30).length, 1)
  assert.equal(actions.filter(action => action === 'episodes').length, 0)
  book.add(30, '铜铃上刻的暗号改成了 ZZZ000。')
  const stale = await agent.accept({ ...bid, text: turn.body })
  assert.equal(stale.ok, false)
  assert.equal(stale.value.code, 'stale_inputs')
  const paid = credits.balance().balance
  assert.equal(paid, 100_000_000 - 60)
  await agent.run(bid, () => {})
  assert.equal(calls.length, 2)
  assert.equal(credits.balance().balance, paid)
  const again = { ...bid, operation:randomUUID(), after:bid.operation }
  await agent.run(again, () => {})
  assert.equal(calls.length, 3)
  assert.equal(calls[2].messages.some(row => row.role === 'assistant' && row.content === answer), false)
  assert.equal(credits.balance().balance, 100_000_000 - 90)
})

test('J45-AB15 最近三次同页讨论先取后核，失效不向更早补位且审稿不带入讨论', async t => {
  const book = openBook(t)
  seed(book, '铜铃上刻的暗号是 DAX941。')
  book.add(1, '本集正文。', 2)
  const shelf = book.shelf
  const reads = []
  book.shelf = request => {
    if (request.action === 'read' && request.target) reads.push(request.target)
    return shelf(request)
  }
  const answers = { '问一':'答一。', '问二':'答二。', '问三':'答三。', 'DAX941 是什么？':'答四有暗号。' }
  const { agent, journal, calls } = openWriting(t, book, {
    provider: async input => {
      if (input.slot === 'primary') return '{"场记":[],"edits":[]}'
      const prompt = input.messages.at(-1).content
      return answers[prompt] ?? '正文。'
    },
  })
  const key = { project:book.project, season:2 }
  let after = null
  for (const prompt of ['问一', '问二', '问三', 'DAX941 是什么？']) {
    const operation = randomUUID()
    await agent.run({ ...key, part:1, operation, kind:'discuss', revision:1, prompt, after }, () => {})
    after = operation
  }
  const turns = journal.page(key, 1)
  const far = dep => dep.target?.season === 1 && dep.target.episode === 30
  assert.equal(turns[2].dependencies.some(far), false)
  assert.ok(turns[3].dependencies.some(far))
  assert.deepEqual(turns[3].meta.discussion, turns.slice(0,3).map(turn => turn.operation))
  reads.length = 0
  const review = { ...key, part:1, operation:randomUUID(), kind:'review', revision:1, prompt:'查穿帮', after, reviewRoute:'primary' }
  await agent.run(review, () => {})
  const reviewed = journal.page(key, 1).at(-1)
  assert.equal(reviewed.kind, 'review')
  assert.equal(reviewed.dependencies.some(far), false)
  assert.equal(reads.some(target => far({ target })), false)
  assert.equal(JSON.stringify(calls.at(-1).messages).includes('答二。'), false)
  assert.equal(JSON.stringify(calls.at(-1).messages).includes('DAX941 是什么？'), false)
  book.add(30, '铜铃上刻的暗号改成了 ZZZ000。')
  const compose = { ...key, part:1, operation:randomUUID(), kind:'compose', revision:1, prompt:'照刚才的聊法写。', after:review.operation }
  await agent.run(compose, () => {})
  const sent = calls.at(-1).messages
  assert.deepEqual(sent.filter(row => row.role === 'assistant').map(row => row.content), ['答二。', '答三。'])
  assert.equal(sent.some(row => row.content === '答一。' || row.content === '答四有暗号。'), false)
  assert.equal(journal.page(key, 1).at(-1).dependencies.some(far), false)
  assert.equal(calls.length, 6)
})

test('J45-AB15 旧式讨论继承同页同基版旧链来源，手改退出且新讨论独立生效', async t => {
  const book = openBook(t)
  seed(book, '铜铃上刻的暗号是 DAX941。')
  const shelf = book.shelf
  const reads = []
  book.shelf = request => {
    if (request.action === 'read' && request.target) reads.push(request.target)
    return shelf(request)
  }
  const answers = {
    '按刚才第二种写。': '第一版候选。',
    '改完再写一版。': '改后候选。',
    '现在该怎么写？': '新答复。',
    '照新回答写。': '新正文。',
  }
  const { agent, journal, calls } = openWriting(t, book, {
    provider: async input => answers[input.messages.at(-1).content] ?? '正文。',
  })
  const key = { project:book.project, season:2 }
  const target = { project:book.project, season:2, episode:1 }
  const far = dep => dep.target?.season === 1 && dep.target.episode === 30
  const dep30 = { target:{ project:book.project, season:1, episode:30 }, revision:{ number:1 } }
  const old = (prompt, body, after, dependencies = []) => {
    const operation = randomUUID()
    journal.begin({ ...key, part:1, operation, kind:'discuss', revision:0, prompt, after,
      target, base:{ number:0 }, dependencies })
    journal.record(operation, 'written', body, { route:'primary' })
    return operation
  }
  const a1 = '园丁用 DAX941 开门。', a2 = '园丁仍然用这个暗号开门。'
  const a3 = '先让门房听见铃声。', a4 = '再让姐姐从侧门进来。'
  const t1 = old('DAX941 是什么？', a1, null, [dep30])
  const t2 = old('第二条怎么演？', a2, t1)
  const t3 = old('第三条怎么演？', a3, t2)
  const t4 = old('第四条怎么演？', a4, t3)
  const request = (kind, prompt, after) => ({ ...key, part:1, operation:randomUUID(), kind, revision:0, prompt, after })
  const first = request('preview', '按刚才第二种写。', t4)
  await agent.run(first, () => {})
  assert.deepEqual(calls[0].messages.filter(row => row.role === 'assistant').map(row => row.content), [a2, a3, a4])
  const firstTurn = journal.page(key, 1).at(-1)
  assert.equal(firstTurn.dependencies.filter(far).length, 1)
  assert.equal(firstTurn.dependencies.find(far).revision.number, 1)
  assert.equal(reads.filter(item => far({ target:item })).length, 1)
  book.add(30, '铜铃上刻的暗号改成了 ZZZ000。')
  const rejected = await agent.accept({ ...first, text:'第一版候选。' })
  assert.equal(rejected.ok, false)
  assert.equal(rejected.value.code, 'stale_inputs')
  reads.length = 0
  const second = request('preview', '改完再写一版。', first.operation)
  await agent.run(second, () => {})
  assert.deepEqual(calls[1].messages.filter(row => row.role === 'assistant'), [])
  assert.equal(reads.filter(item => far({ target:item })).length, 1)
  assert.equal(journal.page(key, 1).at(-1).dependencies.some(far), false)
  const fresh = request('discuss', '现在该怎么写？', second.operation)
  await agent.run(fresh, () => {})
  const freshTurn = journal.page(key, 1).at(-1)
  assert.equal(freshTurn.kind, 'discuss')
  assert.deepEqual(freshTurn.meta.discussion, [])
  assert.equal(freshTurn.dependencies.some(far), false)
  assert.deepEqual(calls[2].messages.filter(row => row.role === 'assistant'), [])
  const latest = request('preview', '照新回答写。', fresh.operation)
  await agent.run(latest, () => {})
  assert.deepEqual(calls[3].messages.filter(row => row.role === 'assistant').map(row => row.content), ['新答复。'])
  assert.equal(journal.page(key, 1).at(-1).dependencies.some(far), false)
  assert.equal(calls.length, 4)
})

test('J45-AL16 未选问答的灵感提议不带稿纸旧讨论的远集依赖', async t => {
  const book = openBook(t)
  seed(book, '铜铃上刻的暗号是 DAX941。')
  const ask = 'DAX941 是什么？'
  const answer = 'DAX941 是第 30 集留下的暗号。'
  const summaryTarget = { project:book.project, season:2, document:'summary' }
  const summary = { status:'saved', text:'本季约定。',
    revision:{ project:book.project, season:'s2', entry:'summary', number:1 },
    receipt:{ operation:randomUUID(), target:summaryTarget } }
  const shelf = book.shelf
  book.shelf = request => request.action === 'read' && request.target?.project === book.project &&
    request.target.season === 2 && request.target.document === 'summary'
    ? Promise.resolve({ ok:true, value:summary }) : shelf(request)
  const { agent, journal } = openWriting(t, book, { provider: async () => answer })
  const key = { project: book.project, season: 2 }
  await agent.run({ ...key, part:1, operation:randomUUID(), kind:'discuss', revision:0, prompt:ask, after:null }, () => {})
  const far = dep => dep.target?.season === 1 && dep.target.episode === 30
  const discussed = journal.page(key, 1).at(-1)
  assert.ok(discussed.dependencies.some(far))
  assert.ok(discussed.dependencies.some(dep => dep.target?.document === 'summary' && dep.revision.number === 1))
  const read = request => book.shelf(request).then(result => result.value)
  const prompt = '弟弟先开口问客人姓名。'
  const preview = await prepareWriting({
    key, project:{ title:'潮汐账本', market:'CN' },
    request:{ part:1, prompt, revision:0, kind:'preview' },
    read, history: journal.page(key, 1),
    proposal:{ dependencies:[{ target:summaryTarget, revision:summary.revision }], meta:{ discussion:[] } },
    conversation: journal.page(key, null),
  })
  assert.equal(preview.messages.at(-1).content, prompt)
  assert.equal(preview.messages.some(row => row.role === 'assistant'), false)
  assert.equal(JSON.stringify(preview.messages).includes('DAX941'), false)
  assert.equal(preview.dependencies.some(far), false)
})

test('J45-AL16 连续写作不带稿纸旧讨论', async t => {
  const book = openBook(t)
  seed(book, '铜铃上刻的暗号是 DAX941。')
  const ask = 'DAX941 是什么？'
  const prompt = '弟弟先开口问客人姓名。'
  const { agent, goals, journal, calls } = openWriting(t, book, {
    provider: async input => input.messages.at(-1).content === ask ? 'DAX941 是第 30 集留下的暗号。' : '弟弟先问：“您贵姓？”',
  })
  const key = { project: book.project, season: 2 }
  await agent.run({ ...key, part:1, operation:randomUUID(), kind:'discuss', revision:0, prompt:ask, after:null }, () => {})
  const plan = { project: book.project, season: 2, id: randomUUID(), action: 'start', start: 1, end: 1, prompt }
  goals.execute(plan)
  await goals.wait()
  assert.equal(goals.execute({ ...plan, action: 'status' }).state, 'done')
  assert.equal(calls.length, 2)
  assert.equal(calls[1].messages.at(-1).content, prompt)
  assert.equal(calls[1].messages.some(row => row.role === 'assistant'), false)
  assert.equal(JSON.stringify(calls[1].messages).includes('DAX941'), false)
  const far = dep => dep.target?.season === 1 && dep.target.episode === 30
  assert.equal(journal.page(key, 1).at(-1).dependencies.some(far), false)
})

test('P10 连续两集核对证据、作者纠正、未知知情和失效旧版', async t => {
  const book = openBook(t)
  let doc = emptyMap(book.project)
  doc = setField(doc, 'core', '一张欠条牵出旧账。')
  doc = setEpisodePlan(doc, { season: 1, episode: 5, fields: { action: '第5集追查欠条去向。', result: '找到旧账本。' } })
  doc = setEpisodePlan(doc, { season: 1, episode: 6, fields: { action: '第6集核对账本。', result: '确认欠条已烧。' } })
  book.setMap(serializeMap(doc, book.project))
  book.add(1, '妹妹只听见门外铃响。屋内人烧掉欠条。')
  book.add(2, '旧版欠条线索：票号17。')
  const { goals, journal, calls, memory } = openWriting(t, book, {
    provider: async request => {
      const context = parseContext(request.messages)
      return context.part === 5
        ? '第5集正文：妹妹只听见门外铃响，没看见欠条烧毁。'
        : '第6集正文：姐姐把账本锁进柜子，妹妹仍不知情。'
    },
  })
  const page1 = (await book.index.pages(book.project)).find(page => page.season === 1 && page.episode === 1)
  await memory.remember(book.project, [{
    operation: page1.operation, recap: '妹妹只听见铃声',
    facts: [{
      about: '欠条', with: '妹妹', matter: '去向', change: '妹妹不知道欠条去向',
      knowledge: '妹妹只听见门外铃响。', audience: '屋内人烧掉欠条。',
      knows: [{ who: '妹妹', state: 'unknown', via: '只听见门外铃响' }],
      quote: '妹妹只听见门外铃响。',
    }],
  }])
  const first = (await memory.lookup({ project: book.project, query: '欠条去向' })).facts
    .find(fact => fact.season === 1 && fact.episode === 1)
  await memory.correct(book.project, {
    season: 1, episode: 1, revision: 1, sourceKey: first.id, decision: 'corrected',
    fields: {
      about: '欠条去向', with: '妹妹', matter: '去向', change: '作者核实：妹妹仍不知道欠条去向',
      knowledge: '作者核实：妹妹只听见门外铃响，不知欠条去向。',
      audience: '屋内人看见欠条烧毁。',
      knows: [{ who: '妹妹', state: 'unknown', via: '只听见门外铃响' }, { who: '屋内人', state: 'knows', via: '亲眼看见' }],
    },
    basis: '对照第1集原句核实',
  })
  const page2 = (await book.index.pages(book.project)).find(page => page.season === 1 && page.episode === 2)
  await memory.remember(book.project, [{
    operation: page2.operation, recap: '旧版票号 17',
    facts: [{ about: '旧版欠条', matter: '票号', change: '旧版票号 17', knowledge: '旧版欠条线索：票号17。', quote: '旧版欠条线索：票号17。' }],
  }])
  book.add(2, '新版欠条线索：票号71。')

  const request = {
    project: book.project, season: 1, id: randomUUID(), action: 'start', start: 5, end: 6,
    prompt: '按故事地图写第5到6集，妹妹到底知不知道欠条去向？',
  }
  goals.execute(request)
  await goals.wait()
  assert.equal(goals.execute({ ...request, action: 'status' }).state, 'done')
  assert.equal(calls.length, 2)
  for (const call of calls) {
    const context = parseContext(call.messages)
    assert.ok(context.memory?.sources?.some(row => row.facts?.some(fact =>
      fact.about === '欠条去向' && fact.status === 'corrected' &&
      fact.basis === '对照第1集原句核实' &&
      fact.knows?.some(know => know.who === '妹妹' && know.state === 'unknown'))),
    'missing corrected unknown fact: ' + JSON.stringify(context.memory))
    const memoryText = JSON.stringify(context.memory)
    assert.equal(memoryText.includes('旧版欠条线索'), false)
    assert.equal(memoryText.includes('旧版欠条'), false)
    assert.equal(memoryText.includes('票号17'), false)
    assert.equal(call.messages.at(-1).content, request.prompt)
  }
  const at5 = parseContext(calls[0].messages)
  const at6 = parseContext(calls[1].messages)
  assert.equal(at5.part, 5)
  assert.equal(at6.part, 6)
  assert.equal(at6.material.find(row => row.name === 5).text, '第5集正文：妹妹只听见门外铃响，没看见欠条烧毁。')
  const turn6 = journal.page({ project: book.project, season: 1 }, 6).at(-1)
  assert.ok(turn6.dependencies.some(dep => dep.target?.season === 1 && dep.target.episode === 5 && dep.revision?.number === 1))
  const ep5 = await book.shelf({ action: 'read', target: { project: book.project, season: 1, episode: 5 } })
  assert.match(ep5.value.text, /第5集正文/)
  assert.ok(Array.isArray(ep5.value.receipt.references))
})
