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

const EPISODES = 200
const STOP_AFTER = 100
const USAGE = { input: 40, output: 20 }
const TOKENS = USAGE.input + USAGE.output
const OWNER = 'e'.repeat(64)
const oldAnswer = '归雁'
const newAnswer = '听潮'
const planPrompt = '把第一季从第1集写到第200集。每集只写一个具体动作，为下一集留下一样新东西。第150集，让她从旧木匣里取出那枚铜钮，读出上面刻着的两个字。'
const oldText = '第30集：她把铜钮翻到灯下，用指甲擦去灰，露出刻着的「归雁」。'
const newText = '第30集：她把铜钮翻到灯下，用指甲擦去灰，露出刻着的「听潮」。'
const draft150 = '第150集：她照着铜钮上刻着的「听潮」，把灯芯压低半寸。'
const scene = episode => `第${episode}集：她把写着「${episode}号回执」的纸条叠成小船，推进第${episode}号抽屉。`
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => from + index)

function contextOf(messages) {
  const text = messages[1].content
  return JSON.parse(text.slice(text.indexOf('\n') + 1))
}

export async function season200Journey(bin) {
  const folder = createTempDirectory(workspaceRoot, 'season-200-')
  const report = {
    completed: 0,
    stop: null,
    resume: null,
    modelStubCalls: 0,
    lastEpisode: null,
    usage: null,
    elapsedMs: null,
    firstDeviation: null,
    phase: 'setup',
  }
  const started = Date.now()
  let failure = null
  try {
    await runSeason200(bin, folder, report)
    report.phase = 'complete'
    report.elapsedMs = Date.now() - started
    console.log('Season 200 journey verified: ' + JSON.stringify(report))
  } catch (error) {
    failure = error
    report.elapsedMs = Date.now() - started
    report.firstDeviation = {
      phase: report.phase,
      message: error instanceof Error ? error.message : String(error),
    }
    console.error('Season 200 journey failed: ' + JSON.stringify(report))
    throw error
  } finally {
    try {
      removeTempDirectory(workspaceRoot, folder)
    } catch (error) {
      if (!failure) throw error
      failure.cleanupError = error
      console.error('Season 200 cleanup failed: ' + error.message)
    }
  }
}

