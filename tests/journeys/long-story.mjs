import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openShelf } from '../../ops/preview/shelf.mjs'
import { createTempDirectory, removeTempDirectory, workspaceRoot } from '../../ops/verify/temp.mjs'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { openIndex } from '../../apps/desktop/agent/memory/index.mjs'
import { storyMemory } from '../../apps/desktop/agent/memory/service.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { openGoals } from '../../apps/desktop/agent/goals/engine.mjs'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'
import { bindDevice } from '../../apps/gateway/src/activation/device.mjs'
import { deviceKeyFromCredential } from '../../apps/gateway/src/activation/device-key.mjs'
import { openDeviceClient } from '../../apps/gateway/src/activation/device-client.mjs'

export async function longStoryJourney(bin) {
  const folder = createTempDirectory(workspaceRoot, 'long-story-')
  try {
    await runLongStory(bin, folder)
  } finally {
    removeTempDirectory(workspaceRoot, folder)
  }
}

async function runLongStory(bin, folder) {
  const books = join(folder, '作品')
  const state = join(folder, '资料')
  await mkdir(books)
  await mkdir(state)
  const shelf = await openShelf(bin, books)
  const call = async request => {
    const result = await shelf(request)
    assert.ok(result.ok, `${request.action}: ${JSON.stringify(result.value)}`)
    return result.value
  }
  const target = (project, season, episode) => ({ project, season, episode })
  const save = async (where, text) => {
    const current = await call({ action: 'read', target: where })
    const operation = randomUUID()
    const page = await call({ action: 'save', target: where, operation, base: current.revision, text })
    assert.equal(page.text, text)
    return page
  }
  const opened = []
  async function openService(provider) {
    const ledger = openLedger(':memory:')
    const owner = 'd'.repeat(64)
    const credits = openDeviceClient(bindDevice(ledger, owner, provider),
      deviceKeyFromCredential(owner), owner)
    credits.redeem(ledger.issue())
    const journal = openJournal(join(state, 'conversation.sqlite'))
    const index = openIndex(join(state, 'story-index.sqlite'), shelf)
    const memory = storyMemory(index, credits.write)
    const agent = studioAgent({ shelf, journal, write: credits.write, memory })
    const goals = openGoals({ file: join(state, 'writing-plans.sqlite'), journal, agent, shelf, credits, memory })
    const service = {
      ledger, credits, journal, index, memory, agent, goals,
      async close() {
        await goals.close()
        journal.close()
        index.close()
        ledger.close()
      },
    }
    opened.push(service)
    return service
  }
  async function closeService(service) {
    const index = opened.indexOf(service)
    if (index < 0) return
    opened.splice(index, 1)
    await service.close()
  }
  const contextOf = messages => {
    const text = messages?.[1]?.content ?? ''
    const cut = text.indexOf('\n')
    if (cut < 0) return null
    try { return JSON.parse(text.slice(cut + 1)) } catch { return null }
  }
  const carries = (context, word) => {
    if (context?.memory?.sources?.some(row =>
      row.season === 1 && row.episode === 30 && row.revision === 2 && row.text.includes(word))) return true
    return context?.memory?.overview?.some(group => group.sample?.some(row =>
      row.season === 1 && row.episode === 30 && row.revision === 2 && row.excerpt?.includes(word))) ?? false
  }
  try {
    const title = '潮汐账本'
    const main = await call({ action: 'create', title, market: 'CN' })
    const other = await call({ action: 'create', title, market: 'CN' })
    assert.notEqual(main.id, other.id)
    assert.equal((await call({ action: 'list' })).filter(book => book.title === title).length, 2)

    const ep30 = target(main.id, 1, 30)
    const ep150 = target(main.id, 1, 150)
    const ep151 = target(main.id, 1, 151)
    const oldText = '雨停以后，阿澜把那只铜壳怀表塞进米缸。\n表盖内侧刻着「归雁」。'
    const newText = '雨停以后，阿澜把那只铜壳怀表塞进米缸。\n表盖内侧刻着「听潮」。'
    const handText = '雨停以后，阿澜把那只铜壳怀表塞进米缸。\n表盖内侧刻着「观澜」。'
    const otherText = '另一部同名戏里，阿澜的铜壳怀表早就摔碎了。\n碎片里只认得出「逆浪」。'
    const oldAnswer = '归雁', answer = '听潮', otherAnswer = '逆浪', handAnswer = '观澜'
    const near = {
      147: '阿澜用袖口擦着那只铜壳怀表，没有打开表盖。',
      148: '铜壳怀表在桌角滴下一串水。',
      149: '她把手伸进米缸，碰到了那只铜壳怀表，却没有掀开盖子。',
    }
    const oldPage = await save(ep30, oldText)
    const oldOperation = oldPage.receipt.operation
    for (const [episode, text] of Object.entries(near)) await save(target(main.id, 1, Number(episode)), text)
    await save(target(other.id, 1, 30), otherText)

    const goal150 = '第150集，阿澜从米缸底摸出那只铜壳怀表，掀开表盖，念出内侧刻着的两个字。'
    const goal151 = '第151集，阿澜把那只铜壳怀表放回米缸，表盖上的字没让旁人看见。'
    const draft150 = '阿澜从米缸底摸出那只铜壳怀表，掀开表盖，内侧刻着「听潮」。她念出了这两个字。'
    const fallback150 = '阿澜从米缸底摸出那只铜壳怀表，可表盖里一片模糊。'
    const draft151 = '阿澜把铜壳怀表放回米缸。表盖内侧刻着「听潮」，她没让旁人看见。'
    const fallback151 = '阿澜把铜壳怀表放回米缸，没有再看表盖。'
    for (const prompt of [goal150, goal151]) for (const word of [answer, oldAnswer, otherAnswer, handAnswer])
      assert.ok(!prompt.includes(word))

    // Seed the real on-disk index with the old episode before the author edits it.
    const seeded = openIndex(join(state, 'story-index.sqlite'), shelf)
    try {
      const before = await storyMemory(seeded).context({
        project: main.id, season: 1, episode: 150, prompt: goal150, recent: '',
      })
      const stale = before.memory.sources.find(source => source.season === 1 && source.episode === 30)
      assert.ok(stale)
      assert.equal(stale.revision, 1)
      assert.match(JSON.stringify(before.memory), /归雁/)
      assert.doesNotMatch(JSON.stringify(before.memory), /听潮/)
      const otherPages = await seeded.pages(other.id)
      assert.ok(otherPages.some(page =>
        page.project === other.id && page.season === 1 && page.episode === 30 && page.body.includes(otherAnswer)))
    } finally { seeded.close() }

    const current = await call({ action: 'read', target: ep30 })
    assert.equal(current.revision.number, 1)
    const editOperation = randomUUID()
    const edited = await call({ action: 'save', target: ep30, operation: editOperation, base: current.revision, text: newText })
    assert.equal(edited.revision.number, 2)
    assert.equal(edited.receipt.operation, editOperation)
    const history = await call({ action: 'history', target: ep30 })
    assert.deepEqual(history.map(change => change.operation), [oldOperation, editOperation])
    assert.equal((await call({ action: 'lookup', target: ep30, operation: oldOperation })).text, oldText)
    assert.equal((await call({ action: 'lookup', target: ep30, operation: editOperation })).text, newText)

    const calls = []
    const service1 = await openService(async (input, emit) => {
      const raw = JSON.stringify(input.messages)
      const context = contextOf(input.messages)
      const eligible = context?.season === 1 && context?.part === 150 && carries(context, answer) &&
        !raw.includes(oldAnswer) && !raw.includes(otherAnswer) && !raw.includes(handAnswer)
      const body = eligible ? draft150 : fallback150
      calls.push({ context, raw, messages: input.messages, evidence: eligible, body })
      emit(body)
      return { status: 'written', usage: { input: 40, output: 20 }, reported: 'fixture' }
    })
    const request150 = { project: main.id, season: 1, id: randomUUID(), action: 'start', start: 150, end: 150, prompt: goal150 }
    service1.goals.execute(request150)
    await service1.goals.wait()
    const status150 = service1.goals.execute({ ...request150, action: 'status' })
    assert.equal(status150.state, 'done', status150.message)
    assert.equal(status150.saved, 1)
    assert.equal(calls.length, 1)

    const first = calls[0]
    const context = first.context
    assert.equal(context.season, 1)
    assert.equal(context.part, 150)
    const evidence = context.memory?.sources?.find(row => row.season === 1 && row.episode === 30)
    assert.ok(evidence, 'the model request must quote season 1 episode 30: ' + JSON.stringify(context.memory?.sources))
    assert.equal(evidence.revision, 2)
    const sample = context.memory?.overview?.flatMap(group => group.sample ?? [])
      .find(row => row.season === 1 && row.episode === 30 && row.revision === 2)
    assert.ok(sample, 'the model request must carry the revised S1E30 text: ' + JSON.stringify(context.memory))
    assert.match(sample.excerpt, /听潮/)
    assert.doesNotMatch(sample.excerpt, /归雁|逆浪|观澜/)
    assert.ok(context.material.filter(row => near[row.name]).length === 3)
    assert.ok(context.material.filter(row => near[row.name]).every(row => !row.text.includes(answer)))
    assert.equal(first.evidence, true)
    assert.doesNotMatch(first.raw, /归雁|逆浪|观澜/)
    assert.equal(first.raw.includes('另一部同名戏'), false)
    assert.ok(!first.messages.at(-1).content.includes(answer))
    assert.equal(first.body, draft150)

    const turn150 = service1.journal.page({ project: main.id, season: 1 }, 150).at(-1)
    assert.equal(turn150.state, 'written')
    assert.equal(turn150.body, draft150)
    assert.ok(turn150.dependencies.some(dep => dep.target?.project === main.id &&
      dep.target.season === 1 && dep.target.episode === 30 &&
      dep.revision?.season === 's1' && dep.revision?.entry === 'ep30' && dep.revision.number === 2))
    const saved150 = await call({ action: 'read', target: ep150 })
    assert.equal(saved150.status, 'saved')
    assert.equal(saved150.revision.number, 1)
    assert.equal(saved150.receipt.operation, turn150.operation)
    assert.equal(saved150.text, draft150)
    assert.equal((await call({ action: 'read', target: ep30 })).text, newText)
    assert.equal((await call({ action: 'history', target: ep30 })).length, 2)
    assert.equal((await call({ action: 'lookup', target: ep30, operation: oldOperation })).text, oldText)
    assert.equal((await call({ action: 'lookup', target: ep30, operation: editOperation })).text, newText)

    await closeService(service1)

    const raceCalls = []
    const service2 = await openService(async (input, emit) => {
      const raw = JSON.stringify(input.messages)
      const context = contextOf(input.messages)
      const eligible = context?.season === 1 && context?.part === 151 && carries(context, answer) &&
        !raw.includes(oldAnswer) && !raw.includes(otherAnswer) && !raw.includes(handAnswer)
      const current = await call({ action: 'read', target: ep30 })
      assert.equal(current.text, newText)
      assert.equal(current.revision.number, 2)
      const handEditOperation = randomUUID()
      const handed = await call({ action: 'save', target: ep30, operation: handEditOperation, base: current.revision, text: handText })
      assert.equal(handed.revision.number, 3)
      assert.equal(handed.text, handText)
      const body = eligible ? draft151 : fallback151
      raceCalls.push({ context, raw, messages: input.messages, evidence: eligible, body, handEditOperation })
      emit(body)
      return { status: 'written', usage: { input: 40, output: 20 }, reported: 'fixture' }
    })
    const reopened = service2.goals.execute({ ...request150, action: 'status' })
    assert.equal(reopened.state, 'done')
    assert.equal(reopened.saved, 1)
    assert.equal((await call({ action: 'read', target: ep150 })).text, draft150)
    assert.equal((await call({ action: 'history', target: ep30 })).length, 2)
    assert.equal((await call({ action: 'lookup', target: ep30, operation: oldOperation })).text, oldText)
    assert.equal((await call({ action: 'lookup', target: ep30, operation: editOperation })).text, newText)

    const request151 = { project: main.id, season: 1, id: randomUUID(), action: 'start', start: 151, end: 151, prompt: goal151 }
    service2.goals.execute(request151)
    await service2.goals.wait()
    const status151 = service2.goals.execute({ ...request151, action: 'status' })
    assert.equal(status151.state, 'paused')
    assert.match(status151.message, /前文已有修改|保留/)
    assert.equal(raceCalls.length, 1)
    const race = raceCalls[0]
    assert.equal(race.context?.season, 1)
    assert.equal(race.context?.part, 151)
    assert.equal(race.evidence, true)
    assert.equal(race.context.memory.sources.find(row => row.season === 1 && row.episode === 30).revision, 2)
    assert.ok(carries(race.context, answer))
    assert.doesNotMatch(race.raw, /归雁|逆浪|观澜/)
    assert.ok(!race.messages.at(-1).content.includes(answer))
    assert.equal(race.body, draft151)

    const turn151 = service2.journal.page({ project: main.id, season: 1 }, 151).at(-1)
    assert.equal(turn151.state, 'written')
    assert.equal(turn151.body, draft151)
    assert.ok(turn151.dependencies.some(dep => dep.target?.project === main.id &&
      dep.target.season === 1 && dep.target.episode === 30 &&
      dep.revision?.season === 's1' && dep.revision?.entry === 'ep30' && dep.revision.number === 2))
    const empty151 = await call({ action: 'read', target: ep151 })
    assert.equal(empty151.status, 'empty')
    assert.equal(empty151.text, '')
    const handed = await call({ action: 'read', target: ep30 })
    assert.equal(handed.text, handText)
    assert.equal(handed.revision.number, 3)
    const finalHistory = await call({ action: 'history', target: ep30 })
    assert.equal(finalHistory.length, 3)
    assert.equal((await call({ action: 'lookup', target: ep30, operation: oldOperation })).text, oldText)
    assert.equal((await call({ action: 'lookup', target: ep30, operation: editOperation })).text, newText)
    assert.equal((await call({ action: 'lookup', target: ep30, operation: race.handEditOperation })).text, handText)
    assert.equal((await call({ action: 'read', target: ep150 })).text, draft150)
    assert.equal((await call({ action: 'read', target: target(other.id, 1, 30) })).text, otherText)
    assert.deepEqual((await call({ action: 'episodes', project: main.id })).map(change => change.target.episode).sort((a, b) => a - b),
      [30, 147, 148, 149, 150])
    assert.deepEqual((await call({ action: 'episodes', project: other.id })).map(change => change.target.episode), [30])

    await closeService(service2)
    const ep152 = target(main.id, 1, 152)
    const head152 = '阿澜站在米缸边。'
    const cut152 = '她想起蓝鲨标本就发抖。'
    const tail152 = '窗外的雨声停了。'
    const original152 = head152 + cut152 + tail152
    const saved152 = await save(ep152, original152)
    assert.equal(saved152.revision.number, 1)
    const retakeCalls = []
    const service3 = await openService(async (input, emit) => {
      const context = JSON.parse(input.messages[1].content)
      const raw = JSON.stringify(input.messages)
      const body = retakeCalls.length === 0 ? '她只是伸手碰了碰米缸沿。' : '她收回手，看了看米缸。'
      retakeCalls.push({ context, raw, messages: input.messages, body })
      emit(body)
      return { status: 'written', usage: { input: 40, output: 20 }, reported: 'fixture' }
    })
    const retake1 = { project: main.id, season: 1, part: 152, revision: 1, kind: 'retake',
      operation: randomUUID(), prompt: '请改写这一句，让她只看着米缸。', after: null,
      cut: { start: head152.length, end: head152.length + cut152.length } }
    await service3.agent.run(retake1, () => {})
    assert.equal(retakeCalls.length, 1)
    const firstRetake = retakeCalls[0]
    assert.equal(firstRetake.context.season, 1)
    assert.equal(firstRetake.context.episode, 152)
    const firstEvidence = firstRetake.context.memory?.sources?.find(row => row.season === 1 && row.episode === 30)
    assert.ok(firstEvidence, 'retake request must quote S1E30: ' + JSON.stringify(firstRetake.context.memory))
    assert.equal(firstEvidence.revision, 3)
    assert.match(firstEvidence.text, /阿澜把那只铜壳怀表塞进米缸/)
    assert.match(firstEvidence.text, /表盖内侧刻着「观澜」/)
    assert.equal(firstRetake.context.memory.overview, undefined)
    assert.doesNotMatch(firstRetake.raw, /归雁|逆浪/)
    assert.ok(!firstRetake.raw.includes(cut152))
    assert.equal(firstRetake.context.material.filter(row => row.name === 149).length, 1)
    const retakeTurn1 = service3.journal.page({ project: main.id, season: 1 }, 152).at(-1)
    assert.equal(retakeTurn1.state, 'written')
    assert.equal(retakeTurn1.body, head152 + firstRetake.body + tail152)
    assert.ok(retakeTurn1.dependencies.some(dep => dep.target?.project === main.id &&
      dep.target.season === 1 && dep.target.episode === 30 &&
      dep.revision?.season === 's1' && dep.revision?.entry === 'ep30' && dep.revision.number === 3))
    assert.equal((await call({ action: 'read', target: ep152 })).text, original152)
    await service3.agent.run(retake1, () => {})
    assert.equal(retakeCalls.length, 1)

    const current30 = await call({ action: 'read', target: ep30 })
    assert.equal(current30.revision.number, 3)
    const changed30 = await save(ep30, '雨停以后，阿澜把那只铜壳怀表塞进米缸。\n表盖内侧刻着「回澜」。')
    assert.equal(changed30.revision.number, 4)
    const stale1 = await service3.agent.accept({ ...retake1, text: retakeTurn1.body })
    assert.equal(stale1.ok, false)
    assert.equal(stale1.value.code, 'stale_inputs')
    assert.equal((await call({ action: 'read', target: ep152 })).text, original152)
    assert.equal(service3.journal.page({ project: main.id, season: 1 }, 152).at(-1).state, 'written')
    const restored30 = await save(ep30, handText)
    assert.equal(restored30.revision.number, 5)
    assert.equal(restored30.text, handText)
    const stale2 = await service3.agent.accept({ ...retake1, text: retakeTurn1.body })
    assert.equal(stale2.ok, false)
    assert.equal(stale2.value.code, 'stale_inputs')
    assert.equal((await call({ action: 'read', target: ep152 })).text, original152)

    const retake2 = { ...retake1, operation: randomUUID(), after: retakeTurn1.operation }
    await service3.agent.run(retake2, () => {})
    assert.equal(retakeCalls.length, 2)
    const secondContext = retakeCalls[1].context
    const secondEvidence = secondContext.memory?.sources?.find(row => row.season === 1 && row.episode === 30)
    assert.ok(secondEvidence, 'fresh retake after edit must quote S1E30: ' + JSON.stringify(secondContext.memory))
    assert.equal(secondEvidence.revision, 5)
    assert.match(secondEvidence.text, /表盖内侧刻着「观澜」/)
    assert.doesNotMatch(JSON.stringify(secondContext.memory), /「回澜」/)
    const retakeTurn2 = service3.journal.page({ project: main.id, season: 1 }, 152).at(-1)
    const accepted2 = await service3.agent.accept({ ...retake2, text: retakeTurn2.body })
    assert.equal(accepted2.ok, true)
    assert.equal(accepted2.value.text, head152 + retakeCalls[1].body + tail152)
    assert.equal((await call({ action: 'read', target: ep152 })).text, head152 + retakeCalls[1].body + tail152)
    assert.equal(service3.journal.page({ project: main.id, season: 1 }, 152)[0].body, retakeTurn1.body)
    assert.equal((await call({ action: 'read', target: ep30 })).text, handText)
    assert.equal((await call({ action: 'read', target: target(other.id, 1, 30) })).text, otherText)
    console.log('Journey verified: stale index refreshes after the S1E30 edit, Goal 150 sees and saves the new evidence, and closing plus reopening keeps both revisions and episode 150')
    console.log('Journey verified: the same-title project and earlier three episodes stay out of the new evidence, and a hand edit during Goal 151 wins while its draft remains unsaved')
    console.log('Journey verified: retake quotes S1E30 with adjacent lines, refreshes after the edit, rejects stale and same-text-restored candidates, and keeps the first comparison')
  } finally {
    for (const service of opened.splice(0).reverse()) await service.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 3) throw new Error('长篇样本只接受作品库程序，临时资料只用仓内 tmp。')
  await longStoryJourney(resolve(process.argv[2]))
}
