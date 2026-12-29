import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { rmSync } from 'node:fs'
import { openIndex } from '../../apps/desktop/agent/memory/index.mjs'
import { storyMemory } from '../../apps/desktop/agent/memory/service.mjs'
import { checkFact, knowledgeFor } from '../../apps/desktop/agent/memory/ledger.mjs'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { createTempDirectory, removeTempDirectory, workspaceRoot } from '../../ops/verify/temp.mjs'

function shelfBook() {
  const pages = new Map()
  const history = new Map()
  const project = randomUUID()
  const keyOf = target => target.episode !== undefined
    ? JSON.stringify({ project: target.project, season: target.season, episode: target.episode })
    : JSON.stringify({ project: target.project, ...(target.season !== undefined ? { season: target.season } : {}), document: target.document })
  const revisionOf = (target, number) => ({
    project: target.project,
    season: target.season !== undefined ? 's' + target.season : 'series',
    entry: target.episode !== undefined ? 'ep' + target.episode : target.document,
    number,
  })
  function add(episode, text, season = 1, id = project) {
    const target = { project: id, season, episode }
    const name = keyOf(target)
    const operation = randomUUID()
    const number = (pages.get(name)?.revision.number ?? 0) + 1
    const receipt = { operation, target, base: number - 1,
      sha256: createHash('sha256').update(text).digest('hex'), restored_from: null, references: [] }
    const revision = { project: id, season: 's' + season, entry: 'ep' + episode, number }
    const page = { receipt, revision, text, status: 'saved' }
    pages.set(name, page)
    const old = history.get(name) ?? []
    old.push(page)
    history.set(name, old)
    return operation
  }
  const shelf = async req => {
    if (req.action === 'read') {
      const found = pages.get(keyOf(req.target))
      return { ok: true, value: found ?? { status: 'empty', text: '', revision: revisionOf(req.target, 0) } }
    }
    if (req.action === 'save') {
      const name = keyOf(req.target)
      const current = pages.get(name)
      if ((current?.revision.number ?? 0) !== req.base.number)
        return { ok: false, value: { code: 'edited', message: '原稿已经更新' } }
      const number = req.base.number + 1
      const page = {
        receipt: { operation: req.operation, target: req.target, base: req.base.number,
          sha256: createHash('sha256').update(req.text).digest('hex'), restored_from: null,
          references: req.references ?? [] },
        revision: revisionOf(req.target, number), text: req.text, status: 'saved',
      }
      pages.set(name, page)
      history.set(name, [...(history.get(name) ?? []), page])
      return { ok: true, value: page }
    }
    const rows = [...pages.values()].filter(p => p.receipt.target.project === req.project && p.receipt.target.episode !== undefined)
    if (req.action === 'episodes') return { ok: true, value: rows.map(p => p.receipt) }
    assert.equal(req.action, 'sources')
    assert.ok(req.operations.length <= 32)
    return { ok: true, value: req.operations.map(op => rows.find(p => p.receipt.operation === op)) }
  }
  return { add, shelf, project, history }
}

function book(t, options = {}) {
  const data = shelfBook()
  const index = options.file ? openIndex(options.file, data.shelf) : openIndex(':memory:', data.shelf)
  t.after(() => { try { index.close() } catch { /* already closed in reopen test */ } })
  return { ...data, index, memory: write => storyMemory(index, write) }
}

async function note(memory, index, project, season, episode, recap, facts) {
  const page = (await index.pages(project)).find(p => p.season === season && p.episode === episode)
  await memory.remember(project, [{ operation: page.operation, recap, facts }])
  return page
}

