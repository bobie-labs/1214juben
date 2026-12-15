import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash, randomUUID } from 'node:crypto'
import { openIndex } from '../../apps/desktop/agent/memory/index.mjs'
import { storyMemory } from '../../apps/desktop/agent/memory/service.mjs'
import { prepareWriting } from '../../apps/desktop/agent/writing.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { openGoals } from '../../apps/desktop/agent/goals/engine.mjs'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'
import { bindDevice } from '../../apps/gateway/src/activation/device.mjs'

const author = '让她念出铜铃刻字。'
const answer = '听潮'

function openBook(t) {
  const pages = new Map()
  const project = randomUUID()
  const reads = []
  const digest = text => createHash('sha256').update(text).digest('hex')
  function add(episode, text, season = 1, id = project) {
    const target = { project: id, season, episode }
    const name = JSON.stringify(target)
    const operation = randomUUID()
    const number = (pages.get(name)?.revision.number ?? 0) + 1
    const receipt = { operation, target, sha256: digest(text) }
    const revision = { project: id, season: 's' + season, entry: 'ep' + episode, number }
    pages.set(name, { receipt, revision, text, status: 'saved' })
    return operation
  }
  const shelf = async request => {
    const rows = [...pages.values()].filter(page => page.receipt.target.project === request.project)
    if (request.action === 'list') return { ok: true, value: [{ id: project, title: '潮汐账本', market: 'CN' }] }
    if (request.action === 'episodes') return { ok: true, value: rows.map(page => ({ ...page.receipt, sha256: digest(page.text) })) }
    if (request.action === 'sources') {
      assert.ok(request.operations.length <= 32)
      reads.push(request.operations.length)
      return { ok: true, value: request.operations.map(operation => {
        const page = rows.find(row => row.receipt.operation === operation)
        return page && { ...page, receipt: { ...page.receipt, sha256: digest(page.text) } }
      }) }
    }
    if (request.action === 'save') {
      const { target, operation, base, text } = request
      const name = JSON.stringify(target)
      const current = pages.get(name)
      assert.equal(current?.revision.number ?? 0, base.number)
      const number = base.number + 1
      const receipt = { operation, target, sha256: digest(text) }
      const revision = { project: target.project, season: 's' + target.season, entry: 'ep' + target.episode, number }
      pages.set(name, { receipt, revision, text, status: 'saved' })
      return { ok: true, value: { status: 'saved', text, revision, receipt } }
    }
    assert.equal(request.action, 'read')
    const { target } = request
    const name = target.episode === undefined ? null : JSON.stringify({ project: target.project, season: target.season, episode: target.episode })
    return { ok: true, value: name && pages.get(name) ||
      { status: 'empty', text: '', revision: { project: target.project, season: 's' + target.season, number: 0 } } }
  }
  const index = openIndex(':memory:', shelf)
  t.after(() => index.close())
  return { project, add, shelf, index, reads, digest }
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

const card = (query, expected = author) => [{
  id: 'T1', version: 1, title: '测试手法', source: '本机测试',
  technique: query === expected ? '作者原话手法' : '编排附文手法',
  avoid: '避免套话', check: '核对动作',
}]

function openWriting(t, book, { provider, expected = author } = {}) {
  const ledger = openLedger(':memory:')
  const calls = []
  const queries = []
  const write = async (request, emit) => {
    calls.push(request)
    const body = await provider?.(request, calls.length) ?? '第150集，她念出那两个字。'
    emit(body)
    return { status: 'written', usage: { input: 20, output: 10 } }
  }
  const credits = bindDevice(ledger, 'c'.repeat(64), write)
  credits.redeem(ledger.issue())
  const journal = openJournal(':memory:')
  const memory = storyMemory(book.index, credits.write)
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
  return { agent, goals, credits, journal, memory, calls, queries }
}

test('P05 连续写作短委托按作者原话取回第30集，排程附文只给写作者看', async t => {
  const book = openBook(t)
  seed(book)
  const { goals, journal, calls, queries, credits } = openWriting(t, book)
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
  const evidence = context.memory?.sources?.find(row => row.season === 1 && row.episode === 30)
  assert.ok(evidence, 'model messages must carry S1E30: ' + JSON.stringify(context.memory?.sources))
  assert.match(evidence.text, /听潮/)
  assert.ok(!context.memory.sources.some(row => row.episode >= 80 && row.episode <= 84))
  const sent = calls[0].messages.at(-1).content
  assert.ok(sent.startsWith(author))
  assert.match(sent, /这是作者委托连续创作的第1季第150至150集/)
  assert.match(sent, /本次只交付第150集/)
  assert.equal(queries.length, 1)
  assert.equal(queries[0].query, author)
  assert.doesNotMatch(queries[0].query, /连续创作|中断前未完成|自查人物/)
  assert.equal(queries[0].market, 'CN')
  assert.equal(queries[0].task, 'episode')
  assert.equal(context.optional[0].technique, '作者原话手法')
  const turn = journal.page({ project: book.project, season: 1 }, 150).at(-1)
  assert.ok(turn.dependencies.some(dep => dep.target?.season === 1 && dep.target.episode === 30 && dep.revision.number === 1))
  assert.equal((await book.shelf({ action: 'read', target: { project: book.project, season: 1, episode: 150 } })).value.text, '第150集，她念出那两个字。')
  assert.equal(credits.balance().balance, 199_999_970)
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

test('P05 系统编排与中断片段仍给写作者参考，但不主导资料和方法查找', async t => {
  const book = openBook(t)
  seed(book)
  const memory = storyMemory(book.index)
  const queries = []
  const methods = args => {
    queries.push(args)
    return card(args.query)
  }
  const prompt = [
    author,
    '这是作者委托连续创作的第1季第150至150集。',
    '本次只交付第150集。根据总篇幅分配节奏。承接上集动作，用人物选择改变局面。不要重复介绍。',
    '交稿前自查人物的生死、知情范围、时间和道具。回忆要让观众辨认。避免套话和重复收尾。直接写可拍正文。',
    '中断前未完成的片段，仅供重写本集时参考：雨停。雨停。',
  ].join('\n')
  const read = request => book.shelf(request).then(result => result.value)
  const result = await prepareWriting({
    key: { project: book.project, season: 1 },
    project: { title: '潮汐账本', market: 'CN' },
    request: { part: 150, prompt, revision: 0, kind: 'compose' },
    read, history: [], methods, memory, intent: author,
  })
  const context = parseContext(result.messages)
  const evidence = context.memory?.sources?.find(row => row.season === 1 && row.episode === 30)
  assert.ok(evidence, 'compound prompt must still retrieve S1E30: ' + JSON.stringify(context.memory?.sources))
  assert.match(evidence.text, /听潮/)
  assert.equal(result.messages.at(-1).content, prompt)
  assert.equal(queries.length, 1)
  assert.equal(queries[0].query, author)
  assert.equal(context.optional[0].technique, '作者原话手法')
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
