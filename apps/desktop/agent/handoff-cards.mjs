// Pure card and plan selection rules for delegated handoffs.
// Live pages/entries are resolved by the storage adapter and passed in; no Shelf/journal/session I/O.

import { entryMeaning } from '../planning/story-map-core.mjs'
import { episodeFields } from '../planning/episode-plan-core.mjs'
import { parseArcBody } from '../planning/arc-core.mjs'
import {
  HANDOFF_DOCUMENT, hashText, isObject, positiveInt, nonEmpty,
  sameTarget, sameRevision, validTarget, ok, fail,
} from './handoff-rules.mjs'

export function checkCardRef(ref, project) {
  if (!isObject(ref)) return fail('INVALID_CARD_REF')
  if (ref.kind === 'page') {
    if (!validTarget(ref.target, project) || ref.target.document === HANDOFF_DOCUMENT)
      return fail('CARD_TARGET_FORBIDDEN', '页卡 target 不属于本作品或不许引用交接记录页')
    if (!isObject(ref.revision) || !positiveInt(ref.revision.number) ||
        ref.revision.project !== project)
      return fail('INVALID_CARD_REVISION', '页卡必须钉住已保存的 revision')
    return ok({
      kind:'page', target:{ ...ref.target }, revision:{ ...ref.revision },
      ...(nonEmpty(ref.name) || typeof ref.name === 'number' ? { name:ref.name } : {}),
    })
  }
  if (ref.kind === 'map-entry') {
    if (!nonEmpty(ref.entryId)) return fail('INVALID_CARD_REF', '地图条目卡缺 entryId')
    if (ref.entry !== undefined && ref.entry !== ref.entryId) return fail('ENTRY_MISMATCH', 'entry 与 entryId 不一致')
    if (ref.target !== undefined && (!isObject(ref.target) || ref.target.project !== project || ref.target.document !== 'map'))
      return fail('CARD_TARGET_FORBIDDEN', '地图条目卡 target 不属于本作品 map')
    if (!positiveInt(ref.entryRevision)) return fail('INVALID_CARD_REVISION', '地图条目卡缺 entryRevision')
    if (typeof ref.quoteHash !== 'string' || !/^[a-f0-9]{64}$/.test(ref.quoteHash))
      return fail('INVALID_QUOTE_HASH', '地图条目卡缺有效 quoteHash')
    return ok({ kind:'map-entry', entryId:ref.entryId, entryRevision:ref.entryRevision, quoteHash:ref.quoteHash })
  }
  return fail('INVALID_CARD_REF')
}

// live for a page ref: { page }. live for a map-entry ref: { entry, mapPage }.
export function checkPinnedCard(ref, project, live) {
  const checked = checkCardRef(ref, project)
  if (!checked.ok) return checked
  const normalized = checked.value
  if (normalized.kind === 'page') {
    const page = live?.page
    if (!page || page.status !== 'saved') return fail('CARD_NOT_SAVED', '授权页卡尚未正式保存')
    if (!sameRevision(page.revision, normalized.revision))
      return fail('CARD_REVISION_STALE', `页卡当前 revision=${page.revision?.number}，钉住=${normalized.revision.number}`)
    const target = normalized.target
    const name = normalized.name ?? (target.episode !== undefined ? target.episode : target.document)
    return ok({
      card:{ kind:'page', name, text:page.text, target:{ ...target }, revision:{ ...page.revision } },
      dependency:{ target:{ ...target }, revision:{ ...page.revision } },
    })
  }
  const entry = live?.entry
  const mapPage = live?.mapPage
  if (!mapPage?.revision) return fail('CARD_MAP_UNREADABLE', '故事地图页不可读')
  if (!entry) return fail('CARD_ENTRY_MISSING', `地图条目 ${normalized.entryId} 不存在`)
  if (entry.revision !== normalized.entryRevision || hashText(entry.body) !== normalized.quoteHash)
    return fail('CARD_ENTRY_REVISION_STALE',
      `地图条目 ${normalized.entryId} 已改版（当前 rev=${entry.revision}）`)
  const entryName = entry.layer === 'arc' ? 'arc-card' : entry.kind
  return ok({
    card:{
      kind:'map-entry', entryId:entry.id, entryRevision:entry.revision, quoteHash:hashText(entry.body),
      name:entryName, text:entry.body, layer:entry.layer, entryKind:entry.kind,
      position:entry.position ?? null, range:entry.range ?? null,
      target:{ project, document:'map' }, revision:{ ...mapPage.revision },
    },
    // Page-level map dependency: Rust check_inputs guards map page atomically under lock.
    // Known boundary: an unrelated map entry change advances map page revision and conservatively stales this draft.
    dependency:{ target:{ project, document:'map' }, revision:{ ...mapPage.revision } },
    mapEntry:entry,
  })
}

