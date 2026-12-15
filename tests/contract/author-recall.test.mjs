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
import { fixture } from './goal-book.mjs'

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

function savePage(book, season, episode, text, { revision = 1, operation = randomUUID() } = {}) {
  book.pages.set(season === 1 ? episode : season + ':' + episode, {
    text, status: 'saved', revision: { number: revision },
    receipt: { operation, target: { project: book.request.project, season, episode } },
  })
  return operation
}

function withClosingMemory(t, run) {
  const book = fixture(t, run)
  const index = openIndex(':memory:', book.shelf)
  t.after(() => index.close())
  Object.assign(book.memory, storyMemory(index, book.credits.write))
  book.request.continuity = true
  return book
}

const closingOld = '青瓷碗倒扣在堂鼓上，就连演三夜。'
const closingRule = '青瓷碗倒扣在堂鼓上，就取消今晚的演出。只有报幕人知道这个约定。'
const closingEnding = '她当众把青瓷碗倒扣在堂鼓上。'

function seedClosing(book) {
  const rows = [
    [1, '旧季开场，锣声响起。'], [29, '第29集的旧事。'], [30, closingOld],
    [30, closingRule], [31, '第31集的旧事。'], [39, '第39集的旧事。'],
    [75, '第75集的旧事。'], [99, '第99集的旧事。'], [200, closingEnding],
  ]
  for (const [episode, text] of rows) book.add(episode, text)
}

