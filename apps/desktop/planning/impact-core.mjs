import {
  FIELD_DEFS, entryMeaning, parseMap, serializeMap, setEntryDependencies,
} from './story-map-core.mjs'
import { episodeEntryAt, beatEntries } from './episode-plan-core.mjs'

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const positive = value => Number.isSafeInteger(value) && value > 0

function bodyFields(entry) {
  try {
    const parsed = JSON.parse(entry.body)
    return isObject(parsed) ? parsed : null
  } catch { return null }
}

function short(text, length = 22) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  return value.length > length ? value.slice(0, length) + '…' : value
}

export function entryLabel(entry) {
  if (!entry) return '未知条目'
  if (entry.layer === 'episode' && entry.kind === 'episode' && entry.position) {
    const title = bodyFields(entry)?.title || bodyFields(entry)?.name
    return `第 ${entry.position.season} 季第 ${entry.position.episode} 集集纲${title ? '「' + short(title, 16) + '」' : ''}`
  }
  const parsed = bodyFields(entry)
  const name = parsed?.name || parsed?.title
  if (name) return short(name, 24)
  if (entry.layer === 'beat' && entry.kind === 'beat') return '场次：' + short(parsed?.content || entry.body)
  const field = FIELD_DEFS.find(def => def.layer === entry.layer && def.kind === entry.kind)
  if (field) return field.label
  const kind = ({ stage:'阶段', arc:'篇章', beat:'场次', episode:'集纲' })[entry.kind] ?? entry.kind
  return `${kind}：${short(entry.body)}`
}

export function referenceLabel(reference, doc) {
  const entry = doc?.entries?.find(item => item.id === reference?.target?.entry)
  if (entry) return entryLabel(entry)
  const target = reference?.target ?? {}
  if (target.episode) return `第 ${target.season ?? '?'} 季第 ${target.episode} 集可能对应的故事地图条目`
  return `已不在当前故事地图的条目（${target.entry ?? '未知编号'}）`
}

export function manuscriptLabel(target = {}) {
  if (positive(target.episode)) return `第 ${target.season ?? '?'} 季第 ${target.episode} 集正式稿`
  const names = {
    summary:'本季灵感总结', outline:'故事大纲', world:'全剧人物与世界观（world）',
    characters:'全剧人物', inspiration:'本季灵感',
  }
  if (names[target.document]) return names[target.document]
  if (target.document === 'map') return '故事地图'
  return target.season ? `第 ${target.season} 季文稿` : '作品文稿'
}

function covers(range, season, episode) {
  if (!range?.start || !range?.end || !positive(season) || !positive(episode)) return false
  const at = value => value.season * 1_000_000 + value.episode
  const point = season * 1_000_000 + episode
  return at(range.start) <= point && point <= at(range.end)
}

export function entryRef(project, season, entry) {
  return {
    target:{ project, season, document:'map', entry:entry.id },
    revision:{
      project, season:'s' + season, entry:entry.id,
      number:entry.revision, meaning:entryMeaning(entry),
    },
  }
}

// The explicit story-map entries a single episode plan actually reads.
export function planReferences(doc, season, episode) {
  if (!doc?.entries?.length || !positive(season) || !positive(episode)) return []
  const byId = new Map(doc.entries.map(entry => [entry.id, entry]))
  const picked = new Map()
  const add = entry => {
    if (entry && !picked.has(entry.id)) picked.set(entry.id, entry)
  }
  for (const entry of doc.entries) {
    if (entry.layer === 'premise' || entry.layer === 'structure' && entry.kind === 'endpoint') add(entry)
  }
  const episodeEntry = episodeEntryAt(doc, season, episode)
  if (episodeEntry) {
    add(episodeEntry)
    for (const beat of beatEntries(doc, episodeEntry.id)) add(beat)
    let parent = episodeEntry.parent ? byId.get(episodeEntry.parent) : null
    while (parent) {
      add(parent)
      parent = parent.parent ? byId.get(parent.parent) : null
    }
    for (const dep of episodeEntry.dependencies) {
      const target = dep?.target
      let entry = target?.entry ? byId.get(target.entry) : null
      if (!entry && target?.season && target?.episode)
        entry = episodeEntryAt(doc, target.season, target.episode)
      add(entry)
    }
  }
  for (const entry of doc.entries) {
    if (entry.layer === 'structure' && entry.kind === 'stage' && covers(entry.range, season, episode)) add(entry)
  }
  return [...picked.values()].map(entry => entryRef(doc.project, season, entry))
}

export function referenceState(reference, entry, oldEntry = null) {
  if (!entry) return { stale:true, reason:'missing' }
  const revision = reference?.revision ?? {}
  const history = Array.isArray(revision.history) ? revision.history : []
  const last = history.at(-1)
  const currentMeaning = entryMeaning(entry)
  if (last?.choice === 'kept' &&
      (last.against === entry.revision || (last.againstMeaning && last.againstMeaning === currentMeaning)))
    return { stale:false, resolved:'kept' }
  if (revision.meaning !== undefined) {
    if (revision.meaning !== currentMeaning) return { stale:true, reason:'content' }
    return { stale:false, ...(revision.number !== entry.revision ? { titleOnly:true } : {}) }
  }
  if (revision.number === entry.revision) return { stale:false }
  if (oldEntry && revision.number === oldEntry.revision && entryMeaning(oldEntry) === currentMeaning)
    return { stale:false, titleOnly:true }
  return { stale:true, reason:'revision' }
}