test('P06 事实账本沿角色、对象、事项和变化定位原句与季集版本', async t => {
  const { add, project, index } = book(t)
  add(1, '阿好信任妹妹照顾孩子。\n阿好拒绝让妹妹管钱。')
  const memory = storyMemory(index)
  await note(memory, index, project, 1, 1, '阿好对妹妹的两件事', [
    { about: '阿好', with: '妹妹', matter: '照顾孩子', change: '信任对方照顾孩子',
      knowledge: '阿好信任妹妹照顾孩子。', audience: '阿好把照顾孩子交给妹妹',
      knows: [{ who: '阿好', state: 'knows', via: '当面托付' }, { who: '妹妹', state: 'knows', via: '答应照顾' }],
      quote: '阿好信任妹妹照顾孩子。' },
    { about: '阿好', with: '妹妹', matter: '管钱', change: '拒绝让对方管钱',
      knowledge: '阿好拒绝让妹妹管钱。', quote: '阿好拒绝让妹妹管钱。' },
  ])
  const byPerson = await memory.lookup({ project, query: '阿好' })
  assert.equal(byPerson.facts.length, 2)
  assert.deepEqual(byPerson.facts.map(f => f.change), ['信任对方照顾孩子', '拒绝让对方管钱'])
  assert.ok(byPerson.facts.every(f =>
    f.season === 1 && f.episode === 1 && f.revision === 1 && f.line > 0 && f.quote && f.status === 'confirmed'))
  assert.equal(byPerson.facts[0].with, '妹妹')
  assert.equal((await memory.lookup({ project, query: '照顾孩子' })).facts.length, 1)
  assert.equal((await memory.lookup({ project, query: '管钱' })).facts[0].matter, '管钱')
  assert.equal((await memory.lookup({ project, query: '拒绝' })).facts.length, 1)
  const used = await memory.context({ project, season: 2, episode: 1, prompt: '阿好和妹妹的关系', recent: '' })
  assert.ok(used.memory.sources.some(s =>
    s.facts?.some(f => f.matter === '照顾孩子' && f.with === '妹妹' && f.quote === '阿好信任妹妹照顾孩子。')))
  const unknown = await memory.lookup({ project, query: '未采用的提议才有的话' })
  assert.equal(unknown.facts.length, 0)
  assert.equal(unknown.states[0].state, 'confirmed')
})

test('P06 查妹妹时观众所见不等于她已知，后续书信才有新来源，回查第 5 集看不到第 6 集以后', async t => {
  const { add, project, index } = book(t)
  add(5, '门外铃声响起。妹妹站在门外。')
  add(6, '屋内人看见盆里的欠条烧毁。妹妹只听见门外铃响。')
  add(7, '妹妹读到姐姐留下的书信，知道欠条已烧掉。')
  const memory = storyMemory(index)
  await note(memory, index, project, 1, 6, '烧毁与铃响', [
    { about: '欠条', matter: '烧毁', change: '屋内人看见欠条烧毁',
      knowledge: '屋内人看见欠条烧毁。', audience: '屋内人看见欠条在盆里烧毁。',
      knows: [{ who: '妹妹', state: 'unknown', via: '只听见门外铃响' },
        { who: '屋内人', state: 'knows', via: '亲眼看见' }],
      quote: '屋内人看见盆里的欠条烧毁。' },
  ])
  await note(memory, index, project, 1, 7, '妹妹读到书信', [
    { about: '妹妹', matter: '读信', change: '读到书信才知道欠条烧毁',
      knowledge: '妹妹读到书信后知道欠条烧毁。', audience: '妹妹读到姐姐书信。',
      knows: [{ who: '妹妹', state: 'knows', via: '读到姐姐书信' }],
      quote: '妹妹读到姐姐留下的书信，知道欠条已烧掉。' },
  ])
  const at5 = await memory.lookup({ project, query: '妹妹', through: { season: 1, episode: 5 } })
  assert.equal(at5.facts.length, 0)
  assert.ok(at5.hits.every(h => h.episode <= 5))
  assert.ok(at5.states.every(s => s.episode <= 5))
  const at6 = await memory.lookup({ project, query: '妹妹', through: { season: 1, episode: 6 } })
  assert.ok(at6.facts.every(f => f.episode <= 6))
  assert.ok(at6.hits.every(h => h.episode <= 6))
  const fact6 = at6.facts.find(f => f.episode === 6)
  assert.ok(fact6)
  assert.equal(knowledgeFor(fact6, '妹妹').state, 'unknown')
  assert.equal(knowledgeFor(fact6, '妹妹').via, '只听见门外铃响')
  assert.match(fact6.audience, /烧毁/)
  assert.ok(!JSON.stringify(fact6.knows).includes('"who":"妹妹","state":"knows"'))
  const at7 = await memory.lookup({ project, query: '妹妹', through: { season: 1, episode: 7 } })
  const fact7 = at7.facts.find(f => f.episode === 7)
  assert.ok(fact7)
  const later = knowledgeFor(fact7, '妹妹')
  assert.equal(later.state, 'knows')
  assert.equal(later.via, '读到姐姐书信')
  assert.ok(at7.facts.some(f => f.episode === 6))
  const write7 = await memory.context({ project, season: 1, episode: 7, prompt: '妹妹知道什么', recent: '' })
  assert.equal(write7, undefined)
  const write11 = await memory.context({ project, season: 1, episode: 11, prompt: '欠条 烧毁 书信 铃响', recent: '' })
  assert.ok(write11.memory.sources.every(s => s.episode < 11))
  assert.ok(write11.memory.sources.some(s => s.episode === 6))
  assert.ok(write11.memory.sources.some(s => s.episode === 7))
  assert.ok(!JSON.stringify(write11.memory).includes('第 8 集'))
})