export function mapEntryCardRef(entry) {
  return { kind:'map-entry', entryId:entry.id, entryRevision:entry.revision, quoteHash:hashText(entry.body) }
}

export function candidateMissingCardRef(input, request) {
  return input.cardRef ?? (input.approvedEntryId
    ? { kind:'map-entry', entryId:input.approvedEntryId }
    : (request.target ? { kind:'page', target:request.target } : null))
}

// Resolve the owning arc entry id from a parsed map document (pure data in, no map file read).
export function resolveEntryArcId(doc, entryId) {
  const entry = doc.entries.find(e => e.id === entryId)
  if (!entry) return fail('CARD_ENTRY_MISSING')
  let targetArcId = null
  if (entry.layer === 'arc') targetArcId = entry.id
  else if (entry.parent) {
    let parent = doc.entries.find(e => e.id === entry.parent)
    while (parent) {
      if (parent.layer === 'arc') { targetArcId = parent.id; break }
      parent = doc.entries.find(e => e.id === parent.parent)
    }
  }
  return ok(targetArcId)
}

// Assemble cards, page-level dependencies and planReferences from already-checked live cards.
export function collectCardMaterials(resolvedValues, { project, season }) {
  const cards = []
  const dependencies = []
  const planReferences = []
  const seenDep = new Set()
  for (const { card, dependency, mapEntry } of resolvedValues) {
    cards.push(card)
    if (dependency) {
      const depKey = JSON.stringify([
        dependency.target.project, dependency.target.season ?? null,
        dependency.target.episode ?? null, dependency.target.document ?? null,
      ])
      if (!seenDep.has(depKey)) { seenDep.add(depKey); dependencies.push(dependency) }
    }
    if (mapEntry) {
      const refObj = buildPlanReference(project, season, mapEntry)
      if (!planReferences.some(r => r.target.entry === refObj.target.entry)) planReferences.push(refObj)
    }
  }
  return { cards, dependencies, planReferences }
}

export function formalResultCard(report) {
  return {
    kind:'formal-result', name:'已发生结果（上级已核验回报）',
    text:report.kind === 'coordination' ? report.conflicts.join('\n') : report.happened.join('\n'),
    reportId:report.reportId, sourceHandoffId:report.handoffId, sourceHandoffRevision:report.handoffRevision,
    textOrigin:report.textOrigin, receiptOperation:report.receiptOperation ?? null,
  }
}

// Build the writing plan ONLY from cards explicitly pinned on this handoff.
export function delegatedPlanFromCards({ cards, handoff, season, part }) {
  const mapCards = cards.filter(card => card.kind === 'map-entry')
  const epCard = mapCards.find(card => card.layer === 'episode' && card.entryKind === 'episode' &&
    card.position?.season === season && card.position?.episode === part)
  if (!epCard) return null
  const fields = episodeFields({ body:epCard.text })
  const plan = {
    status:'planned', season, episode:part, entryRevision:epCard.entryRevision,
    premise:[], endpoint:null,
    episode:fields?.blank ? null : fields,
    scenes:[],
  }
  if (handoff.arcId) {
    const arcCard = mapCards.find(card => card.layer === 'arc' && card.entryId === handoff.arcId)
    if (arcCard) {
      const values = parseArcBody(arcCard.text)
      if (values) {
        plan.arc = {
          ...(values.name ? { name:values.name } : {}),
          ...(values.goal ? { goal:values.goal } : {}),
        }
      }
    }
  }
  return plan
}

export function buildPlanReference(project, fallbackSeason, entry) {
  const season = entry.position?.season ?? fallbackSeason
  return {
    target:{ project, season, document:'map', entry:entry.id },
    revision:{
      project, season:'s' + season, entry:entry.id,
      number:entry.revision, meaning:entryMeaning(entry),
    },
  }
}