export function decideReference(reference, choice, { entry, note = '', at = null } = {}) {
  if (!entry || !['kept', 'updated'].includes(choice))
    throw new RangeError('请给出保留原依据或改用新依据的选择')
  const revision = reference?.revision ?? {}
  const before = revision.number ?? null
  const record = {
    choice,
    from:before,
    to:choice === 'updated' ? entry.revision : before,
    ...(choice === 'kept'
      ? { against:entry.revision, againstMeaning:entryMeaning(entry) }
      : { meaning:entryMeaning(entry) }),
    ...(note ? { note } : {}),
    ...(at ? { at } : {}),
  }
  const history = [...(Array.isArray(revision.history) ? revision.history : []), record]
  return {
    ...reference,
    revision:choice === 'updated'
      ? { ...revision, number:entry.revision, meaning:entryMeaning(entry), history }
      : { ...revision, history },
  }
}

export function addEntryReference(doc, sourceId, targetId, season) {
  const target = doc?.entries?.find(entry => entry.id === targetId)
  const source = doc?.entries?.find(entry => entry.id === sourceId)
  if (!source || !target) throw new RangeError('没有找到引用的条目')
  const ref = entryRef(doc.project, season, target)
  if (source.dependencies.some(dep => dep?.target?.entry === targetId)) return doc
  return setEntryDependencies(doc, sourceId, [...source.dependencies, ref])
}

export function removeEntryReference(doc, sourceId, targetId) {
  const source = doc?.entries?.find(entry => entry.id === sourceId)
  if (!source) throw new RangeError('没有这个条目')
  return setEntryDependencies(doc, sourceId,
    source.dependencies.filter(dep => dep?.target?.entry !== targetId))
}

function addEdge(map, target, edge) {
  if (!target || !edge.from || target === edge.from) return
  const list = map.get(target) ?? []
  if (!list.some(item => item.from === edge.from && item.relation === edge.relation)) list.push(edge)
  map.set(target, list)
}

function itemReferences(item) {
  const refs = item?.references ?? item?.receipt?.references
  return Array.isArray(refs) ? refs : []
}

function itemRevision(item) {
  if (Number.isSafeInteger(item?.revision)) return item.revision
  if (Number.isSafeInteger(item?.revision?.number)) return item.revision.number
  if (Number.isSafeInteger(item?.base)) return item.base + 1
  return item?.receipt?.base != null ? item.receipt.base + 1 : null
}