test('P06 手改票号 17 为 71 后当前引用指向 71，旧 17 不冒充新版，恢复原稿后可追新修订', async t => {
  const { add, project, index } = book(t)
  add(1, '票号 17。\n她把票夹进书里。')
  const memory = storyMemory(index)
  await note(memory, index, project, 1, 1, '票号 17', [
    { about: '票号', knowledge: '票号是 17。', quote: '票号 17。' },
  ])
  let current = await memory.lookup({ project, query: '17' })
  assert.equal(current.facts.length, 1)
  assert.equal(current.facts[0].revision, 1)
  assert.equal(current.facts[0].quote, '票号 17。')
  add(1, '票号 71。\n她把票夹进书里。')
  const edited = await memory.lookup({ project, query: '' })
  assert.equal(edited.states[0].state, 'unorganized')
  assert.equal(edited.states[0].revision, 2)
  assert.equal((await memory.lookup({ project, query: '17' })).facts.length, 0)
  assert.ok(edited.hits.every(h => !h.text.includes('17') && !h.note))
  assert.match(edited.hits[0].text, /71/)
  await note(memory, index, project, 1, 1, '票号 71', [
    { about: '票号', knowledge: '票号是 71。', quote: '票号 71。' },
  ])
  current = await memory.lookup({ project, query: '71' })
  assert.equal(current.facts[0].revision, 2)
  assert.equal(current.facts[0].quote, '票号 71。')
  assert.equal((await memory.lookup({ project, query: '17' })).facts.length, 0)
  add(1, '票号 17。\n她把票夹进书里。')
  const restored = await memory.lookup({ project, query: '17' })
  assert.equal(restored.states[0].state, 'unorganized')
  assert.equal(restored.states[0].revision, 3)
  assert.equal(restored.facts.length, 0)
  await note(memory, index, project, 1, 1, '票号回到 17', [
    { about: '票号', knowledge: '票号是 17。', quote: '票号 17。' },
  ])
  const after = await memory.lookup({ project, query: '17' })
  assert.equal(after.facts.length, 1)
  assert.equal(after.facts[0].revision, 3)
  assert.equal(after.facts[0].quote, '票号 17。')
})

