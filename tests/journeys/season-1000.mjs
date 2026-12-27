import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openShelf } from '../../ops/preview/shelf.mjs'
import { openIndex } from '../../apps/desktop/agent/memory/index.mjs'
import { storyMemory } from '../../apps/desktop/agent/memory/service.mjs'
import { closeOpenedServices, closeSeasonService, contextOf, openSeasonService, runSeasonJourney } from './season-common.mjs'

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

export async function season1000Journey(bin) {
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
  await runSeasonJourney({ prefix: 'season-1000-', label: 'Season 1000', bin, report, run: runSeason1000 })
}

async function runSeason1000(bin, folder, report) {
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
  const opened = []
  const calls = []
  const planId = randomUUID()
  let firstFailure = null
  let requestStarted = 0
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
      calls.push({ season: context.season, episode: context.part, operation: input.operation })
      report.modelStubCalls = calls.length
      assert.equal(context.season, 2)
      assert.equal(context.part, 1)
      const material = JSON.stringify(context.material ?? [])
      for (const word of [oldAnswer, newAnswer, finaleToken, decoyToken]) {
        assert.ok(!material.includes(word), '近况或资料里提前出现了检索答案: ' + word)
      }
      assert.equal(context.current, '')
      const evidence = sources.find(row => row.season === 1 && row.episode === 30)
      assert.ok(evidence, '第二季第一集实际请求缺少第一季第30集证据: ' + JSON.stringify(sources.map(({ season, episode, revision }) => ({ season, episode, revision }))))
      assert.equal(evidence.revision, 2)
      assert.ok(evidence.text.includes(newSentence), '第30集证据没有带回手改后原句: ' + JSON.stringify(evidence))
      assert.ok(!JSON.stringify(context.memory).includes(oldAnswer), '旧事实仍留在第二季第一集现行记忆')
      assert.ok(!raw.includes(oldAnswer), '旧事实进入第二季第一集实际请求')
      assert.ok(!raw.includes(decoyToken), '跨季同号旧稿进入第二季第一集实际请求')
      assert.ok(!raw.includes(finalOpening), '第1000集开场混入，应只带末段原文')
      assert.ok(raw.includes(newSentence), '第二季第一集实际请求未带回第30集手改后原句')
      assert.ok(closing && closing.season === 1 && closing.episode === 1000 && closing.revision === 1,
        '第二季第一集实际请求未接住第一季第1000集终场: ' + JSON.stringify(closing))
      assert.ok(closing.excerpt.includes(finalEnding) && closing.excerpt.includes(finaleToken),
        '终场摘录不是第1000集尾段原文: ' + JSON.stringify(closing))
      assert.ok(!closing.excerpt.includes(finalOpening))
      assert.ok(raw.includes(finalEnding), '第二季第一集实际请求缺少第1000集终场原句')
      for (const word of [oldAnswer, newAnswer, finaleToken, decoyToken]) {
        assert.ok(!last.includes(word), '作者问题或委托里提前出现了答案: ' + word)
      }
      const quoted = new Set([
        ...sources.map(row => `${row.season}:${row.episode}`),
        ...overview.flatMap(group => (group.sample ?? []).map(row => `${row.season}:${row.episode}`)),
        ...(closing ? [`${closing.season}:${closing.episode}`] : []),
      ])
      report.retrieval = {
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
    const service = await openSeasonService({ state, shelf, provider, owner: OWNER, fresh })
    opened.push(service)
    return service
  }

  let failure = null
  try {
    report.phase = 'validate-input'
    const episodes = Array.from({ length: EPISODES }, (_, index) => {
      const episode = EPISODES - index
      return { episode, text: draftOf(episode) }
    })
    const input = new Map(episodes.map(row => [row.episode, row.text]))
    assert.equal(input.size, EPISODES)
    assert.equal(new Set(episodes.map(row => row.text)).size, EPISODES, '原始输入必须是 1,000 集不同的虚构短稿')
    for (const { episode, text } of episodes) {
      assert.ok(typeof text === 'string' && text.trim().length > 0 && !text.includes('\0'), `第${episode}集原始输入为空或含空字符`)
      assert.ok(text.length <= 48_000, `第${episode}集原始输入超过单集 48,000 码元上限`)
    }
    const totalBytes = episodes.reduce((sum, row) => sum + Buffer.byteLength(row.text, 'utf8'), 0)
    assert.ok(totalBytes <= 8 * 1024 * 1024, '原始输入超过整批 8 MiB 上限: ' + totalBytes)
    assert.equal(input.get(30), oldText)
    assert.equal(input.get(1000), finaleText)
    assert.notEqual(input.get(1), finaleText)
    assert.ok(oldText.includes(oldAnswer) && oldText.includes(oldSentence) && !oldText.includes(newAnswer))
    assert.ok(newText.includes(newAnswer) && newText.includes(newSentence) && !newText.includes(oldAnswer))
    const closingPreview = Array.from(finaleText).slice(-1800).join('')
    assert.ok(closingPreview.includes(finalEnding) && closingPreview.includes(finaleToken) && !closingPreview.includes(finalOpening))
    assert.deepEqual(episodes.filter(row => row.text.includes(oldAnswer)).map(row => row.episode), [30], '旧答案只能出现在第30集导入旧稿')
    assert.equal(episodes.some(row => row.text.includes(newAnswer)), false, '导入前不应预先写入手改后的答案')
    assert.deepEqual(episodes.filter(row => row.text.includes(finaleToken)).map(row => row.episode), [1000])
    assert.deepEqual(episodes.filter(row => row.text.includes('铜钮')).map(row => row.episode).sort((a, b) => a - b), [30, 40, 500, 880], '同词干扰未进入原始输入')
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

    report.phase = 'import-drafts'
    const imported = await call({ action: 'import_drafts', title: TITLE, market: 'CN', episodes })
    project = imported.id
    const heads = await call({ action: 'episodes', project })
    assert.equal(heads.length, EPISODES)
    assert.equal(new Set(heads.map(change => change.operation)).size, EPISODES)
    assert.deepEqual(heads.map(change => change.target.episode).sort((a, b) => a - b), range(1, EPISODES))
    for (const change of heads) {
      assert.equal(change.target.project, project)
      assert.equal(change.target.season, 1)
      assert.equal(change.sha256, createHash('sha256').update(input.get(change.target.episode)).digest('hex'))
    }
    const oldOperation = heads.find(change => change.target.episode === 30).operation
    report.imported = heads.length

    report.phase = 'save-cross-season-draft'
    decoyOperation = randomUUID()
    const emptyS2E30 = await call({ action: 'read', target: target(2, 30) })
    assert.equal(emptyS2E30.status, 'empty')
    const decoySaved = await call({ action: 'save', target: target(2, 30), operation: decoyOperation, base: emptyS2E30.revision, text: decoyText })
    assert.equal(decoySaved.revision.number, 1)
    assert.equal(decoySaved.receipt.operation, decoyOperation)

    report.phase = 'confirm-old-index'
    const seeded = openIndex(join(state, 'story-index.sqlite'), shelf)
    try {
      const staleContext = await storyMemory(seeded).context({ project, season: 2, episode: 1, prompt: authorPrompt, recent: '' })
      const staleSources = staleContext?.memory?.sources ?? []
      const staleEvidence = staleSources.find(row => row.season === 1 && row.episode === 30)
      assert.ok(staleEvidence, '磁盘索引确认缺少第30集旧版: ' + JSON.stringify(staleSources.map(({ season, episode, revision }) => ({ season, episode, revision }))))
      assert.equal(staleEvidence.revision, 1)
      assert.ok(staleEvidence.text.includes(oldAnswer), '旧索引第30集缺少旧答案')
      assert.ok(!JSON.stringify(staleContext.memory).includes(newAnswer), '手改前索引不应有改后的答案')
      assert.ok(!JSON.stringify(staleContext.memory).includes(decoyToken), '跨季同号旧稿混入旧索引上下文')
      const staleClosing = staleContext?.memory?.closing
      assert.ok(staleClosing && staleClosing.season === 1 && staleClosing.episode === 1000 && staleClosing.revision === 1)
      assert.ok(staleClosing.excerpt.includes(finalEnding) && !staleClosing.excerpt.includes(finalOpening))
      assert.ok((staleContext.dependencies ?? []).some(dep => dep.target?.project === project && dep.target.season === 1 &&
        dep.target.episode === 1000 && dep.revision?.number === 1 && dep.season_end === true))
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
    assert.equal(edited.text, newText)
    report.edited = { season: 1, episode: 30, revision: edited.revision.number }

    report.phase = 'reopen-and-write-season-2'
    const service = await openService(true)
    assert.equal(service.ledger.balance(OWNER).balance_tokens, 100_000_000)
    const planRequest = { project, season: 2, id: planId, action: 'start', start: 1, end: 1, prompt: authorPrompt }
    requestStarted = Date.now()
    service.goals.execute(planRequest)
    await service.goals.wait()
    report.writeMs = Date.now() - requestStarted
    if (firstFailure) throw firstFailure
    assert.equal(calls.length, 1)
    assert.deepEqual([calls[0].season, calls[0].episode], [2, 1])
    const done = service.goals.execute({ ...planRequest, action: 'status' })
    assert.equal(done.state, 'done', JSON.stringify({ state: done.state, message: done.message, saved: done.saved, cursor: done.cursor, usage: done.usage }))
    assert.deepEqual([done.saved, done.skipped, done.cursor, done.last], [1, 0, 2, 1])
    assert.deepEqual({ ...done.usage }, { tokens: TOKENS, paid: TOKENS, pending: 0 })
    assert.equal(service.ledger.balance(OWNER).balance_tokens, 100_000_000 - TOKENS)
    report.usage = { tokens: done.usage.tokens, paid: done.usage.paid, pending: done.usage.pending }
    const turn = service.journal.page({ project, season: 2 }, 1).at(-1)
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
    await closeSeasonService(opened, service)

    report.phase = 'reopen-verify-and-replay'
    const reopened = await openService(false)
    assert.equal(reopened.ledger.balance(OWNER).balance_tokens, 100_000_000 - TOKENS)
    const callsBeforeReplay = calls.length
    const tokensBeforeReplay = reopened.credits.taskUsage(planId).tokens
    const replayed = reopened.goals.execute(planRequest)
    assert.equal(replayed.state, 'done')
    assert.equal(replayed.saved, 1)
    assert.equal(replayed.usage.tokens, TOKENS)
    assert.equal(calls.length, callsBeforeReplay)
    assert.deepEqual({ ...reopened.credits.taskUsage(planId) }, { tokens: tokensBeforeReplay, paid: TOKENS, pending: 0 })
    assert.equal(reopened.ledger.balance(OWNER).balance_tokens, 100_000_000 - TOKENS)
    assert.deepEqual(reopened.ledger.pending(), [])

    const headsAfter = await call({ action: 'episodes', project })
    assert.equal(headsAfter.length, EPISODES + 2)
    assert.equal(headsAfter.filter(change => change.target.season === 1).length, EPISODES)
    const finalHistory30 = await call({ action: 'history', target: target(1, 30) })
    assert.deepEqual(finalHistory30.map(change => change.operation), [oldOperation, editOperation])
    const finalOld30 = await call({ action: 'lookup', target: target(1, 30), operation: oldOperation })
    assert.deepEqual([finalOld30.text, finalOld30.revision.number], [oldText, 1])
    const finalNew30 = await call({ action: 'lookup', target: target(1, 30), operation: editOperation })
    assert.deepEqual([finalNew30.text, finalNew30.revision.number], [newText, 2])
    const finalS2E30 = await call({ action: 'read', target: target(2, 30) })
    assert.equal(finalS2E30.status, 'saved')
    assert.deepEqual([finalS2E30.revision.number, finalS2E30.text, finalS2E30.receipt.operation], [1, decoyText, decoyOperation])
    const finalS2E1 = await call({ action: 'read', target: target(2, 1) })
    assert.equal(finalS2E1.status, 'saved')
    assert.deepEqual([finalS2E1.revision.number, finalS2E1.text, finalS2E1.receipt.operation], [1, s2Draft, calls[0].operation])

    const pages = await reopened.index.pages(project)
    assert.equal(pages.length, EPISODES + 2)
    const indexed30 = pages.find(row => row.season === 1 && row.episode === 30)
    assert.deepEqual([indexed30.revision, indexed30.operation, indexed30.body], [2, editOperation, newText])
    assert.ok(!pages.some(row => row.body.includes(oldAnswer)), '重开后磁盘索引仍保留旧事实')
    const indexedS2E1 = pages.find(row => row.season === 2 && row.episode === 1)
    assert.deepEqual([indexedS2E1.revision, indexedS2E1.operation, indexedS2E1.body], [1, calls[0].operation, s2Draft])
    await closeSeasonService(opened, reopened)
  } catch (error) {
    failure = error
    throw error
  } finally {
    await closeOpenedServices(opened, failure, 'Season 1000')
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 3) throw new Error('千集散稿续季样本只接受同版作品库程序，临时资料只用仓内 tmp。')
  await season1000Journey(resolve(process.argv[2]))
}
