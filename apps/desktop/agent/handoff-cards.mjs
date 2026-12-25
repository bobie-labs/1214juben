// Pure card and plan selection rules for delegated handoffs.
// Live pages/entries are resolved by the storage adapter and passed in; no Shelf/journal/session I/O.

import { entryMeaning, FIELD_DEFS } from '../planning/story-map-core.mjs'
import { episodeFields, episodePlanText, beatFields, beatScenes, BEAT_FIELDS } from '../planning/episode-plan-core.mjs'
import { parseArcBody, arcName, arcRangeText, ARC_FIELDS } from '../planning/arc-core.mjs'
import { parseStageBody, stageName, stageRangeText, STAGE_FIELDS } from '../planning/structure-core.mjs'
import {
  HANDOFF_DOCUMENT, hashText, isObject, positiveInt, nonEmpty,
  sameTarget, sameRevision, validTarget, ok, fail,
  reportFactSections, formatClaimText,
} from './handoff-rules.mjs'

const validPosition = p => isObject(p) && positiveInt(p.season) && positiveInt(p.episode)
const validRange = r => isObject(r) && validPosition(r.start) && validPosition(r.end)
const pointText = p => `第 ${p.season} 季第 ${p.episode} 集`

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
  const pres = mapEntryPresentation(entry)
  const card = {
    kind:'map-entry', entryId:entry.id, entryRevision:entry.revision, quoteHash:hashText(entry.body),
    name:pres.label, text:entry.body, layer:entry.layer, entryKind:entry.kind,
    position:entry.position ?? null, range:entry.range ?? null,
    target:{ project, document:'map' }, revision:{ ...mapPage.revision },
  }
  if (!hasMapEntryMetadata(card))
    return fail('MAP_CARD_METADATA_MISSING', `地图条目 ${entry.id}（${entry.layer}/${entry.kind}）缺少位置 position 或区间 range 元数据，拒绝钉卡`)
  return ok({
    card,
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
  const sections = reportFactSections(report)
  const base = {
    reportId:report.reportId, sourceHandoffId:report.handoffId, sourceHandoffRevision:report.handoffRevision,
    textOrigin:report.textOrigin, receiptOperation:report.receiptOperation ?? null,
    target:report.target ?? null, savedRevision:report.savedRevision ?? null,
  }
  if (sections.formalOnly) {
    return {
      ...base, kind:'formal-result', name:'已发生结果（上级已核验回报）',
      text:sections.happened.join('\n'), happened:[...sections.happened], claims:[], conflicts:[],
    }
  }
  const lines = []
  if (sections.happened.length)
    lines.push(`【结果申报（待核，未确认为正式事实）】${sections.happened.join('\n')}`)
  if (sections.claims.length)
    lines.push(sections.claims.map(c => `【人物主张/待核】${formatClaimText(c)}`).join('\n'))
  if (sections.conflicts.length)
    lines.push(sections.conflicts.map(c => `【未解决冲突】${c}`).join('\n'))
  const label = sections.isCoordination
    ? '跨篇协调上报（含未解决冲突，非已发生结果）'
    : '待核事实与主张回报（非已发生结果，未解决冲突保留）'
  return {
    ...base, kind:sections.isCoordination ? 'coordination' : 'unverified-report', name:label,
    text:lines.join('\n'),
    happened:[...sections.happened],
    claims:sections.claims.map(c => ({ ...c })),
    conflicts:[...sections.conflicts],
  }
}

// Build the writing plan ONLY from cards explicitly pinned on this handoff.
export function delegatedPlanFromCards({ cards, handoff, season, part }) {
  const mapCards = cards.filter(card => card.kind === 'map-entry')
  const epCard = mapCards.find(card => card.layer === 'episode' && card.entryKind === 'episode' &&
    card.position?.season === season && card.position?.episode === part)
  if (!epCard) return null
  const fields = episodeFields({ body:epCard.text })
  // Scenes come only from the beats pinned on this handoff, in pinned order.
  const beatCards = mapCards.filter(card => card.layer === 'beat' && card.entryKind === 'beat' &&
    card.position?.season === season && card.position?.episode === part)
  const plan = {
    status:'planned', season, episode:part, entryRevision:epCard.entryRevision,
    premise:[], endpoint:null,
    episode:fields?.blank ? null : fields,
    scenes:beatScenes(beatCards.map(card => card.text)),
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