test('P06 作者纠正保留依据，可隐藏可恢复；重建原文索引和删索引文件重开都保留作者纠正', async t => {
  const dir = createTempDirectory(workspaceRoot, 'ledger-')
  t.after(() => removeTempDirectory(workspaceRoot, dir))
  const file = join(dir, 'story-index.sqlite')
  const data = shelfBook()
  let index = openIndex(file, data.shelf)
  try {
    const memory = storyMemory(index)
    data.add(1, '票号 17。\n妹妹收好票。')
    await note(memory, index, data.project, 1, 1, '票号 17', [
      { about: '票号', knowledge: '票号 17，只有妹妹知道。', quote: '票号 17。',
        knows: [{ who: '妹妹', state: 'knows', via: '亲手收票' }] },
    ])
    const first = (await memory.lookup({ project: data.project, query: '17' })).facts[0]
    const correction = {
      season: 1, episode: 1, revision: 1, sourceKey: first.id, decision: 'corrected',
      fields: {
        about: '寄存票', with: '妹妹', matter: '票号', change: '票号仍是 17',
        knowledge: '作者核实：票号是 17，姐姐不知道。', audience: '观众看到 17',
        knows: [{ who: '妹妹', state: 'knows', via: '亲手收票' }, { who: '姐姐', state: 'unknown' }],
      },
      basis: '对照第 1 集原句与后文',
    }
    await memory.correct(data.project, correction)
    let corrected = (await memory.lookup({ project: data.project, query: '17' })).facts[0]
    assert.equal(corrected.about, '寄存票')
    assert.equal(corrected.status, 'corrected')
    assert.equal(corrected.basis, '对照第 1 集原句与后文')
    assert.equal(corrected.id, first.id)
    assert.equal(corrected.revision, 1)
    await memory.correct(data.project, { ...correction, decision: 'hidden' })
    assert.equal((await memory.lookup({ project: data.project, query: '17' })).facts.length, 0)
    await memory.correct(data.project, { ...correction, decision: 'default' })
    assert.equal((await memory.lookup({ project: data.project, query: '17' })).facts[0].about, '票号')
    await memory.correct(data.project, correction)
    const rebuilt = await memory.rebuild(data.project)
    assert.equal(rebuilt.status, 'rebuilt')
    assert.equal(rebuilt.organized, 1)
    corrected = (await memory.lookup({ project: data.project, query: '17' })).facts[0]
    assert.equal(corrected.about, '寄存票')
    assert.equal(corrected.basis, '对照第 1 集原句与后文')
    const journal = openJournal(':memory:')
    const agent = studioAgent({ shelf: data.shelf, journal, memory })
    try {
      const viaSession = await agent.remember({
        project: data.project, season: 1, query: '17',
      })
      assert.equal(viaSession.facts[0].about, '寄存票')
      await agent.remember({ ...correction, project: data.project, action: 'correct' })
      const sessionRebuilt = await agent.remember({ project: data.project, season: 1, action: 'rebuild' })
      assert.equal(sessionRebuilt.status, 'rebuilt')
    } finally { journal.close() }
    index.close()
    rmSync(file, { force: true })
    index = openIndex(file, data.shelf)
    const reopened = storyMemory(index)
    const pages = await index.pages(data.project)
    assert.match(pages[0].body, /17/)
    assert.equal((await reopened.lookup({ project: data.project, query: '17' })).states[0].state, 'unorganized')
    await reopened.remember(data.project, [{
      operation: pages[0].operation, recap: '票号 17',
      facts: [{ about: '票号', knowledge: '票号 17，只有妹妹知道。', quote: '票号 17。',
        knows: [{ who: '妹妹', state: 'knows', via: '亲手收票' }] }],
    }])
    corrected = (await reopened.lookup({ project: data.project, query: '17' })).facts[0]
    assert.equal(corrected.about, '寄存票')
    assert.equal(corrected.basis, '对照第 1 集原句与后文')
    assert.equal(corrected.revision, 1)
  } finally { index.close() }
})

