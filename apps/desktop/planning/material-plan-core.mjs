// Pure material planning rules for ordinary and delegated writing.
// Planning only: no store, no UI, no model and no prompt assembly.

import { FIELD_DEFS, entryMeaning, parseMap } from './story-map-core.mjs'
import { episodeWritingPlan, episodeFields, episodePlanText, beatFields, BEAT_FIELDS } from './episode-plan-core.mjs'
import { parseArcBody, arcName, arcRangeText, ARC_FIELDS } from './arc-core.mjs'
import { parseStageBody, stageName, stageRangeText, STAGE_FIELDS } from './structure-core.mjs'
import { sameTarget, recordedDependencies } from './author-flow-core.mjs'
import { planReferences as planEntryReferences } from './impact-core.mjs'

export { sameTarget }

const validPurposes = new Set(['characters', 'world', 'outline', 'episode'])
const NEED = Symbol('material-plan-need')

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const positiveInt = value => Number.isSafeInteger(value) && value > 0
const nonEmpty = value => typeof value === 'string' && Boolean(value.trim())
const validPosition = p => isObject(p) && positiveInt(p.season) && positiveInt(p.episode)
const validRange = r => isObject(r) && validPosition(r.start) && validPosition(r.end)
const pointText = p => `第 ${p.season} 季第 ${p.episode} 集`

export function recentEpisodeStart(episode = 1) {
  return Math.max(1, episode - 3)
}

// Offsets address the exact saved UTF-16 string, including original line endings.
export function retained(current,cut) {
  const {start,end}=cut
  const before=current.slice(0,start),middle=current.slice(start,end),after=current.slice(end)
  if (end>current.length || !middle.trim() || !before.isWellFormed() || !after.isWellFormed() ||
    (before.endsWith('\r') && middle.startsWith('\n')) || (middle.endsWith('\r') && after.startsWith('\n')))
    throw new RangeError('请重新选中要另写的完整文字。')
  return {
    left:before+middle.slice(0,middle.length-middle.trimStart().length),
    right:middle.slice(middle.trimEnd().length)+after,
  }
}