export function analyzeImpact({
  project, season, beforeText, afterDoc, manuscripts = [], candidates = [],
}) {
  const before = parseMap(beforeText, project)
  const after = afterDoc
    ? parseMap(serializeMap(afterDoc, project), project)
    : before
  const oldById = new Map(before.entries.map(entry => [entry.id, entry]))
  const newById = new Map(after.entries.map(entry => [entry.id, entry]))
  const order = [...before.entries.map(entry => entry.id)]
  for (const entry of after.entries) if (!oldById.has(entry.id)) order.push(entry.id)
  const changes = []
  for (const id of order) {
    const oldEntry = oldById.get(id)
    const newEntry = newById.get(id)
    if (!oldEntry && !newEntry) continue
    const entry = newEntry ?? oldEntry
    if (!oldEntry) {
      changes.push({ id, kind:'added', label:entryLabel(newEntry), meaningful:true, titleOnly:false,
        beforeRevision:null, afterRevision:newEntry.revision })
    } else if (!newEntry) {
      changes.push({ id, kind:'removed', label:entryLabel(oldEntry), meaningful:true, titleOnly:false,
        beforeRevision:oldEntry.revision, afterRevision:null })
    } else {
      const meaningful = entryMeaning(oldEntry) !== entryMeaning(newEntry)
      const titleOnly = !meaningful && (oldEntry.body !== newEntry.body || oldEntry.revision !== newEntry.revision)
      if (meaningful || titleOnly || oldEntry.revision !== newEntry.revision) {
        changes.push({ id, kind:'changed', label:entryLabel(newEntry), meaningful, titleOnly,
          beforeRevision:oldEntry.revision, afterRevision:newEntry.revision })
      }
    }
  }
  const roots = changes.filter(change => change.meaningful)
  const rootIds = new Set(roots.map(change => change.id))
  const edges = new Map()
  for (const entry of after.entries) {
    for (const dep of entry.dependencies) {
      const target = dep?.target
      if (!target?.entry || target.project !== project) continue
      if (target.document !== undefined && target.document !== 'map') continue
      if (target.season !== undefined && positive(season) && target.season !== season) continue
      addEdge(edges, target.entry, { from:entry.id, relation:'明确引用' })
    }
    if (entry.parent) addEdge(edges, entry.parent, { from:entry.id, relation:'属于该阶段/篇章' })
  }
  const affected = []
  const seen = new Set()
  const queue = roots.map(change => ({
    id:change.id,
    trace:[{ id:change.id, label:change.label, relation:null }],
  }))
  while (queue.length) {
    const { id, trace } = queue.shift()
    for (const edge of edges.get(id) ?? []) {
      if (rootIds.has(edge.from) || seen.has(edge.from)) continue
      const dependent = newById.get(edge.from)
      if (!dependent) continue
      seen.add(edge.from)
      const nextTrace = [...trace, { id:edge.from, label:entryLabel(dependent), relation:edge.relation }]
      const step = {
        id:edge.from, label:entryLabel(dependent), layer:dependent.layer, kind:dependent.kind,
        relation:edge.relation, depth:nextTrace.length - 1,
        source:trace.at(-1)?.id ?? id,
        trace:nextTrace,
      }
      affected.push(step)
      queue.push({ id:edge.from, trace:nextTrace })
    }
  }
  const relevant = new Set([...rootIds, ...affected.map(item => item.id)])
  const changeById = new Map(roots.map(change => [change.id, change]))
  const affectedById = new Map(affected.map(item => [item.id, item]))

  function matchItem(item) {
    const matches = []
    for (const reference of itemReferences(item)) {
      const target = reference?.target
      const id = target?.entry
      if (!id || (target.project && target.project !== project)) continue
      if (!relevant.has(id)) continue
      const entry = newById.get(id) ?? null
      const state = referenceState(reference, entry, oldById.get(id))
      matches.push({
        entryId:id,
        label:entry ? entryLabel(entry) : referenceLabel(reference, after),
        reference,
        refRevision:reference?.revision?.number ?? null,
        currentRevision:entry?.revision ?? null,
        reason:changeById.has(id) ? '改纲条目'
          : affectedById.get(id)?.depth > 1 ? '间接影响' : '直接影响',
        stale:state.stale,
        state,
      })
    }
    return matches
  }

  function staleOfItem(item) {
    const stale = []
    for (const reference of itemReferences(item)) {
      const id = reference?.target?.entry
      if (!id || (reference.target.project && reference.target.project !== project)) continue
      const entry = newById.get(id) ?? null
      const state = referenceState(reference, entry, oldById.get(id))
      if (!state.stale) continue
      stale.push({
        entryId:id, label:entry ? entryLabel(entry) : referenceLabel(reference, after),
        reference, refRevision:reference?.revision?.number ?? null,
        currentRevision:entry?.revision ?? null, reason:state.reason,
      })
    }
    return stale
  }

  const affectedManuscripts = []
  const staleManuscripts = []
  for (const item of manuscripts) {
    const matches = matchItem(item)
    const stale = staleOfItem(item)
    const base = {
      target:item.target, label:item.label ?? manuscriptLabel(item.target),
      revision:itemRevision(item), operation:item.operation ?? item.receipt?.operation ?? null,
      references:itemReferences(item),
    }
    if (matches.length) affectedManuscripts.push({ ...base, matches })
    if (stale.length) staleManuscripts.push({ ...base, stale })
  }
  const affectedCandidates = []
  for (const item of candidates) {
    const matches = matchItem(item)
    if (!matches.length) continue
    affectedCandidates.push({
      operation:item.operation, label:item.label ?? `候选 ${item.kind ?? ''}`.trim(),
      kind:item.kind, target:item.target, matches,
    })
  }
  const staleEntries = []
  for (const entry of after.entries) {
    for (const dep of entry.dependencies) {
      const id = dep?.target?.entry
      if (!id || (dep.target.project && dep.target.project !== project)) continue
      const targetEntry = newById.get(id) ?? null
      const state = referenceState({ revision:dep.revision }, targetEntry, oldById.get(id))
      if (!state.stale) continue
      staleEntries.push({
        sourceEntryId:entry.id, sourceLabel:entryLabel(entry),
        entryId:id, label:targetEntry ? entryLabel(targetEntry) : referenceLabel(dep, after),
        reference:dep, refRevision:dep?.revision?.number ?? null,
        currentRevision:targetEntry?.revision ?? null, reason:state.reason,
      })
    }
  }

  const scenes = affected.filter(item => item.layer === 'beat' || item.layer === 'episode')
  const titleOnlyChanges = changes.filter(change => change.titleOnly)
  return {
    changes, titleOnlyChanges, affected, scenes, affectedManuscripts, affectedCandidates,
    staleManuscripts, staleEntries,
    stale:[...staleManuscripts.flatMap(item => item.stale.map(one => ({ ...one, source:'manuscript', label:item.label }))),
      ...staleEntries.map(one => ({ ...one, source:'map-entry', label:one.sourceLabel }))],
    counts:{
      changed:roots.length, titleOnly:titleOnlyChanges.length, affected:affected.length,
      scenes:scenes.length, manuscripts:affectedManuscripts.length,
      candidates:affectedCandidates.length, stale:staleManuscripts.length + staleEntries.length,
    },
    after,
  }
}