test('P06 连续两集读回已确认与未整理状态，整理失败保住正文和用量，回查不静默调模型', async t => {
  const { add, project, index } = book(t)
  add(1, '第一集正文。妹妹把票放桌上。')
  add(2, '第二集正文。姐姐把票藏进书里。')
  const calls = []
  const memory = storyMemory(index, async (settings, emit) => {
    calls.push(settings)
    emit('{这不是完整格式')
    return { status: 'written', usage: { input: 123, output: 7 } }
  })
  const before = await memory.lookup({ project, query: '' })
  assert.deepEqual(before.states.map(s => s.state), ['unorganized', 'unorganized'])
  const failed = await memory.lookup({
    project, query: '', operations: before.work.map(w => w.operation), operation: randomUUID(),
  })
  assert.equal(failed.status, 'unverified')
  assert.deepEqual(failed.usage, { input: 123, output: 7 })
  assert.equal(calls.length, 1)
  let pages = await index.pages(project)
  assert.equal(pages[0].body, '第一集正文。妹妹把票放桌上。')
  assert.equal(pages[0].revision, 1)
  assert.equal(pages[0].note, null)
  assert.equal(pages[1].note, null)
  await memory.remember(project, [{
    operation: pages[0].operation, recap: '妹妹把票放桌上',
    facts: [{ about: '妹妹', knowledge: '妹妹把票放在桌上。', quote: '妹妹把票放桌上。' }],
  }])
  const mixed = await memory.lookup({ project, query: '' })
  assert.deepEqual(mixed.states.map(s => s.state), ['confirmed', 'unorganized'])
  assert.equal(mixed.organized, 1)
  const ctx = await memory.context({ project, season: 1, episode: 6, prompt: '妹妹 姐姐 票', recent: '' })
  assert.match(JSON.stringify(ctx.memory), /第一集正文/)
  assert.match(JSON.stringify(ctx.memory), /第二集正文/)
  assert.equal(calls.length, 1)
  const review = await memory.context({ project, season: 1, episode: 6, prompt: '查稿意见', current: '妹妹把票放桌上。', recent: '' })
  assert.equal(calls.length, 1)
  assert.ok(review.memory.sources.every(s => s.note === undefined || Array.isArray(s.facts)))
  assert.equal((await memory.lookup({ project, query: '' })).organized, 1)
})

test('P06 跨季同集号与同名两书分别取证，范围上限不串证据', async t => {
  const first = book(t)
  const second = book(t)
  first.add(6, '甲书第 6 集：阿好信任妹妹照顾孩子。')
  first.add(6, '甲书第二季第 6 集：阿好把账本交给妹妹。', 2)
  second.add(6, '乙书第 6 集：阿好拒绝让妹妹管钱。')
  const a = storyMemory(first.index)
  const b = storyMemory(second.index)
  await note(a, first.index, first.project, 1, 6, '甲书第 6 集', [
    { about: '阿好', with: '妹妹', matter: '照顾孩子', change: '信任对方照顾孩子',
      knowledge: '甲书：阿好信任妹妹照顾孩子。', quote: '阿好信任妹妹照顾孩子。' },
  ])
  await note(a, first.index, first.project, 2, 6, '甲书第二季第 6 集', [
    { about: '阿好', with: '妹妹', matter: '账本', change: '把账本交给妹妹',
      knowledge: '甲书第二季：阿好把账本交给妹妹。', quote: '阿好把账本交给妹妹。' },
  ])
  await note(b, second.index, second.project, 1, 6, '乙书第 6 集', [
    { about: '阿好', with: '妹妹', matter: '管钱', change: '拒绝让对方管钱',
      knowledge: '乙书：阿好拒绝让妹妹管钱。', quote: '阿好拒绝让妹妹管钱。' },
  ])
  const fromFirst = await a.lookup({ project: first.project, query: '阿好' })
  assert.equal(fromFirst.facts.length, 2)
  assert.ok(fromFirst.facts.some(f => f.knowledge.includes('甲书')))
  assert.ok(!JSON.stringify(fromFirst).includes('乙书'))
  const fromSecond = await b.lookup({ project: second.project, query: '阿好' })
  assert.equal(fromSecond.facts.length, 1)
  assert.match(fromSecond.facts[0].knowledge, /乙书/)
  assert.ok(!JSON.stringify(fromSecond).includes('甲书'))
  const onlySeason1 = await a.lookup({
    project: first.project, query: '阿好', through: { season: 1, episode: 6 },
  })
  assert.deepEqual(onlySeason1.facts.map(f => f.season), [1])
  const throughSecond = await a.lookup({
    project: first.project, query: '阿好', through: { season: 2, episode: 6 },
  })
  assert.deepEqual(throughSecond.facts.map(f => f.season), [1, 2])
})