export function manuscript(key, part) {
  const formalKey = { project:key.project, season:key.season }
  if (Number.isSafeInteger(part) && part>0 && part<=4294967295) return { ...formalKey, episode:part }
  if (part === 'world' || part === 'characters') return { project:key.project, document:part }
  if (['inspiration','summary','outline'].includes(part)) return { ...formalKey, document:part }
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
    // Empty map text is a legal no-plan path. Non-empty text that does not parse stops assembly.
    let doc = null
    if (!(typeof mapPage.text === 'string' && !mapPage.text.trim())) {
      try { doc = parseMap(mapPage.text, project) }
      catch (error) {
        throw new RangeError('MAP_UNREADABLE: 故事地图页无法解析，已停止装配：' +
          (error?.message ?? String(error)), { cause: error })
      }
    }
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

export function materialPlan({ task, snapshot }) {
  try {
    return buildPlan(task, snapshot)
  } catch (error) {
    if (error && typeof error === 'object' && NEED in error) return { needs: [error[NEED]] }
    throw error
  }
}

export function hasMapEntryMetadata(card) {
  if (card?.kind !== 'map-entry' || !nonEmpty(card.entryId) || !nonEmpty(card.layer) || !nonEmpty(card.entryKind))
    return false
  if (card.layer === 'episode' || card.layer === 'beat') return validPosition(card.position)
  if (card.layer === 'arc' || (card.layer === 'structure' && card.entryKind === 'stage')) return validRange(card.range)
  return true
}

// Single display projection for a pinned map entry: Chinese field labels, explicit scope, no raw JSON body.
export function mapEntryPresentation(entry) {
  const layer = entry.layer, kind = entry.kind
  const pos = entry.position ?? null
  const range = entry.range ?? null
  const rangeText = range ? stageRangeText(range) : ''
  const fieldLabel = FIELD_DEFS.find(def => def.layer === layer && def.kind === kind)?.label
  const lines = []
  let label = fieldLabel ?? kind
  if (layer === 'episode' && kind === 'episode') {
    label = `第 ${pos?.season} 季第 ${pos?.episode} 集集纲（计划）`
    lines.push(episodePlanText(entry))
  } else if (layer === 'beat' && kind === 'beat') {
    label = `第 ${pos?.season} 季第 ${pos?.episode} 集关键场次（计划）`
    const fields = beatFields(entry)
    lines.push(fields
      ? BEAT_FIELDS.filter(def => fields[def.key]?.trim()).map(def => `【${def.label}】${fields[def.key]}`).join('\n')
      : entry.body)
  } else if (layer === 'arc') {
    const fields = parseArcBody(entry.body)
    const head = `【篇章】${arcName(fields ?? {})}（${range ? arcRangeText(range) : '区间待定'}）`
    label = head
    const bodyText = fields
      ? ARC_FIELDS.filter(def => fields[def.key]?.trim()).map(def => `【${def.label}】${fields[def.key]}`).join('\n') || '（空白篇章）'
      : entry.body
    lines.push(head, bodyText)
  } else if (layer === 'structure' && kind === 'stage') {
    const fields = parseStageBody(entry.body)
    label = `阶段·${stageName(fields ?? {})}（${rangeText || '区间待定'}）`
    lines.push(fields
      ? STAGE_FIELDS.filter(def => fields[def.key]?.trim()).map(def => `【${def.label}】${fields[def.key]}`).join('\n') || '（空白阶段）'
      : entry.body)
  } else {
    const scope = pos ? `（${pointText(pos)}）` : rangeText ? `（${rangeText}）` : ''
    label = `【${fieldLabel ?? kind}】${scope}`
    lines.push(entry.body)
  }
  return { label, displayText:lines.filter(Boolean).join('\n') }
}

// Pure normalization of already-verified authorization cards. No page reads and no recall.
// current, plan and commission stay in the caller's contract; normalization only reads the cards and lists.
export function delegatedMaterialPlan({ cards, commission, current, plan, dependencies = [], planReferences = [] }) {
  if (!Array.isArray(cards) || typeof commission !== 'string' || !commission.trim())
    throw new RangeError('DELEGATED_CONTEXT_INVALID')
  const material = cards.map(card => {
    if (card.kind === 'map-entry') {
      if (!hasMapEntryMetadata(card))
        throw new RangeError('MAP_CARD_METADATA_MISSING: 地图条目卡缺少位置 position 或区间 range，拒绝出站')
      const pres = mapEntryPresentation({
        layer:card.layer, kind:card.entryKind, body:card.text,
        position:card.position, range:card.range,
      })
      return {
        name:pres.label, text:pres.displayText,
        layer:card.layer, entryKind:card.entryKind,
        ...(card.position ? { position:card.position } : {}),
        ...(card.range ? { range:card.range,
          rangeText:`第 ${card.range.start.season} 季第 ${card.range.start.episode} 集至第 ${card.range.end.season} 季第 ${card.range.end.episode} 集` } : {}),
        card:{
          kind:'map-entry', entryId:card.entryId, entryRevision:card.entryRevision, quoteHash:card.quoteHash,
          layer:card.layer, entryKind:card.entryKind,
          position:card.position ?? null, range:card.range ?? null,
        },
      }
    }
    const row = {
      name:card.name, text:card.text,
      card:{
        kind:card.kind,
        ...(card.entryId ? { entryId:card.entryId, entryRevision:card.entryRevision, quoteHash:card.quoteHash } : {}),
        ...(card.target ? { target:card.target, revision:card.revision } : {}),
        ...(card.reportId ? { reportId:card.reportId, savedRevision:card.savedRevision ?? null } : {}),
      },
    }
    if (Array.isArray(card.claims) && card.claims.length) row.claims = card.claims
    if (Array.isArray(card.conflicts) && card.conflicts.length) row.conflicts = card.conflicts
    return row
  })
  return { material, dependencies: [...(dependencies ?? [])], planReferences: planReferences ?? [] }
}
