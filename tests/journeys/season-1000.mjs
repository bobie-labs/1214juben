import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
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

const EPISODES = 1000
const USAGE = { input: 40, output: 20 }
const TOKENS = USAGE.input + USAGE.output
const OWNER = 'e'.repeat(64)
const TITLE = '千渡灯谱'
const oldAnswer = '归雁'
const newAnswer = '听潮'
const finaleToken = '亥时'
const decoyToken = '沉钟'
const oldSentence = `铜钮背面刻着潮纹，她念出上面的两个字：「${oldAnswer}」。`
const newSentence = `铜钮背面刻着潮纹，她念出上面的两个字：「${newAnswer}」。`
const oldText = `第30集：阿澜在渡口灯下打开木匣，取出那枚铜钮。\n${oldSentence}`
const newText = `第30集：阿澜在渡口灯下打开木匣，取出那枚铜钮。\n${newSentence}`
const finalOpening = '第1000集：上游闸门刚开，河水漫过石阶，码头还没有一个人。'
const finalEnding = `她把河灯推入水中，灯影里浮出「${finaleToken}」的铜牌，才转身锁上木门。`
const finalFiller = '河面雾气很重，岸边的木桩一节节没进水里。'
const finaleText = `${finalOpening}\n${finalFiller.repeat(100)}\n${finalEnding}`
const authorPrompt = '写第二季第一集：阿澜在渡口灯下擦亮那枚铜钮，想起第一季里铜钮背面刻着两个字。先别写出那两个字，让她的手指停在铜钮边缘，再接住上一季最后一集的结尾。'
const s2Draft = '第2季第1集：天刚亮，阿澜把灯芯拨亮，推开渡口木门。她把昨夜记下的船期折好，放进袖中，朝码头走去。'
const decoyText = `第2季第30集旧稿：阿澜在渡口灯下擦亮铜钮，背面还没有字，只挂着一枚${decoyToken}。`
const distractors = {
  40: '第40集：账房在木箱上钉了一枚铜钮，渡口当天的货单因此多出一行。',
  500: '第500集：孩子们把铜钮当棋子，在石阶上排成整齐的一列。',
  880: '第880集：说书人提起旧匣里的铜钮，说它的背面一直空着，没有字。',
}
const scene = episode => `第${episode}集：摆渡人把第${episode}号木牌挂上渡口，记下当天的潮声。`
const draftOf = episode => episode === 30 ? oldText : episode === 1000 ? finaleText : distractors[episode] ?? scene(episode)
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => from + index)

function contextOf(messages) {
  const text = messages[1].content
  return JSON.parse(text.slice(text.indexOf('\n') + 1))
}

export async function season1000Journey(bin) {
  const folder = createTempDirectory(workspaceRoot, 'season-1000-')
  const report = {
    imported: 0,
    edited: null,
    retrieval: null,
    firstSegmentMs: null,
    writeMs: null,
    modelStubCalls: 0,
    usage: null,
    elapsedMs: null,
    firstDeviation: null,
    phase: 'setup',
  }
  const started = Date.now()
  let failure = null
  try {
    await runSeason1000(bin, folder, report)
    report.phase = 'complete'
    report.elapsedMs = Date.now() - started
    console.log('Season 1000 journey verified: ' + JSON.stringify(report))
  } catch (error) {
    failure = error
    report.elapsedMs = Date.now() - started
    report.firstDeviation = {
      phase: report.phase,
      message: error instanceof Error ? error.message : String(error),
    }
    console.error('Season 1000 journey failed: ' + JSON.stringify(report))
    throw error
  } finally {
    try {
      removeTempDirectory(workspaceRoot, folder)
    } catch (error) {
      if (!failure) throw error
      failure.cleanupError = error
      console.error('Season 1000 cleanup failed: ' + error.message)
    }
  }
}