test('P06 引文不在原稿时报错，编出来的原句进不了事实账本', () => {
  const body = '阿贵说票号是 17。\n票号刻的是 71。'
  assert.equal(checkFact(
    { about: '票号', knowledge: '票号是 71。', quote: '票号刻的是 71。' }, { body },
  ).quote, '票号刻的是 71。')
  assert.throws(() => checkFact(
    { about: '票号', knowledge: '票号是 17。', quote: '票号刻的是 17。' }, { body },
  ), RangeError)
})

test('P06 同一句引文在原稿出现多次时报错，定位不到就不入账', () => {
  const entry = { about: '阿好', knowledge: '阿好信任妹妹照顾孩子。', quote: '阿好信任妹妹照顾孩子。' }
  assert.equal(checkFact(entry, { body: '阿好信任妹妹照顾孩子。' }).quote, '阿好信任妹妹照顾孩子。')
  assert.throws(() => checkFact(entry, { body: '阿好信任妹妹照顾孩子。\n阿好信任妹妹照顾孩子。' }), RangeError)
})

test('F4 人物主张、待核证据与观众知情不被 checkFact 归一为 confirmed 客观事实', async t => {
  const { add, shelf, project, index } = book(t)
  add(1, '阿贵说票号是 17。\n桌上放着半张烧焦的存单。\n林川把铜铃藏进袖中。\n票号刻的是 71。')
  const memory = storyMemory(index)
  await note(memory, index, project, 1, 1, '主张、物证与观众所见', [
    { about: '票号', knowledge: '阿贵声称票号是 17。', quote: '阿贵说票号是 17。',
      kind: 'character_claim', speaker: '阿贵', audience: '观众听见阿贵这么说',
      knows: [{ who: '阿贵', state: 'knows', via: '亲口说' }, { who: '妹妹', state: 'unknown' }] },
    { about: '存单', knowledge: '半张烧焦存单的来历尚待核实。', quote: '桌上放着半张烧焦的存单。',
      kind: 'pending_evidence' },
    { about: '铜铃', knowledge: '林川藏起铜铃。', quote: '林川把铜铃藏进袖中。',
      kind: 'audience', audience: '观众看见林川把铜铃藏进袖中', knows: [{ who: '妹妹', state: 'unknown' }] },
    { about: '票号', knowledge: '票号是 71。', quote: '票号刻的是 71。' },
  ])

  const found = await memory.lookup({ project, query: '' })
  const byAbout = name => found.facts.filter(f => f.about === name)
  const claim = byAbout('票号').find(f => f.quote === '阿贵说票号是 17。')
  const pending = byAbout('存单')[0]
  const audienceOnly = byAbout('铜铃')[0]
  const formal = byAbout('票号').find(f => f.quote === '票号刻的是 71。')

  assert.equal(claim.kind, 'character_claim')
  assert.equal(claim.speaker, '阿贵')
  assert.notEqual(claim.status, 'confirmed')
  assert.equal(pending.kind, 'pending_evidence')
  assert.notEqual(pending.status, 'confirmed')
  assert.equal(audienceOnly.kind, 'audience')
  assert.notEqual(audienceOnly.status, 'confirmed')
  assert.equal(knowledgeFor(audienceOnly, '妹妹').state, 'unknown')
  assert.match(audienceOnly.audience, /观众看见/)
  assert.equal(formal.kind, 'fact')
  assert.equal(formal.status, 'confirmed')
  assert.equal(claim.audience, '观众听见阿贵这么说')
  assert.equal(knowledgeFor(claim, '妹妹').state, 'unknown')

  // Search by claim speaker still returns the claim as a claim, never as confirmed fact.
  const bySpeaker = await memory.lookup({ project, query: '阿贵' })
  assert.ok(bySpeaker.facts.some(f => f.quote === '阿贵说票号是 17。' && f.kind === 'character_claim' && f.status !== 'confirmed'))

  // Author recall / writing context keeps the distinction in source facts.
  const ctx = await memory.context({ project, season: 1, episode: 5, prompt: '票号 存单 铜铃', recent: '' })
  const recalled = ctx.memory.sources.flatMap(s => s.facts ?? [])
  for (const row of [claim, pending, audienceOnly]) {
    const hit = recalled.find(f => f.quote === row.quote)
    assert.ok(hit, 'recall must carry ' + row.quote)
    assert.equal(hit.kind, row.kind)
    assert.notEqual(hit.status, 'confirmed')
  }
  assert.ok(recalled.some(f => f.quote === '票号刻的是 71。' && f.kind === 'fact' && f.status === 'confirmed'))

  // API/session readback also carries non-confirmed kinds.
  const journal = openJournal(':memory:')
  try {
    const agent = studioAgent({ shelf, journal, memory })
    const viaApi = await agent.remember({ project, season: 1, query: '' })
    assert.ok(viaApi.facts.some(f => f.quote === '阿贵说票号是 17。' && f.kind === 'character_claim' && f.status !== 'confirmed'))
    assert.ok(viaApi.facts.some(f => f.quote === '桌上放着半张烧焦的存单。' && f.kind === 'pending_evidence' && f.status !== 'confirmed'))
  } finally {
    journal.close()
  }
})

