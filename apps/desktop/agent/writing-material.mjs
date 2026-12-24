import { retained } from './retake.mjs'
import { recentEpisodeStart } from './memory/scope.mjs'
import { parseMap } from '../planning/story-map-core.mjs'
import { episodeWritingPlan } from '../planning/episode-plan-core.mjs'
import { sameTarget, recordedDependencies } from '../planning/author-flow-core.mjs'
import { planReferences as planEntryReferences } from '../planning/impact-core.mjs'

export { sameTarget, recordedDependencies }

const validPurposes = new Set(['characters', 'world', 'outline', 'episode'])
const NEED = Symbol('writing-material-need')

export function manuscript(key, part) {
  if (Number.isSafeInteger(part) && part>0 && part<=4294967295) return { ...key, episode:part }
  if (part === 'world' || part === 'characters') return { project:key.project, document:part }
  if (['inspiration','summary','outline'].includes(part)) return { ...key,document:part }
  throw new RangeError('未指定有效的文稿')
}

export function citesSource(dependencies, source) {
  return Array.isArray(dependencies) && dependencies.some(dep => dep?.target && sameTarget(dep.target, source.target) &&
    Number.isSafeInteger(dep.revision?.number) && dep.revision.number === source.revision?.number)
}

function endsOf(episodes, project) {
  const ends = new Map()
  for (const head of episodes) {
    const one = head?.target
    if (!one || one.project !== project || one.document !== undefined || !Number.isSafeInteger(one.episode)) continue
    if (!ends.has(one.season) || ends.get(one.season) < one.episode) ends.set(one.season, one.episode)
  }
  return ends
}

export function basisCheck({ basis, dependencies, project, snapshot }) {
  if (!Array.isArray(basis)) return { ok: false }
  const added = []
  const upgrades = []
  for (const dep of basis) {
    const { target, revision } = dep ?? {}
    if (!target || target.project !== project || !Number.isSafeInteger(revision?.number)) return { ok: false }
    const known = dependencies.find(item => sameTarget(item.target, target)) ??
      added.find(item => sameTarget(item.target, target))
    let page = known
    if (!page) {
      page = snapshot.pages?.find(entry => sameTarget(entry.target, target))
      if (!page) return { needs: { kind: 'page', target } }
    }
    if (page.revision?.number !== revision.number) return { ok: false }
    if (dep.season_end) {
      if (target.document !== undefined || !Number.isSafeInteger(target.episode) || target.episode < 1) return { ok: false }
      const end = [...dependencies, ...added].find(item => item.season_end && item.target?.project === project &&
        item.target.season === target.season && item.target.document === undefined)
      if (end) {
        if (!sameTarget(end.target, target) || end.revision?.number !== revision.number) return { ok: false }
      } else {
        if (!snapshot || !Object.hasOwn(snapshot, 'episodes')) return { needs: { kind: 'episodes', project } }
        const last = endsOf(snapshot.episodes, project).get(target.season) ?? null
        if (last !== (revision.number === 0 ? null : target.episode)) return { ok: false }
      }
    }
    if (!known) added.push({ target, revision, ...(dep.season_end ? { season_end: true } : {}) })
    else if (dep.season_end && !known.season_end) upgrades.push(known)
  }
  return { ok: true, added, upgrades }
}

function adoptedRequirement(current, history, key, part) {
  const receipt = current.receipt
  if (!receipt || receipt.restored_from != null || !receipt.target) return
  const { project, season, episode } = receipt.target
  if (project !== key.project || season !== key.season || episode !== part) return
  const turn = history.find(t => t.operation === receipt.operation)
  if (!turn || turn.meta?.typed !== true || turn.state !== 'written' || turn.kind !== 'compose') return
  if (turn.target?.project !== key.project || turn.target?.season !== key.season || turn.target?.episode !== part) return
  if (typeof turn.body !== 'string' || turn.body !== current.text) return
  return typeof turn.prompt === 'string' && turn.prompt.trim() ? turn.prompt : undefined
}