function saveClosing(b, revision = 2) {
  savePage(b, 1, 1, '旧季开场，锣声响起。')
  savePage(b, 1, 29, '第29集的旧事。')
  savePage(b, 1, 30, closingOld)
  savePage(b, 1, 30, closingRule, { revision })
  savePage(b, 1, 31, '第31集的旧事。')
  savePage(b, 1, 39, '第39集的旧事。')
  savePage(b, 1, 75, '第75集的旧事。')
  savePage(b, 1, 99, '第99集的旧事。')
  savePage(b, 1, 200, closingEnding)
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

test('J61 续季只说接着写，Goal 实际写稿也能查回早先约定并保存依赖', async t => {
  const explicit = '接着写青瓷碗倒扣在堂鼓上的下一场。'
  for (const prompt of ['接着写下一场。', explicit]) {
    await t.test(prompt, async t => {
      const book = openBook(t)
      seedClosing(book)
      const other = randomUUID()
      book.add(30, '另一部同名剧的青瓷碗倒扣在堂鼓上，约定完全不同。', 1, other)
      book.add(200, '另一部同名剧的终场。', 1, other)
      book.add(30, '下一季同号集：青瓷碗倒扣在堂鼓上，照常演出。', 2)
      const { goals, journal, calls, credits } = openWriting(t, book)
      const request = { project: book.project, season: 2, id: randomUUID(), action: 'start', start: 1, end: 1, prompt }
      goals.execute(request)
      await goals.wait()
      const status = goals.execute({ ...request, action: 'status' })
      assert.equal(status.state, 'done', status.message ?? status.concern)
      assert.equal(status.saved, 1)
      assert.equal(calls.length, 1)
      assert.equal(status.usage.paid, 30)
      const data = calls[0].messages.at(-1).content
      assert.equal(data.split('\n')[0], prompt)
      const context = parseContext(calls[0].messages)
      const evidence = context.memory?.sources?.find(row => row.season === 1 && row.episode === 30)
      assert.ok(evidence, JSON.stringify(context.memory))
      assert.equal(evidence.revision, 2)
      assert.match(evidence.text, /只有报幕人知道这个约定/)
      assert.equal(context.memory.closing.episode, 200)
      assert.match(context.memory.closing.excerpt, /青瓷碗倒扣在堂鼓上/)
      assert.ok(context.memory.sources.length <= 7)
      if (prompt !== explicit) assert.equal(context.memory.sources.some(row => row.season === 1 && row.episode === 200), false)
      const raw = JSON.stringify(calls[0].messages)
      assert.ok(!raw.includes('就连演三夜'))
      assert.ok(!raw.includes('另一部同名'))
      assert.ok(!raw.includes('下一季同号'))
      const turn = journal.page({ project: book.project, season: 2 }, 1).at(-1)
      assert.equal(turn.state, 'written')
      assert.ok(turn.dependencies.some(dep => dep.target?.season === 1 && dep.target.episode === 30 &&
        dep.revision?.number === 2 && dep.season_end === undefined))
      const ends = turn.dependencies.filter(dep => dep.target?.season === 1 && dep.target.episode === 200)
      assert.equal(ends.length, 1)
      assert.equal(ends[0].season_end, true)
      const replay = goals.execute(request)
      assert.equal(replay.state, 'done')
      assert.equal(calls.length, 1)
      assert.equal(status.usage.paid, 30)
      assert.equal(credits.balance().balance, 199_999_970)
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
  assert.ok(!turn.dependencies.some(dep => dep.target?.season === 1 &&
    (dep.target.episode === 30 || dep.target.episode === 200)))
})

test('J61 续季短委托自动场记用上一季末集末段查回约定，真实扫描复核后落第2版', async t => {
  const fixed = '他走出侧幕，看见倒扣的青瓷碗，停住了脚步。'
  const wrong = '他走出侧幕，向台下报了第一个节目。'
  for (const prompt of ['接着写下一场。', '接着写青瓷碗倒扣在堂鼓上的下一场。']) {
    await t.test(prompt, async t => {
      let scan, review, commit
      const b = withClosingMemory(t, (req, n) => {
        if (n === 1) return wrong
        const data = JSON.parse(req.messages[1].content)
        if (n === 2) {
          scan = data
          const ref = data.跨季参照?.find(row => row.season === 1 && row.episode === 30)
          const id = ref?.text.match(/^【([^】]+)】/u)?.[1]
          if (!id) return '{"edits":[]}'
          return JSON.stringify({ edits: [{ change: '1-1', proof: '【' + id + '】',
            reason: '第一季第30集约定倒扣青瓷碗就取消今晚演出。', after: fixed }] })
        }
        if (n === 3) {
          review = data
          return JSON.stringify({ conflict: true, keep: true, reason: '改后看见倒扣的青瓷碗停步，遵守早先约定。' })
        }
        throw new Error('不应再请求模型 ' + n)
      })
      b.options.beforeRevise = cmd => { commit = cmd }
      saveClosing(b)
      const ask = { ...b.request, season: 2, id: randomUUID(), start: 1, end: 1, prompt, continuity: true }
      const status = () => b.goals.execute({ ...ask, action: 'status' })
      b.goals.execute(ask)
      await b.goals.wait()
      assert.equal(status().state, 'done', status().message ?? status().concern)
      assert.ok(scan && review && commit)
      assert.equal(scan.本季, 2)
      assert.equal(scan.作者要求, '【委托-1】' + prompt)
      assert.equal(scan.本次范围[0].text, '【1-1】' + wrong)
      const refs = scan.跨季参照 ?? []
      assert.deepEqual(refs.map(row => ({ season: row.season, episode: row.episode })), [{ season: 1, episode: 30 }])
      assert.match(refs[0].text, /^【1-30-1】青瓷碗倒扣在堂鼓上/)
      assert.match(refs[0].text, /只有报幕人知道这个约定/)
      assert.equal(refs.some(row => row.episode === 200), false, '末集不占跨季参照名额')
      assert.equal(scan.前季终场.season, 1)
      assert.equal(scan.前季终场.episode, 200)
      assert.equal(scan.前季终场.text, '【1-200-1】' + closingEnding)
      assert.ok(Array.isArray(scan.相邻镜头))
      assert.deepEqual(review.跨季参照, [{ season: 1, episode: 30, text: closingRule }])
      assert.equal(review.前季终场.season, 1)
      assert.equal(review.前季终场.episode, 200)
      assert.equal(review.前季终场.text, closingEnding)
      assert.equal(review.作者要求, prompt)
      assert.deepEqual(review.拟改, [{ episode: 1, text: fixed }])
      const ref = commit.dependencies.filter(dep => dep.target?.season === 1 && dep.target.episode === 30)
      assert.equal(ref.length, 1)
      assert.equal(ref[0].revision.number, 2)
      assert.equal(ref[0].season_end, undefined)
      const ends = commit.dependencies.filter(dep => dep.target?.season === 1 && dep.target.episode === 200)
      assert.equal(ends.length, 1)
      assert.equal(ends[0].revision.number, 1)
      assert.equal(ends[0].season_end, true)
      assert.equal(b.pages.get('2:1').text, fixed)
      assert.equal(b.pages.get('2:1').revision.number, 2)
      assert.equal(b.pages.get(30).text, closingRule)
      assert.equal(b.pages.get(30).revision.number, 2)
      assert.equal(b.pages.get(200).text, closingEnding)
      assert.equal(b.pages.get(200).revision.number, 1)
      assert.deepEqual(status().corrections, [{ episode: 1 }])
      assert.equal(b.calls.length, 3)
      assert.equal(status().usage.paid, 90)
      const change = await b.goals.execute({ ...ask, action: 'correction', index: 0 })
      assert.equal(change.before, wrong)
      assert.equal(change.after, fixed)
      assert.ok(change.work.startsWith('依据第 1 季第 30 集「青瓷碗倒扣在堂鼓上，就取消今晚的演出。」。'))
      const replay = b.goals.execute(ask)
      assert.equal(replay.state, 'done')
      assert.equal(b.calls.length, 3)
      assert.equal(status().usage.paid, 90)
    })
  }
})

test('J61 短委托查回的旧约定在手改或新增末集后，旧扫描提议不写回且重放不增费', async t => {
  const wrong = '他走出侧幕，向台下报了第一个节目。'
  const fixed = '他走出侧幕，看见倒扣的青瓷碗，停住了脚步。'
  for (const mode of ['手改旧约定', '新增末集']) {
    await t.test(mode, async t => {
      let scan
      const b = withClosingMemory(t, (req, n) => {
        if (n === 1) return wrong
        if (n === 2) {
          const data = JSON.parse(req.messages[1].content)
          scan = data
          const ref = data.跨季参照?.find(row => row.season === 1 && row.episode === 30)
          const id = ref?.text.match(/^【([^】]+)】/u)?.[1]
          if (!id) return '{"edits":[]}'
          if (mode === '手改旧约定')
            savePage(b, 1, 30, '青瓷碗倒扣在堂鼓上，就改演日场。只有舞台监督记得。', { revision: 3 })
          else savePage(b, 1, 201, '新加终场：她把青瓷碗放回架上。')
          return JSON.stringify({ edits: [{ change: '1-1', proof: '【' + id + '】',
            reason: '第一季第30集约定倒扣青瓷碗就取消今晚演出。', after: fixed }] })
        }
        throw new Error('不应再请求模型 ' + n)
      })
      saveClosing(b)
      const ask = { ...b.request, season: 2, id: randomUUID(), start: 1, end: 1, prompt: '接着写下一场。', continuity: true }
      const status = () => b.goals.execute({ ...ask, action: 'status' })
      b.goals.execute(ask)
      await b.goals.wait()
      assert.ok(scan?.跨季参照?.some(row => row.season === 1 && row.episode === 30))
      assert.equal(status().state, 'done', status().message ?? status().concern)
      assert.match(status().concern ?? '', /新修改/)
      assert.equal(b.pages.get('2:1').text, wrong)
      assert.equal(b.pages.get('2:1').revision.number, 1)
      assert.equal(status().corrections, undefined)
      assert.equal(b.calls.length, 2)
      assert.equal(status().usage.paid, 60)
      const replay = b.goals.execute(ask)
      assert.equal(replay.state, 'done')
      assert.equal(b.calls.length, 2)
      assert.equal(status().usage.paid, 60)
    })
  }
})

test('J61 续季辅助检索仍受原取证上限约束，不把整季塞进扫描或复核', async t => {
  const fixed = '他走出侧幕，看见倒扣的青瓷碗，停住了脚步。'
  const wrong = '他走出侧幕，向台下报了第一个节目。'
  const filler = '青瓷碗摆在铺子里的旧木架上，伙计每天擦拭一遍，来往的客人只看见一只普通的碗。'.repeat(4)
  let scan, review
  const b = withClosingMemory(t, (req, n) => {
    if (n === 1) return wrong
    const data = JSON.parse(req.messages[1].content)
    if (n === 2) {
      scan = data
      const ref = data.跨季参照?.find(row => row.season === 1 && row.episode === 30)
      const id = ref?.text.match(/^【([^】]+)】/u)?.[1]
      if (!id) return '{"edits":[]}'
      return JSON.stringify({ edits: [{ change: '1-1', proof: '【' + id + '】',
        reason: '第一季第30集约定倒扣青瓷碗就取消今晚演出。', after: fixed }] })
    }
    if (n === 3) {
      review = data
      return JSON.stringify({ conflict: true, keep: true, reason: '改后遵守早先约定。' })
    }
    throw new Error('不应再请求模型 ' + n)
  })
  savePage(b, 1, 1, '旧季开场，锣声响起。')
  for (let episode = 2; episode <= 12; episode++) savePage(b, 1, episode, filler)
  savePage(b, 1, 30, closingOld)
  savePage(b, 1, 30, closingRule, { revision: 2 })
  savePage(b, 1, 200, closingEnding)
  const ask = { ...b.request, season: 2, id: randomUUID(), start: 1, end: 1, prompt: '接着写下一场。', continuity: true }
  const status = () => b.goals.execute({ ...ask, action: 'status' })
  b.goals.execute(ask)
  await b.goals.wait()
  assert.equal(status().state, 'done', status().message ?? status().concern)
  assert.ok(scan && review)
  assert.ok(scan.跨季参照.some(row => row.season === 1 && row.episode === 30))
  assert.ok(scan.跨季参照.length <= 4)
  assert.ok(review.跨季参照.length <= 4)
  assert.ok(review.跨季参照.every(row => row.text.length <= 600))
  assert.ok(review.跨季参照.reduce((sum, row) => sum + row.text.length, 0) <= 1800)
  assert.ok(review.跨季参照.some(row => row.episode === 30 && row.text === closingRule))
  assert.equal(scan.前季终场.episode, 200)
  assert.equal(b.pages.get('2:1').text, fixed)
  assert.equal(b.pages.get('2:1').revision.number, 2)
  assert.equal(b.calls.length, 3)
  assert.equal(status().usage.paid, 90)
})