test('F4 仅 speaker 命中时能检索到人物主张且仍非已确认，不影响旧 fact 与其他类别', async t => {
  const { add, project, index } = book(t)
  add(1, '门外有人低声报了一个数。\n账房先生核对过账册。')
  const memory = storyMemory(index)
  await note(memory, index, project, 1, 1, '门外传话与账册', [
    { about: '票号', knowledge: '有人声称票号是 99。', quote: '门外有人低声报了一个数。',
      kind: 'character_claim', speaker: '霍景行' },
    { about: '账册', knowledge: '账房先生核对过账册。', quote: '账房先生核对过账册。' },
  ])

  const bySpeaker = await memory.lookup({ project, query: '霍景行' })
  assert.equal(bySpeaker.facts.length, 1)
  assert.equal(bySpeaker.facts[0].kind, 'character_claim')
  assert.equal(bySpeaker.facts[0].speaker, '霍景行')
  assert.notEqual(bySpeaker.facts[0].status, 'confirmed')

  const legacy = await memory.lookup({ project, query: '账房先生' })
  assert.ok(legacy.facts.some(f => f.kind === 'fact' && f.status === 'confirmed' && f.speaker === undefined))
})

test('F4 作者确认、作者纠正与写作链可处理主张和待核项，非法类别报错', async t => {
  const { add, project, index } = book(t)
  add(1, '阿贵说票号是 17。\n桌上放着半张烧焦的存单。')
  const memory = storyMemory(index)
  await note(memory, index, project, 1, 1, '票号主张与存单', [
    { about: '票号', knowledge: '阿贵声称票号是 17。', quote: '阿贵说票号是 17。',
      kind: 'character_claim', speaker: '阿贵' },
    { about: '存单', knowledge: '半张烧焦存单来历不明。', quote: '桌上放着半张烧焦的存单。',
      kind: 'pending_evidence' },
  ])
  const before = (await memory.lookup({ project, query: '' })).facts
  const claim = before.find(f => f.kind === 'character_claim')
  const pending = before.find(f => f.kind === 'pending_evidence')

  // Author explicitly confirms a pending entry -> status confirmed and readable.
  const confirmed = await memory.correct(project, {
    season: 1, episode: 1, revision: 1, sourceKey: pending.id, decision: 'confirmed', basis: '作者核对后确认存单为真',
  })
  assert.equal(confirmed.ok, true)
  assert.equal(confirmed.fact.status, 'confirmed')
  assert.equal(confirmed.fact.kind, 'pending_evidence')
  assert.equal(confirmed.fact.basis, '作者核对后确认存单为真')

  // Author corrects a claim into a confirmed objective fact.
  const promoted = await memory.correct(project, {
    season: 1, episode: 1, revision: 1, sourceKey: claim.id, decision: 'corrected',
    fields: { kind: 'fact', about: '票号', knowledge: '票号经作者核实不是 17 而是 71。' },
    basis: '作者明确指定票号真相',
  })
  assert.equal(promoted.fact.status, 'corrected')
  assert.equal(promoted.fact.kind, 'fact')
  const searched = await memory.lookup({ project, query: '票号' })
  const searchedClaimRow = searched.facts.find(f => f.id === claim.id)
  assert.equal(searchedClaimRow.kind, 'fact')
  assert.equal(searchedClaimRow.status, 'corrected')
  assert.equal(searchedClaimRow.speaker, undefined)

  add(2, '下一集正文。')
  add(3, '第三集正文。')
  const ctx = await memory.context({ project, season: 1, episode: 6, prompt: '票号 存单', recent: '' })
  const recalled = ctx.memory.sources.flatMap(s => s.facts ?? [])
  assert.ok(recalled.some(f => f.sourceKey === pending.id && f.status === 'confirmed' && f.basis === '作者核对后确认存单为真'))
  assert.ok(recalled.some(f => f.sourceKey === claim.id && f.kind === 'fact' && f.status === 'corrected' && !f.speaker))

  assert.throws(() => checkFact(
    { about: '票号', knowledge: '未知类别', quote: '阿贵说票号是 17。', kind: 'objective_guess' },
    { body: '阿贵说票号是 17。' },
  ), RangeError)
  assert.throws(() => checkFact(
    { about: '票号', knowledge: '无主主张', quote: '阿贵说票号是 17。', kind: 'character_claim' },
    { body: '阿贵说票号是 17。' },
  ), RangeError)
})

test('F4 UI 徽标读回主张、待核与观众知情时不显示为已确认', async t => {
  globalThis.document = { querySelector: () => ({}) }
  try {
    const { factBadge } = await import('../../apps/desktop/ui/board/memory.mjs')
    assert.equal(factBadge({ kind: 'fact', status: 'confirmed' }), '已确认')
    assert.equal(factBadge({ kind: 'fact', status: 'corrected' }), '作者已纠正')
    assert.equal(factBadge({ kind: 'character_claim', status: 'unconfirmed' }), '人物主张')
    assert.equal(factBadge({ kind: 'character_claim', status: 'confirmed' }), '人物主张')
    assert.equal(factBadge({ kind: 'pending_evidence', status: 'unconfirmed' }), '待核证据')
    assert.equal(factBadge({ kind: 'audience', status: 'unconfirmed' }), '观众知情')
    assert.notEqual(factBadge({ status: 'unknown_status' }), '已确认')
  } finally {
    delete globalThis.document
  }
})