async function runSeason1000(bin, folder, report) {
  const books = join(folder, '作品')
  const state = join(folder, '资料')
  await mkdir(books)
  await mkdir(state)
  const ledgerFile = join(state, 'gateway.sqlite')
  const journalFile = join(state, 'conversation.sqlite')
  const indexFile = join(state, 'story-index.sqlite')
  const plansFile = join(state, 'writing-plans.sqlite')
  const shelf = await openShelf(bin, books)
  const call = async request => {
    const result = await shelf(request)
    assert.ok(result.ok, `${request.action}: ${JSON.stringify(result.value)}`)
    return result.value
  }
  const opened = []
  const calls = []
  const planId = randomUUID()
  let firstFailure = null
  let requestStarted = 0
  let indexedBeforeWrite = null
  let project
  let decoyOperation
  const target = (season, episode) => ({ project, season, episode })

  async function provider(input, emit) {
    try {
      const context = contextOf(input.messages)
      const raw = JSON.stringify(input.messages)
      const last = input.messages.at(-1)?.content ?? ''
      const sources = context.memory?.sources ?? []
      const overview = context.memory?.overview ?? []
      const closing = context.memory?.closing
      const record = { season: context.season, episode: context.part, operation: input.operation }
      calls.push(record)
      report.modelStubCalls = calls.length
      assert.equal(context.season, 2)
      assert.equal(context.part, 1)
      assert.equal(context.title, TITLE)
      assert.equal(context.market, 'CN')
      const material = JSON.stringify(context.material ?? [])
      for (const word of [oldAnswer, newAnswer, finaleToken, decoyToken]) {
        assert.ok(!material.includes(word), '近况或资料里提前出现了检索答案: ' + word)
      }
      assert.equal(context.current, '')
      const sourceMap = sources.map(({ season, episode, revision }) => ({ season, episode, revision }))
      const evidence = sources.find(row => row.season === 1 && row.episode === 30)
      assert.ok(evidence, '第二季第一集实际请求缺少第一季第30集证据: ' + JSON.stringify(sourceMap))
      assert.equal(evidence.revision, 2)
      assert.ok(evidence.text.includes(newAnswer), '第30集证据不是手改后的版本: ' + JSON.stringify(evidence))
      assert.ok(evidence.text.includes(newSentence), '第30集证据没有带回改后原句: ' + JSON.stringify(evidence))
      assert.ok(!evidence.text.includes(oldAnswer), '第30集证据混入旧事实')
      assert.equal(sources[0]?.season, 1)
      assert.equal(sources[0]?.episode, 30)
      assert.equal(sources[0]?.revision, 2)
      assert.ok(sources.every(row => row.season === 1), '现行证据混入其他季: ' + JSON.stringify(sourceMap))
      assert.deepEqual(
        sources.filter(row => row.season === 1 && row.episode !== 30).map(row => row.episode).sort((a, b) => a - b),
        Object.keys(distractors).map(Number).sort((a, b) => a - b),
        '同词干扰未按预期参与检索: ' + JSON.stringify(sourceMap),
      )
      assert.ok(!JSON.stringify(sources).includes(oldAnswer), '第30集旧事实仍留在现行证据')
      assert.equal(sources.filter(row => JSON.stringify(row).includes(newAnswer)).length, 1)
      assert.ok(!JSON.stringify(context.memory).includes(oldAnswer), '旧事实仍留在第二季第一集现行记忆')
      assert.ok(!JSON.stringify(context.memory).includes(decoyToken), '第二季同号旧稿混入现行记忆')
      assert.ok(!raw.includes(oldAnswer), '旧事实进入第二季第一集实际请求')
      assert.ok(!raw.includes(oldSentence), '第30集旧版原句进入第二季第一集实际请求')
      assert.ok(!raw.includes(decoyToken), '跨季同号旧稿进入第二季第一集实际请求')
      assert.ok(!raw.includes(finalOpening), '第1000集开场混入，应只带末段原文')
      assert.ok(raw.includes(newAnswer), '第二季第一集实际请求未带回第30集改后答案')
      assert.ok(raw.includes(newSentence), '第二季第一集实际请求未带回第30集手改后原句')
      assert.ok(closing && closing.season === 1 && closing.episode === 1000 && closing.revision === 1,
        '第二季第一集实际请求未接住第一季第1000集终场: ' + JSON.stringify(closing))
      assert.equal(closing.partial, true)
      assert.ok(closing.excerpt.includes(finalEnding) && closing.excerpt.includes(finaleToken),
        '终场摘录不是第1000集尾段原文: ' + JSON.stringify(closing))
      assert.ok(!closing.excerpt.includes(finalOpening))
      assert.ok(raw.includes(finalEnding), '第二季第一集实际请求缺少第1000集终场原句')
      for (const word of [oldAnswer, newAnswer, finaleToken, decoyToken]) {
        assert.ok(!last.includes(word), '作者问题或委托里提前出现了答案: ' + word)
      }
      assert.ok(last.includes(authorPrompt), '实际请求没有带上作者委托')
      const quoted = new Set([
        ...sources.map(row => `${row.season}:${row.episode}`),
        ...overview.flatMap(group => (group.sample ?? []).map(row => `${row.season}:${row.episode}`)),
        ...(closing ? [`${closing.season}:${closing.episode}`] : []),
      ])
      report.retrieval = {
        indexedPages: indexedBeforeWrite,
        sources: sources.length,
        overview: overview.length,
        omitted: context.memory?.omitted ?? 0,
        quoted: quoted.size,
        memoryChars: JSON.stringify(context.memory ?? {}).length,
        contextChars: input.messages[1].content.length,
      }
      emit(s2Draft.slice(0, 16))
      report.firstSegmentMs = Date.now() - requestStarted
      emit(s2Draft.slice(16))
      return { status: 'written', usage: { ...USAGE }, reported: 'season-1000-fixture' }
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
    report.phase = 'validate-input'
    const episodes = Array.from({ length: EPISODES }, (_, index) => {
      const episode = EPISODES - index
      return { episode, text: draftOf(episode) }
    })
    const input = new Map(episodes.map(row => [row.episode, row.text]))
    assert.deepEqual(episodes.map(row => row.episode).sort((a, b) => a - b), range(1, EPISODES))
    assert.equal(new Set(episodes.map(row => row.text)).size, EPISODES, '原始输入必须是 1,000 集不同的虚构短稿')
    for (const { episode, text } of episodes) {
      assert.ok(typeof text === 'string' && text.trim().length > 0 && !text.includes('\0'), `第${episode}集原始输入为空或含空字符`)
      assert.ok(text.length <= 48_000, `第${episode}集原始输入超过单集 48,000 码元上限`)
    }
    const totalBytes = episodes.reduce((sum, row) => sum + Buffer.byteLength(row.text, 'utf8'), 0)
    assert.ok(totalBytes <= 8 * 1024 * 1024, '原始输入超过整批 8 MiB 上限: ' + totalBytes)
    assert.equal(input.get(30), oldText)
    assert.ok(oldText.includes(oldAnswer) && oldText.includes(oldSentence) && !oldText.includes(newAnswer))
    assert.ok(newText.includes(newAnswer) && newText.includes(newSentence) && !newText.includes(oldAnswer))
    assert.equal(input.get(1000), finaleText)
    assert.notEqual(input.get(1), finaleText)
    assert.ok(finaleText.startsWith(finalOpening) && finaleText.endsWith(finalEnding))
    const closingPreview = Array.from(finaleText).slice(-1800).join('')
    assert.ok(closingPreview.endsWith(finalEnding) && closingPreview.includes(finaleToken))
    assert.ok(!closingPreview.includes(finalOpening), '第1000集开场与终场未区分')
    assert.deepEqual(episodes.filter(row => row.text.includes(oldAnswer)).map(row => row.episode), [30], '旧答案只能出现在第30集导入旧稿')
    assert.equal(episodes.filter(row => row.text.includes(newAnswer)).length, 0, '导入前不应预先写入手改后的答案')
    assert.deepEqual(episodes.filter(row => row.text.includes(finaleToken)).map(row => row.episode), [1000])
    assert.deepEqual(episodes.filter(row => row.text.includes('铜钮')).map(row => row.episode).sort((a, b) => a - b), [30, 40, 500, 880])
    assert.equal(Object.keys(distractors).length, 3)
    for (const [episode, text] of Object.entries(distractors)) {
      assert.ok(text.includes('铜钮') && !text.includes(oldAnswer) && !text.includes(newAnswer) &&
        !text.includes(finaleToken) && !text.includes(decoyToken), `第${episode}集同词干扰不合格`)
    }
    assert.ok(decoyText.includes('阿澜') && decoyText.includes('铜钮') && decoyText.includes(decoyToken))
    assert.ok(!decoyText.includes(oldAnswer) && !decoyText.includes(newAnswer) && !decoyText.includes(finaleToken))
    for (const text of [authorPrompt, s2Draft]) {
      for (const word of [oldAnswer, newAnswer, finaleToken, decoyToken]) {
        assert.ok(!text.includes(word), '作者问题、近况或固定回复里提前写入了检索答案: ' + word)
      }
      for (const forbidden of [oldSentence, newSentence, finalEnding, oldText, newText, finaleText]) {
        assert.ok(!text.includes(forbidden), '作者问题或固定回复提前带入了待检索原文')
      }
      assert.ok(text.trim().length > 0)
    }
    assert.ok(authorPrompt.length <= 8000 && s2Draft.length <= 48_000)
    assert.ok(!authorPrompt.includes('潮纹') && !s2Draft.includes('潮纹'))

    report.phase = 'import-drafts'
    const imported = await call({ action: 'import_drafts', title: TITLE, market: 'CN', episodes })
    assert.equal(imported.title, TITLE)
    assert.equal(imported.market, 'CN')
    assert.match(imported.id, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/)
    project = imported.id
    const listed = await call({ action: 'list' })
    assert.deepEqual(listed.map(book => book.id), [project])
    const heads = await call({ action: 'episodes', project })
    assert.equal(heads.length, EPISODES)
    assert.equal(new Set(heads.map(change => change.operation)).size, EPISODES)
    assert.equal(new Set(heads.map(change => change.sha256)).size, EPISODES)
    assert.equal(heads.filter(change => !change.target || change.target.season !== 1 || change.target.episode === undefined).length, 0)
    for (const change of heads) {
      assert.equal(change.target.project, project)
      assert.equal(change.target.season, 1)
      assert.equal(change.base, 0)
      assert.equal(change.restored_from, null)
      assert.equal(change.sha256, createHash('sha256').update(input.get(change.target.episode)).digest('hex'))
    }
    assert.deepEqual(heads.map(change => change.target.episode).sort((a, b) => a - b), range(1, EPISODES))
    const importByEpisode = new Map(heads.map(change => [change.target.episode, change.operation]))
    const oldOperation = importByEpisode.get(30)
    const imported30 = await call({ action: 'read', target: target(1, 30) })
    assert.equal(imported30.status, 'saved')
    assert.equal(imported30.revision.number, 1)
    assert.equal(imported30.text, oldText)
    assert.equal(imported30.receipt.operation, oldOperation)
    assert.equal(imported30.receipt.base, 0)
    report.imported = heads.length

    report.phase = 'save-cross-season-draft'
    decoyOperation = randomUUID()
    const emptyS2E30 = await call({ action: 'read', target: target(2, 30) })
    assert.equal(emptyS2E30.status, 'empty')
    assert.equal(emptyS2E30.revision.number, 0)
    const decoySaved = await call({ action: 'save', target: target(2, 30), operation: decoyOperation, base: emptyS2E30.revision, text: decoyText })
    assert.equal(decoySaved.revision.number, 1)
    assert.equal(decoySaved.receipt.operation, decoyOperation)
    assert.equal(decoySaved.text, decoyText)
    assert.equal((await call({ action: 'read', target: target(1, 30) })).text, oldText)

    report.phase = 'confirm-old-index'
    const seeded = openIndex(indexFile, shelf)
    try {
      const indexed = await seeded.pages(project)
      assert.equal(indexed.length, EPISODES + 1)
      const oldRow = indexed.find(row => row.season === 1 && row.episode === 30)
      assert.ok(oldRow)
      assert.equal(oldRow.revision, 1)
      assert.equal(oldRow.operation, oldOperation)
      assert.equal(oldRow.body, oldText)
      const decoyRow = indexed.find(row => row.season === 2 && row.episode === 30)
      assert.ok(decoyRow)
      assert.equal(decoyRow.revision, 1)
      assert.equal(decoyRow.operation, decoyOperation)
      assert.equal(decoyRow.body, decoyText)
      const staleContext = await storyMemory(seeded).context({ project, season: 2, episode: 1, prompt: authorPrompt, recent: '' })
      const staleSources = staleContext?.memory?.sources ?? []
      const staleEvidence = staleSources.find(row => row.season === 1 && row.episode === 30)
      assert.ok(staleEvidence, '磁盘索引确认缺少第30集旧版: ' + JSON.stringify(staleSources.map(({ season, episode, revision }) => ({ season, episode, revision }))))
      assert.equal(staleEvidence.revision, 1)
      assert.ok(staleEvidence.text.includes(oldAnswer) && staleEvidence.text.includes(oldSentence))
      assert.ok(!JSON.stringify(staleContext.memory).includes(newAnswer), '手改前索引不应有改后的答案')
      assert.ok(!JSON.stringify(staleContext.memory).includes(decoyToken), '跨季同号旧稿混入旧索引上下文')
      assert.equal(staleSources[0]?.season, 1)
      assert.equal(staleSources[0]?.episode, 30)
      assert.equal(staleSources[0]?.revision, 1)
      const staleClosing = staleContext?.memory?.closing
      assert.ok(staleClosing && staleClosing.season === 1 && staleClosing.episode === 1000 && staleClosing.revision === 1)
      assert.ok(staleClosing.excerpt.includes(finalEnding) && staleClosing.excerpt.includes(finaleToken))
      assert.equal(staleClosing.partial, true)
      assert.ok(!staleClosing.excerpt.includes(finalOpening))
      const staleDeps = staleContext.dependencies ?? []
      assert.ok(staleDeps.some(dep => dep.target?.project === project && dep.target.season === 1 &&
        dep.target.episode === 1000 && dep.revision?.number === 1 && dep.season_end === true))
      assert.ok(!staleDeps.some(dep => dep.target?.season === 2 && dep.target?.episode === 30))
    } finally {
      seeded.close()
    }

    report.phase = 'edit-episode-30'
    const beforeEdit = await call({ action: 'read', target: target(1, 30) })
    assert.equal(beforeEdit.status, 'saved')
    assert.equal(beforeEdit.revision.number, 1)
    assert.equal(beforeEdit.text, oldText)
    assert.equal(beforeEdit.receipt.operation, oldOperation)
    const editOperation = randomUUID()
    const edited = await call({ action: 'save', target: target(1, 30), operation: editOperation, base: beforeEdit.revision, text: newText })
    assert.equal(edited.revision.number, 2)
    assert.equal(edited.receipt.operation, editOperation)
    assert.equal(edited.text, newText)
    const history30 = await call({ action: 'history', target: target(1, 30) })
    assert.deepEqual(history30.map(change => change.operation), [oldOperation, editOperation])
    const oldLookup = await call({ action: 'lookup', target: target(1, 30), operation: oldOperation })
    assert.equal(oldLookup.revision.number, 1)
    assert.equal(oldLookup.text, oldText)
    const newLookup = await call({ action: 'lookup', target: target(1, 30), operation: editOperation })
    assert.equal(newLookup.revision.number, 2)
    assert.equal(newLookup.text, newText)
    const untouchedDecoy = await call({ action: 'read', target: target(2, 30) })
    assert.equal(untouchedDecoy.revision.number, 1)
    assert.equal(untouchedDecoy.text, decoyText)
    assert.equal(untouchedDecoy.receipt.operation, decoyOperation)
    report.edited = { season: 1, episode: 30, revision: edited.revision.number }

    report.phase = 'refresh-index-after-edit'
    const service1 = await openService(true)
    assert.equal(service1.credits.balance().balance, 200_000_000)
    assert.equal(calls.length, 0)
    const refreshed = await service1.index.pages(project)
    assert.equal(refreshed.length, EPISODES + 1)
    const refreshed30 = refreshed.find(row => row.season === 1 && row.episode === 30)
    assert.ok(refreshed30)
    assert.equal(refreshed30.revision, 2)
    assert.equal(refreshed30.operation, editOperation)
    assert.equal(refreshed30.body, newText)
    assert.ok(!refreshed.some(row => row.body.includes(oldAnswer)), '手改后磁盘索引仍保留旧事实')
    assert.ok(!refreshed.some(row => row.season === 1 && row.episode === 30 && row.revision === 1))
    const refreshedDecoy = refreshed.find(row => row.season === 2 && row.episode === 30)
    assert.equal(refreshedDecoy.revision, 1)
    assert.equal(refreshedDecoy.operation, decoyOperation)
    assert.equal(refreshedDecoy.body, decoyText)
    indexedBeforeWrite = refreshed.length
    await closeService(service1)

    report.phase = 'reopen-and-write-season-2'
    const service2 = await openService(false)
    assert.equal(service2.credits.balance().balance, 200_000_000)
    const planRequest = { project, season: 2, id: planId, action: 'start', start: 1, end: 1, prompt: authorPrompt }
    requestStarted = Date.now()
    service2.goals.execute(planRequest)
    await service2.goals.wait()
    report.writeMs = Date.now() - requestStarted
    if (firstFailure) throw firstFailure
    assert.equal(calls.length, 1)
    assert.deepEqual([calls[0].season, calls[0].episode], [2, 1])
    const done = service2.goals.execute({ ...planRequest, action: 'status' })
    assert.equal(done.state, 'done', JSON.stringify({ state: done.state, message: done.message, saved: done.saved, cursor: done.cursor, phase: done.phase, usage: done.usage }))
    assert.equal(done.id, planId)
    assert.deepEqual([done.saved, done.skipped, done.cursor, done.last, done.phase], [1, 0, 2, 1, 'write'])
    assert.deepEqual({ ...done.usage }, { tokens: TOKENS, paid: TOKENS, pending: 0 })
    assert.equal(service2.credits.balance().balance, 200_000_000 - TOKENS)
    report.usage = { tokens: done.usage.tokens, paid: done.usage.paid, pending: done.usage.pending }
    const turn = service2.journal.page({ project, season: 2 }, 1).at(-1)
    assert.equal(turn.state, 'written')
    assert.equal(turn.body, s2Draft)
    assert.equal(turn.operation, calls[0].operation)
    assert.ok(turn.dependencies.some(dep => dep.target?.project === project && dep.target.season === 1 &&
      dep.target.episode === 30 && dep.revision?.number === 2))
    assert.ok(turn.dependencies.some(dep => dep.target?.project === project && dep.target.season === 1 &&
      dep.target.episode === 1000 && dep.revision?.number === 1 && dep.season_end === true))
    const savedS2E1 = await call({ action: 'read', target: target(2, 1) })
    assert.equal(savedS2E1.status, 'saved')
    assert.equal(savedS2E1.revision.number, 1)
    assert.equal(savedS2E1.text, s2Draft)
    assert.equal(savedS2E1.receipt.operation, turn.operation)
    await closeService(service2)

    report.phase = 'reopen-verify-and-replay'
    const service3 = await openService(false)
    assert.equal(service3.credits.balance().balance, 200_000_000 - TOKENS)
    const callsBeforeReplay = calls.length
    const tokensBeforeReplay = service3.credits.taskUsage(planId).tokens
    const replayed = service3.goals.execute(planRequest)
    assert.equal(replayed.state, 'done')
    assert.equal(replayed.id, planId)
    assert.equal(replayed.saved, 1)
    assert.equal(replayed.usage.tokens, TOKENS)
    assert.equal(calls.length, callsBeforeReplay)
    assert.deepEqual({ ...service3.credits.taskUsage(planId) }, { tokens: tokensBeforeReplay, paid: TOKENS, pending: 0 })
    assert.equal(service3.credits.balance().balance, 200_000_000 - TOKENS)
    assert.deepEqual(service3.ledger.pending(), [])

    const headsAfter = await call({ action: 'episodes', project })
    assert.equal(headsAfter.length, EPISODES + 2)
    const byTarget = new Map(headsAfter.map(change => [`${change.target.season}:${change.target.episode}`, change]))
    assert.equal(byTarget.size, EPISODES + 2)
    for (let episode = 1; episode <= EPISODES; episode++) assert.ok(byTarget.has(`1:${episode}`), `缺少第一季第${episode}集`)
    assert.ok(byTarget.has('2:1') && byTarget.has('2:30'))
    assert.equal(new Set(headsAfter.map(change => change.operation)).size, EPISODES + 2)
    assert.equal(byTarget.get('1:30').operation, editOperation)
    assert.equal(byTarget.get('2:1').operation, calls[0].operation)
    assert.equal(byTarget.get('2:30').operation, decoyOperation)
    const finalHistory30 = await call({ action: 'history', target: target(1, 30) })
    assert.deepEqual(finalHistory30.map(change => change.operation), [oldOperation, editOperation])
    const finalOld30 = await call({ action: 'lookup', target: target(1, 30), operation: oldOperation })
    assert.deepEqual([finalOld30.text, finalOld30.revision.number], [oldText, 1])
    const finalNew30 = await call({ action: 'lookup', target: target(1, 30), operation: editOperation })
    assert.deepEqual([finalNew30.text, finalNew30.revision.number], [newText, 2])
    const finalS2E30 = await call({ action: 'read', target: target(2, 30) })
    assert.equal(finalS2E30.status, 'saved')
    assert.equal(finalS2E30.revision.number, 1)
    assert.equal(finalS2E30.text, decoyText)
    assert.equal(finalS2E30.receipt.operation, decoyOperation)
    assert.equal((await call({ action: 'history', target: target(2, 30) })).length, 1)
    assert.equal((await call({ action: 'read', target: target(1, 1) })).text, draftOf(1))
    assert.equal((await call({ action: 'read', target: target(1, 1000) })).text, finaleText)
    const finalS2E1 = await call({ action: 'read', target: target(2, 1) })
    assert.equal(finalS2E1.status, 'saved')
    assert.equal(finalS2E1.revision.number, 1)
    assert.equal(finalS2E1.text, s2Draft)
    assert.equal(finalS2E1.receipt.operation, calls[0].operation)

    const pages = await service3.index.pages(project)
    assert.equal(pages.length, EPISODES + 2)
    const indexed30 = pages.find(row => row.season === 1 && row.episode === 30)
    assert.equal(indexed30.revision, 2)
    assert.equal(indexed30.operation, editOperation)
    assert.equal(indexed30.body, newText)
    assert.ok(!pages.some(row => row.body.includes(oldAnswer)), '重开后磁盘索引仍保留旧事实')
    const indexedS2E1 = pages.find(row => row.season === 2 && row.episode === 1)
    assert.equal(indexedS2E1.revision, 1)
    assert.equal(indexedS2E1.operation, calls[0].operation)
    assert.equal(indexedS2E1.body, s2Draft)
    const indexedDecoy = pages.find(row => row.season === 2 && row.episode === 30)
    assert.equal(indexedDecoy.revision, 1)
    assert.equal(indexedDecoy.operation, decoyOperation)
    assert.equal(indexedDecoy.body, decoyText)
    assert.ok(pages.find(row => row.season === 1 && row.episode === 1000).body.includes(finaleToken))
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
        console.error('Season 1000 cleanup failed: ' + cleanupErrors.map(error => error instanceof Error ? error.message : String(error)).join('; '))
      } else {
        throw cleanupErrors[0]
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 3) throw new Error('千集散稿续季样本只接受同版作品库程序，临时资料只用仓内 tmp。')
  await season1000Journey(resolve(process.argv[2]))
}