async function runSeason200(bin, folder, report) {
  const books = join(folder, '作品')
  const state = join(folder, '资料')
  await mkdir(books)
  await mkdir(state)
  const ledgerFile = join(state, 'gateway.sqlite')
  const journalFile = join(state, 'conversation.sqlite')
  const indexFile = join(state, 'story-index.sqlite')
  const plansFile = join(state, 'writing-plans.sqlite')
  const rawShelf = await openShelf(bin, books)
  const call = async request => {
    const result = await rawShelf(request)
    assert.ok(result.ok, `${request.action}: ${JSON.stringify(result.value)}`)
    return result.value
  }
  const opened = []
  const calls = []
  const planId = randomUUID()
  let currentGoals
  let stopOnSave = null
  let stopResult = null
  let stopError = null
  let firstFailure = null
  let project
  const target = episode => ({ project, season: 1, episode })

  async function shelf(request) {
    const result = await rawShelf(request)
    if (stopOnSave && result.ok && request.action === 'save' &&
        request.target?.project === stopOnSave.project && request.target.season === 1 &&
        request.target.episode === stopOnSave.episode) {
      const trigger = stopOnSave
      stopOnSave = null
      try {
        stopResult = currentGoals.execute({ ...trigger.request, action: 'stop' })
      } catch (error) {
        stopError = error
      }
    }
    return result
  }

  async function provider(input, emit) {
    try {
      const context = contextOf(input.messages)
      const episode = context.part
      const record = { episode, operation: input.operation }
      calls.push(record)
      report.modelStubCalls = calls.length
      report.lastEpisode = episode
      let body
      if (episode === 30) body = oldText
      else if (episode === 100) {
        const raw = JSON.stringify(input.messages)
        const sources = context.memory?.sources ?? []
        const stale = sources.find(row => row.season === 1 && row.episode === 30)
        assert.ok(stale, '写第100集时的实际请求缺少第30集旧版: ' + JSON.stringify(sources))
        assert.equal(stale.revision, 1)
        assert.match(stale.text, /归雁/)
        assert.ok(raw.includes(oldAnswer) && !raw.includes(newAnswer), '写第100集时的实际请求应仍在使用旧版线索')
        body = scene(episode)
      } else if (episode === 150) {
        const raw = JSON.stringify(input.messages)
        const last = input.messages.at(-1)?.content ?? ''
        const sources = context.memory?.sources ?? []
        const evidence = sources.some(row => row.season === 1 && row.episode === 30 &&
          row.revision === 2 && row.text.includes(newAnswer))
        Object.assign(record, { messages: input.messages, raw, evidence })
        assert.equal(evidence, true, '第150集实际请求缺少第30集改后原文: ' + JSON.stringify(sources.map(({ season, episode, revision, text }) => ({ season, episode, revision, text }))))
        assert.ok(!JSON.stringify(context.memory).includes(oldAnswer), '旧句仍留在第150集现行记忆')
        assert.ok(!raw.includes(oldAnswer), '旧句进入第150集实际请求')
        assert.ok(raw.includes(newAnswer), '第150集实际请求未带回改后的答案')
        assert.ok(!last.includes(newAnswer) && !last.includes(oldAnswer), '作者委托里出现了答案')
        body = draft150
      } else body = scene(episode)
      emit(body)
      return { status: 'written', usage: { ...USAGE }, reported: 'season-200-fixture' }
    } catch (error) {
      firstFailure ??= error
      throw error
    }
  }

  async function openService(fresh) {
    const ledger = openLedger(ledgerFile)
    const credits = bindDevice(ledger, OWNER, provider)
    if (fresh) assert.equal(credits.redeem(ledger.issue()).added, 200_000_000)
    const journal = openJournal(journalFile)
    const index = openIndex(indexFile, shelf)
    const memory = storyMemory(index, credits.write)
    const agent = studioAgent({ shelf, journal, write: credits.write, memory })
    const goals = openGoals({ file: plansFile, journal, agent, shelf, credits, memory })
    const service = {
      ledger, credits, journal, index, memory, agent, goals,
      async close() {
        await goals.close()
        journal.close()
        index.close()
        ledger.close()
      },
    }
    currentGoals = goals
    opened.push(service)
    return service
  }

  async function closeService(service) {
    const index = opened.indexOf(service)
    if (index < 0) return
    opened.splice(index, 1)
    await service.close()
  }

  let failure = null
  try {
    report.phase = 'create'
    const created = await call({ action: 'create', title: '潮汐账本长季', market: 'CN' })
    project = created.id
    for (const word of [oldAnswer, newAnswer]) assert.ok(!planPrompt.includes(word), '作者委托不能包含谜底')
    const planRequest = { project, season: 1, id: planId, action: 'start', start: 1, end: EPISODES, prompt: planPrompt }

    report.phase = 'write-to-stop'
    const service1 = await openService(true)
    assert.equal(service1.credits.balance().balance, 200_000_000)
    stopOnSave = { project, episode: STOP_AFTER, request: planRequest }
    service1.goals.execute(planRequest)
    await service1.goals.wait()
    stopOnSave = null
    if (firstFailure) throw firstFailure
    assert.ifError(stopError)
    assert.equal(stopResult?.state, 'stopping')
    const stopped = service1.goals.execute({ ...planRequest, action: 'status' })
    assert.equal(stopped.state, 'paused', JSON.stringify(stopped))
    assert.equal(stopped.id, planId)
    assert.deepEqual([stopped.saved, stopped.cursor, stopped.last, stopped.skipped], [STOP_AFTER, STOP_AFTER + 1, STOP_AFTER, 0])
    assert.equal(calls.length, STOP_AFTER)
    assert.deepEqual(calls.map(row => row.episode), range(1, STOP_AFTER))
    assert.deepEqual({ ...stopped.usage }, { tokens: 6000, paid: 6000, pending: 0 })
    assert.equal(service1.credits.balance().balance, 199_994_000)
    report.completed = stopped.saved
    report.stop = { savedAt: stopped.saved, cursor: stopped.cursor, planId }
    report.usage = { tokens: stopped.usage.tokens, paid: stopped.usage.paid, pending: stopped.usage.pending }
    await closeService(service1)

    report.phase = 'edit-episode-30'
    const beforeEdit = await call({ action: 'read', target: target(30) })
    assert.equal(beforeEdit.status, 'saved')
    assert.equal(beforeEdit.revision.number, 1)
    assert.equal(beforeEdit.text, oldText)
    assert.equal(beforeEdit.receipt.operation, calls.find(row => row.episode === 30).operation)
    const editOperation = randomUUID()
    const edited = await call({ action: 'save', target: target(30), operation: editOperation, base: beforeEdit.revision, text: newText })
    assert.equal(edited.revision.number, 2)
    assert.equal(edited.receipt.operation, editOperation)
    assert.equal(edited.text, newText)

    report.phase = 'reopen-and-resume'
    const service2 = await openService(false)
    assert.equal(service2.credits.balance().balance, 199_994_000)
    const reopened = service2.goals.execute({ ...planRequest, action: 'status' })
    assert.equal(reopened.state, 'paused')
    assert.equal(reopened.id, planId)
    assert.equal(reopened.saved, STOP_AFTER)
    assert.equal(reopened.cursor, STOP_AFTER + 1)
    assert.equal(reopened.usage.tokens, 6000)
    const resumed = service2.goals.execute({ ...planRequest, action: 'resume', version: reopened.version })
    assert.equal(resumed.state, 'running')
    report.resume = { fromEpisode: STOP_AFTER + 1, planId }
    await service2.goals.wait()
    if (firstFailure) throw firstFailure
    const done = service2.goals.execute({ ...planRequest, action: 'status' })
    assert.equal(done.state, 'done', JSON.stringify({ state: done.state, message: done.message, saved: done.saved, cursor: done.cursor, phase: done.phase, usage: done.usage }))
    assert.equal(done.id, planId)
    assert.deepEqual([done.saved, done.skipped, done.cursor, done.last, done.phase], [EPISODES, 0, EPISODES + 1, EPISODES, 'write'])
    assert.equal(calls.length, EPISODES)
    assert.deepEqual(calls.map(row => row.episode), range(1, EPISODES))
    assert.equal(new Set(calls.map(row => row.operation)).size, EPISODES)
    assert.deepEqual({ ...done.usage }, { tokens: 12000, paid: 12000, pending: 0 })
    assert.equal(service2.credits.balance().balance, 199_988_000)
    const turn150 = service2.journal.page({ project, season: 1 }, 150).at(-1)
    assert.equal(turn150.state, 'written')
    assert.equal(turn150.body, draft150)
    assert.equal(turn150.operation, calls.find(row => row.episode === 150).operation)
    assert.ok(turn150.dependencies.some(dep => dep.target?.project === project &&
      dep.target.season === 1 && dep.target.episode === 30 && dep.revision?.number === 2))
    report.completed = done.saved
    report.usage = { tokens: done.usage.tokens, paid: done.usage.paid, pending: done.usage.pending }
    await closeService(service2)

    report.phase = 'reopen-verify-and-replay'
    const service3 = await openService(false)
    assert.equal(service3.credits.balance().balance, 199_988_000)
    const callsBeforeReplay = calls.length
    const tokensBeforeReplay = service3.credits.taskUsage(planId).tokens
    const replayed = service3.goals.execute(planRequest)
    assert.equal(replayed.state, 'done')
    assert.equal(replayed.id, planId)
    assert.equal(replayed.saved, EPISODES)
    assert.equal(replayed.usage.tokens, 12000)
    assert.equal(calls.length, callsBeforeReplay)
    assert.deepEqual({ ...service3.credits.taskUsage(planId) }, { tokens: tokensBeforeReplay, paid: 12000, pending: 0 })
    assert.equal(service3.credits.balance().balance, 199_988_000)
    assert.deepEqual(service3.ledger.pending(), [])

    const heads = await call({ action: 'episodes', project })
    assert.equal(heads.length, EPISODES)
    assert.deepEqual(heads.map(change => change.target.episode).sort((a, b) => a - b), range(1, EPISODES))
    assert.equal(new Set(heads.map(change => change.operation)).size, EPISODES)
    const callOperations = new Map(calls.map(row => [row.episode, row.operation]))
    const operations = new Set()
    for (let episode = 1; episode <= EPISODES; episode++) {
      const page = await call({ action: 'read', target: target(episode) })
      const expected = episode === 30 ? newText : episode === 150 ? draft150 : scene(episode)
      assert.equal(page.status, 'saved', `第${episode}集未保存`)
      assert.equal(page.revision.number, episode === 30 ? 2 : 1, `第${episode}集版本号`)
      assert.equal(page.text, expected, `第${episode}集正文`)
      assert.deepEqual([page.receipt.target.project, page.receipt.target.season, page.receipt.target.episode], [project, 1, episode], `第${episode}集归属`)
      assert.equal(page.receipt.operation, episode === 30 ? editOperation : callOperations.get(episode), `第${episode}集操作号`)
      assert.equal(operations.has(page.receipt.operation), false, `第${episode}集操作号重复`)
      operations.add(page.receipt.operation)
    }
    assert.equal(operations.size, EPISODES)
    const history = await call({ action: 'history', target: target(30) })
    assert.deepEqual(history.map(change => change.operation), [callOperations.get(30), editOperation])
    const oldLookup = await call({ action: 'lookup', target: target(30), operation: callOperations.get(30) })
    assert.deepEqual([oldLookup.text, oldLookup.revision.number], [oldText, 1])
    const newLookup = await call({ action: 'lookup', target: target(30), operation: editOperation })
    assert.deepEqual([newLookup.text, newLookup.revision.number], [newText, 2])
    assert.equal(calls.length, EPISODES)
    assert.equal(service3.credits.balance().balance, 199_988_000)
    await closeService(service3)
  } catch (error) {
    failure = error
    throw error
  } finally {
    const cleanupErrors = []
    for (const service of opened.splice(0).reverse()) {
      try { await service.close() } catch (error) { cleanupErrors.push(error) }
    }
    if (cleanupErrors.length) {
      if (failure) {
        failure.cleanupErrors = cleanupErrors
        console.error('Season 200 cleanup failed: ' + cleanupErrors.map(error => error instanceof Error ? error.message : String(error)).join('; '))
      } else {
        throw cleanupErrors[0]
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 3) throw new Error('200 集长篇样本只接受同版作品库程序，临时资料只用仓内 tmp。')
  await season200Journey(resolve(process.argv[2]))
}