function buildPlan(task, snapshot) {
  const { project, season, part, kind, prompt, revision } = task
  const key = { project, season }
  const target = manuscript(key, part)
  const purpose = target.document ?? 'episode'
  if (!validPurposes.has(purpose)) throw new RangeError('请先选好目标稿件')
  const current = snapshot?.current
  if (!current || current.revision?.number !== revision) throw new RangeError('作者已经改动稿纸')
  const pages = Array.isArray(snapshot?.pages) ? snapshot.pages : []
  const memoryState = snapshot?.memory ?? { available: false }
  const memoryAvailable = Boolean(memoryState.available)
  const history = Array.isArray(task.history) ? task.history : []
  const conversation = Array.isArray(task.conversation) ? task.conversation : []

  const requirePage = targetRef => {
    const found = pages.find(entry => entry?.target && sameTarget(entry.target, targetRef))
    if (!found) throw { [NEED]: { kind: 'page', target: targetRef } }
    return found
  }
  const requireRecall = input => {
    if (!memoryAvailable) return undefined
    if (!Object.hasOwn(memoryState, 'result')) throw { [NEED]: { kind: 'recall', input } }
    return memoryState.result
  }

  const cards = []
  const dependencies = []
  const reasons = []
  const addDependency = (dep, reason) => {
    dependencies.push(dep)
    reasons.push({ target: dep.target, revision: dep.revision, reason })
  }
  const addMemoryDependency = dep => {
    const copy = dep && typeof dep === 'object' ? { ...dep } : dep
    addDependency(copy, 'memory-recall')
  }
  const applyBasis = (checked, reason) => {
    for (const dep of checked.added) addDependency(dep, reason)
    for (const dep of checked.upgrades) dep.season_end = true
  }
  const addCard = (name, text, reason, sourceTarget, sourceRevision) => {
    cards.push({ name, text, reason, source: { target: sourceTarget, revision: sourceRevision } })
  }

  const firstRecent = recentEpisodeStart(target.episode)
  let plan = null
  let upstream = []
  let planReferences = []
  if (target.episode && ['compose','preview','review'].includes(kind)) {
    const mapTarget = { project, document: 'map' }
    const mapPage = requirePage(mapTarget)
    let doc
    try { doc = parseMap(mapPage.text, project) } catch {}
    const found = doc ? episodeWritingPlan(doc, season, part) : null
    if (found) {
      addDependency({ target: mapTarget, revision: mapPage.revision }, 'episode-plan')
      planReferences = planEntryReferences(doc, season, part)
      const { upstream: references, ...selected } = found
      upstream = references.filter(source => source.season !== season || source.episode < firstRecent)
      plan = selected
    }
  }

  const summaryTarget = manuscript(key, 'summary')
  const summaryPage = requirePage(summaryTarget)
  const sources = [{ target: summaryTarget, revision: summaryPage.revision, text: summaryPage.text }]
  if (!summaryPage.text) {
    const noteTarget = manuscript(key, 'inspiration')
    const notePage = requirePage(noteTarget)
    sources.push({ target: noteTarget, revision: notePage.revision, text: notePage.text })
  }
  for (const { target: source, revision: sourceRevision, text } of sources) {
    const reason = source.document === 'summary' ? 'season-summary' : 'inspiration-fallback'
    addDependency({ target: source, revision: sourceRevision }, reason)
    if (text) addCard(source.document, text, reason, source, sourceRevision)
  }

  for (const stage of ['world','characters','outline']) {
    if (stage === part) continue
    const stageTarget = manuscript(key, stage)
    const stagePage = requirePage(stageTarget)
    const reason = 'canon:' + stage
    addDependency({ target: stageTarget, revision: stagePage.revision }, reason)
    if (stagePage.text) addCard(stage, stagePage.text, reason, stageTarget, stagePage.revision)
  }
  if (target.episode) {
    for (let number = firstRecent; number < part; number++) {
      const recentTarget = manuscript(key, number)
      const recentPage = requirePage(recentTarget)
      addDependency({ target: recentTarget, revision: recentPage.revision }, 'recent-episode')
      if (recentPage.text) addCard(number, recentPage.text, 'recent-episode', recentTarget, recentPage.revision)
    }
  }
  if (season > 1) {
    const priorTarget = manuscript({ project, season: season - 1 }, 'summary')
    const priorPage = requirePage(priorTarget)
    addDependency({ target: priorTarget, revision: priorPage.revision }, 'prior-season-summary')
    if (priorPage.text) addCard('前季灵感总结', priorPage.text, 'prior-season-summary', priorTarget, priorPage.revision)
  }

  let distant = null
  if (kind !== 'retake') {
    const recallInput = {
      project, season, episode: target.episode, prompt,
      recent: cards.filter(card => Number.isInteger(card.name)).map(card => card.text).join('\n'),
      current: current.text,
      ...(upstream.length ? { upstream } : {}),
      ...(kind === 'review' ? { completeQuotes: true } : {}),
    }
    distant = memoryAvailable ? requireRecall(recallInput) : undefined
  }
  for (const dep of distant?.dependencies ?? []) addMemoryDependency(dep)

  if (upstream.length) {
    let fromText = distant?.fromText ?? []
    if (!memoryAvailable) {
      fromText = []
      for (const source of upstream) {
        const upstreamTarget = manuscript({ project, season: source.season }, source.episode)
        const upstreamPage = requirePage(upstreamTarget)
        if (!upstreamPage.text?.trim()) continue
        addDependency({ target: upstreamTarget, revision: upstreamPage.revision }, 'plan-upstream')
        fromText.push({ ...source, revision: upstreamPage.revision.number, text: upstreamPage.text })
      }
    }
    if (fromText.length) plan = { ...plan, fromText }
  }

  const discussion = []
  if (task.proposal) {
    const source = sources.at(-1)
    if (!source || source.target.document !== 'summary' || !source.text)
      throw new RangeError('请先确认本季总结。')
    const basis = recordedDependencies(key, task.proposal.dependencies)
    if (!Array.isArray(basis) || !citesSource(basis, source))
      throw new RangeError('这次对话的依据已有改动，请重新交代。')
    const checked = basisCheck({ basis, dependencies, project, snapshot })
    if (checked.needs) throw { [NEED]: checked.needs }
    if (!checked.ok) throw new RangeError('这次对话的依据已有改动，请重新交代。')
    applyBasis(checked, 'proposal-basis')
    const chosen = new Set(Array.isArray(task.proposal.meta?.discussion) ? task.proposal.meta.discussion : [])
    for (const turn of conversation) {
      if (chosen.has(turn.operation) && turn.state === 'written' && !turn.meta?.notSent &&
          ['talk','ideas'].includes(turn.kind))
        discussion.push(turn)
    }
  }

  if (kind === 'retake') {
    const sides = retained(current.text, task.cut)
    const kept = [sides.left, sides.right].join('\n').trim()
    const recallInput = {
      project, season, episode: target.episode, prompt,
      recent: '', current: kept, quotesOnly: true,
    }
    const recalled = memoryAvailable ? requireRecall(recallInput) : undefined
    if (recalled) for (const dep of recalled.dependencies) addMemoryDependency(dep)
    return {
      target, base: current.revision, cards, dependencies, reasons,
      plan: null, planReferences, discussion, requirement: undefined,
      recall: recalled, retakeSides: sides,
    }
  }

  if (kind !== 'review' && !task.proposal && !task.range) {
    const eligible = history.filter(turn => turn.kind === 'discuss' && turn.state === 'written' && !turn.meta?.notSent &&
      turn.base?.number === revision && sameTarget(turn.target, target))
    const recent = eligible.slice(-3)
    const inherited = new Map()
    const chain = []
    for (const turn of eligible) {
      const deps = Array.isArray(turn.dependencies) ? turn.dependencies : null
      if (recent.includes(turn) && !Array.isArray(turn.meta?.discussion))
        inherited.set(turn, deps ? [...chain, ...deps] : null)
      if (deps) chain.push(...deps)
    }
    for (const turn of recent) {
      const basis = inherited.has(turn) ? inherited.get(turn) : turn.dependencies
      const checked = basisCheck({ basis, dependencies, project, snapshot })
      if (checked.needs) throw { [NEED]: checked.needs }
      if (!checked.ok) continue
      applyBasis(checked, 'discussion-basis')
      discussion.push(turn)
    }
  }

  const requirement = kind === 'review' ? adoptedRequirement(current, history, key, part) : undefined
  return {
    target, base: current.revision, cards, dependencies, reasons,
    plan, planReferences, discussion, requirement, recall: distant,
  }
}

export function writingMaterialPlan({ task, snapshot }) {
  try {
    return buildPlan(task, snapshot)
  } catch (error) {
    if (error && typeof error === 'object' && NEED in error) return { needs: [error[NEED]] }
    throw error
  }
}