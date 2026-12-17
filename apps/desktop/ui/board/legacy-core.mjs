import { FIELD_DEFS, fieldEntry, parseMap, setField } from './story-map-core.mjs'
import {
  STAGE_FIELDS, normalizeStageRange, stageEntries, parseStageBody, setStage, stageRangeText,
} from './structure-core.mjs'
import {
  ARC_FIELDS, normalizeArcRange, arcEntries, arcName, parseArcBody, setArc,
} from './arc-core.mjs'
import {
  EPISODE_FIELDS, episodeEntryAt, parseEpisodeBody, setEpisodePlan, episodeFields,
} from './episode-plan-core.mjs'

export const LEGACY_DOCUMENTS = [
  { key:'outline', label:'故事大纲' },
  { key:'summary', label:'本季灵感总结' },
  { key:'brief', label:'已确认简报' },
  { key:'inspiration', label:'灵感手记' },
]

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const positive = value => Number.isSafeInteger(value) && value > 0 && value <= 4294967295
const textOf = value => typeof value === 'string' ? value : ''

function labelOfDocument(document) {
  return LEGACY_DOCUMENTS.find(item => item.key === document)?.label ?? document
}

function comparePoint(a, b) {
  return a.season !== b.season ? a.season - b.season : a.episode - b.episode
}

function overlaps(a, b) {
  return comparePoint(a.start, b.end) <= 0 && comparePoint(b.start, a.end) <= 0
}

// Capture one saved old page as a read-only source snapshot. Empty pages never become a source.
export function legacySource(page, project, season, document) {
  if (!isObject(page) || typeof project !== 'string' || !positive(season) ||
      !LEGACY_DOCUMENTS.some(item => item.key === document)) return null
  const text = textOf(page.text)
  if (!text.trim()) return null
  const revision = page.revision?.number
  if (!Number.isSafeInteger(revision) || revision < 1) return null
  const operation = page.receipt?.operation
  return {
    project, season, document, label:labelOfDocument(document),
    revision, ...(typeof operation === 'string' && operation ? { operation } : {}),
    text,
  }
}

export function pickLegacyQuote(source, start, end) {
  if (!source || typeof source.text !== 'string') throw new RangeError('请先选择旧稿来源')
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > source.text.length)
    throw new RangeError('请先在旧稿原文中选中一段文字')
  const quote = source.text.slice(start, end).trim()
  if (!quote) throw new RangeError('所选内容没有可用的文字')
  return quote
}

export function sourceSnapshot(source, quote) {
  if (!source || typeof quote !== 'string' || !quote.trim()) throw new RangeError('旧稿片段无效')
  if (!source.text.includes(quote)) throw new RangeError('所选片段不在这一版旧稿中')
  return {
    project:source.project, season:source.season, document:source.document,
    label:source.label, revision:source.revision,
    ...(source.operation ? { operation:source.operation } : {}),
    quote,
  }
}

export function sourceUnchanged(source, page) {
  return Boolean(page && page.status === 'saved' && page.text?.includes(source.quote) &&
    page.revision?.number === source.revision)
}

function formatFields(parsed, defs, keys) {
  return keys.flatMap(key => {
    const value = textOf(parsed?.[key]).trim()
    const label = defs.find(def => def.key === key)?.label ?? key
    return value ? [`${label}：${value}`] : []
  }).join('\n')
}

function parseTarget(doc, target) {
  if (!isObject(target)) throw new RangeError('请选择要把这段放到哪里')
  if (target.type === 'premise') {
    const def = FIELD_DEFS.find(item => item.layer === 'premise' && item.kind === target.kind)
    if (!def) throw new RangeError('请选择故事前提里的位置')
    const entry = fieldEntry(doc, target.kind)
    return {
      type:'premise', kind:def.kind, entry:entry ?? null,
      label:def.label, current:textOf(entry?.body), whole:textOf(entry?.body),
      slotName:def.label, spec:{ type:'premise', kind:def.kind },
    }
  }
  if (target.type === 'stage') {
    if (target.id) {
      const entry = stageEntries(doc).find(item => item.id === target.id)
      if (!entry) throw new RangeError('没有找到这个阶段')
      const parsed = parseStageBody(entry.body)
      if (!parsed) throw new RangeError('这个阶段的原文格式无法核对，未作改动')
      const name = parsed.name.trim() || '未命名阶段'
      return {
        type:'stage', id:entry.id, entry, range:entry.range,
        label:`阶段「${name}」· ${stageRangeText(entry.range)}`,
        current:parsed.goal, slotName:'阶段目标', whole:JSON.stringify(parsed),
        spec:{ type:'stage', id:entry.id },
      }
    }
    const range = normalizeStageRange(target.range)
    const hit = stageEntries(doc).find(entry => entry.range && overlaps(entry.range, range))
    if (hit) {
      const parsed = parseStageBody(hit.body)
      const name = parsed?.name?.trim() || '未命名阶段'
      return {
        type:'stage', entry:null, range,
        label:`新阶段「${textOf(target.name).trim() || '未命名阶段'}」· ${stageRangeText(range)}`,
        current:'', slotName:'阶段目标', whole:'',
        conflict:{ message:`这个区间已有阶段「${name}」。请改为选择已有阶段并明确追加或替换，未自动重叠新建。` },
        spec:{ type:'stage', name:textOf(target.name), range },
      }
    }
    return {
      type:'stage', entry:null, range,
      label:`新阶段「${textOf(target.name).trim() || '未命名阶段'}」· ${stageRangeText(range)}`,
      current:'', slotName:'阶段目标', whole:'',
      spec:{ type:'stage', name:textOf(target.name), range },
    }
  }
  if (target.type === 'arc') {
    if (target.id) {
      const entry = arcEntries(doc).find(item => item.id === target.id)
      if (!entry) throw new RangeError('没有找到这个篇章')
      const parsed = parseArcBody(entry.body)
      if (!parsed) throw new RangeError('这个篇章的原文格式无法核对，未作改动')
      const name = arcName({ name:parsed.name })
      return {
        type:'arc', id:entry.id, entry, parent:entry.parent ?? null, range:entry.range ?? null,
        label:`篇章「${name}」${entry.range ? ' · ' + stageRangeText(entry.range) : ' · 区间待定'}`,
        current:parsed.goal, slotName:'局部目标或难题', whole:JSON.stringify(parsed),
        spec:{ type:'arc', id:entry.id },
      }
    }
    const range = normalizeArcRange(target.range ?? null)
    const parent = target.stageId || null
    if (parent && !stageEntries(doc).some(entry => entry.id === parent))
      throw new RangeError('没有找到所属阶段')
    const hit = range ? arcEntries(doc).find(entry => (entry.parent ?? null) === parent &&
      entry.range && overlaps(entry.range, range)) : null
    if (hit) {
      const parsed = parseArcBody(hit.body)
      const name = arcName({ name:parsed?.name ?? '' })
      return {
        type:'arc', entry:null, parent, range,
        label:`新篇章「${textOf(target.name).trim() || '未命名篇章'}」`,
        current:'', slotName:'局部目标或难题', whole:'',
        conflict:{ message:`这个位置已有篇章「${name}」。请改为选择已有篇章并明确追加或替换，未自动重叠新建。` },
        spec:{ type:'arc', name:textOf(target.name), stageId:parent, range },
      }
    }
    return {
      type:'arc', entry:null, parent, range,
      label:`新篇章「${textOf(target.name).trim() || '未命名篇章'}」${range ? ' · ' + stageRangeText(range) : ' · 区间待定'}`,
      current:'', slotName:'局部目标或难题', whole:'',
      spec:{ type:'arc', name:textOf(target.name), stageId:parent, range },
    }
  }
  if (target.type === 'episode') {
    const season = target.season
    const episode = target.episode
    if (!positive(season) || !positive(episode)) throw new RangeError('请写有效的季号和集号')
    const entry = episodeEntryAt(doc, season, episode)
    const parsed = entry ? parseEpisodeBody(entry.body) : null
    if (entry && !parsed) throw new RangeError('这一集的集纲格式无法核对，未作改动')
    const current = parsed?.action ?? ''
    const label = `第 ${season} 季第 ${episode} 集集纲 · 本集行动`
    return {
      type:'episode', season, episode, entry:entry ?? null, parsed,
      label, current, slotName:'本集行动',
      whole:parsed ? formatFields(parsed, EPISODE_FIELDS, EPISODE_FIELDS.map(def => def.key)) : '',
      spec:{ type:'episode', season, episode },
    }
  }
  throw new RangeError('请选择要转入的层次')
}

function validHead(head) {
  return isObject(head) &&
    typeof head.operation === 'string' && head.operation.trim().length > 0 &&
    isObject(head.target) &&
    typeof head.target.project === 'string' && head.target.project.length > 0 &&
    positive(head.target.season) && positive(head.target.episode)
}

function checkedHeads(heads) {
  if (!Array.isArray(heads) || !heads.every(validHead))
    throw new RangeError('分集目录不完整或无法核对，暂不能转入集纲；地图没有改动。请确认作品库可读后重新预览。')
  return heads
}

function manuscriptExists(heads, project, season, episode) {
  return heads.some(head => {
    const target = head.target
    return target.project === project && target.season === season && target.episode === episode
  })
}

function revisionMatches(revision, project, season, entry, minimum = 0) {
  return isObject(revision) && revision.project === project &&
    revision.season === `s${season}` && revision.entry === entry &&
    Number.isSafeInteger(revision.number) && revision.number >= minimum
}

function checkedSourcePage(page, source) {
  const incomplete = () => new RangeError(
    '旧稿快照不完整或标识不符，暂不能核对旧稿来源；地图没有改动。请确认作品库可读后重新预览。')
  if (!isObject(page) || typeof page.text !== 'string' ||
      !revisionMatches(page.revision, source.project, source.season, source.document)) throw incomplete()
  if (page.status === 'empty') {
    if (page.revision.number !== 0 || page.text !== '' || page.receipt != null) throw incomplete()
    return page
  }
  if (page.status !== 'saved' || page.revision.number < 1 ||
      !isObject(page.receipt) || typeof page.receipt.operation !== 'string' || !page.receipt.operation.trim())
    throw incomplete()
  return page
}

function checkedEpisodeBasis(episode, target) {
  const incomplete = () => new RangeError(
    '目标集占用依据不完整或标识不符，暂不能转入集纲；地图没有改动。请确认作品库可读后重新预览。')
  if (!isObject(episode) || typeof episode.occupied !== 'boolean' ||
      !revisionMatches(episode.revision, target.project, target.season, `ep${target.episode}`) ||
      !Object.prototype.hasOwnProperty.call(episode, 'operation')) throw incomplete()
  if (episode.occupied) {
    if (episode.revision.number < 1 || typeof episode.operation !== 'string' || !episode.operation.trim())
      throw incomplete()
  } else if (episode.revision.number !== 0 || episode.operation !== null) {
    throw incomplete()
  }
  return episode
}

function checkedLegacySnapshot(snapshot, source, target) {
  if (source.project !== target.project || source.season !== target.season)
    throw new RangeError('旧稿来源与目标集不属于同一作品同一季，暂不能转入集纲；地图没有改动。请选择同一季的集纲或换用对应季的旧稿。')
  if (!isObject(snapshot) || !isObject(snapshot.source) || !isObject(snapshot.episode))
    throw new RangeError('旧稿与分集目录快照不完整，暂不能转入集纲；地图没有改动。请确认作品库可读后重新预览。')
  return {
    page:checkedSourcePage(snapshot.source, source),
    episode:checkedEpisodeBasis(snapshot.episode, target),
  }
}

function headsFromBasis(episode, target) {
  return episode.occupied
    ? [{ target:{ project:target.project, season:target.season, episode:target.episode }, operation:episode.operation }]
    : []
}

function entryText(entry) {
  const read = value => typeof value === 'string' ? [value] :
    Array.isArray(value) ? value.flatMap(read) :
      isObject(value) ? Object.values(value).flatMap(read) : []
  const body = entry?.body ?? ''
  try {
    const parsed = JSON.parse(body)
    if (isObject(parsed) || Array.isArray(parsed)) return read(parsed).join('\n')
  } catch {}
  return body
}

function entryIdForTransfer(before, after, target) {
  if (target?.type === 'premise') return fieldEntry(after, target.kind)?.id
  if (target?.type === 'episode') return episodeEntryAt(after, target.season, target.episode)?.id
  if (target?.entry?.id) return target.entry.id
  const beforeIds = new Set(before.entries.map(entry => entry.id))
  return after.entries.find(entry => !beforeIds.has(entry.id))?.id
}

// The pending save guard belongs to the draft entry that holds the old text, not to the source document.
// Replacing that entry drops its old guard; appending or editing elsewhere keeps every still-present guard.
export function createLegacyConfirmation({ before, after, checked, page, episode }) {
  const entryId = entryIdForTransfer(before, after, checked.target)
  if (!entryId) throw new RangeError('旧稿已采用，但没有找到对应草稿条目；地图没有改动。')
  const source = checked.source
  const confirmation = {
    entryId,
    quote:source.quote,
    source:{ project:source.project, season:source.season, document:source.document },
    revision:{ ...page.revision },
  }
  if (checked.target.type === 'episode' && episode)
    confirmation.episode = {
      target:{ project:source.project, season:checked.target.season, episode:checked.target.episode },
      revision:{ ...episode.revision },
    }
  return confirmation
}

export function findLegacyConfirmation(confirmations, entryId, source, quote) {
  return (confirmations ?? []).find(record =>
    record?.entryId === entryId && record.quote === quote &&
    record.source?.project === source.project &&
    record.source?.season === source.season &&
    record.source?.document === source.document)
}

export function rememberLegacyConfirmation(confirmations, confirmation, replaceEntry = false) {
  if (!Array.isArray(confirmations) || !isObject(confirmation)) return confirmations
  if (replaceEntry) {
    for (let index = confirmations.length - 1; index >= 0; index--)
      if (confirmations[index]?.entryId === confirmation.entryId) confirmations.splice(index, 1)
  }
  const index = confirmations.findIndex(record =>
    record?.entryId === confirmation.entryId && record.quote === confirmation.quote &&
    record.source?.project === confirmation.source?.project &&
    record.source?.season === confirmation.source?.season &&
    record.source?.document === confirmation.source?.document)
  if (index >= 0) confirmations[index] = confirmation
  else confirmations.push(confirmation)
  return confirmations
}

export function reconcileLegacyConfirmations(doc, confirmations) {
  if (!Array.isArray(confirmations) || !doc?.entries) return []
  return confirmations.filter(record => {
    if (!isObject(record) || typeof record.entryId !== 'string' ||
        typeof record.quote !== 'string' || !record.quote.trim() ||
        !isObject(record.source) || !isObject(record.revision)) return false
    const entry = doc.entries.find(item => item.id === record.entryId)
    return Boolean(entry && entryText(entry).includes(record.quote))
  })
}

export function legacyConfirmationDependencies(confirmations) {
  const dependencies = []
  const seen = new Set()
  const add = dependency => {
    const key = JSON.stringify([dependency.target, dependency.revision])
    if (seen.has(key)) return
    seen.add(key)
    dependencies.push({
      target:{ ...dependency.target }, revision:{ ...dependency.revision },
    })
  }
  for (const record of confirmations ?? []) {
    add({ target:record.source, revision:record.revision })
    if (record.episode) add(record.episode)
  }
  return dependencies
}

// Recompute the request's dependencies from the draft text actually being saved.
// Non-legacy deps stay; dropped or replaced old text no longer blocks, and different versions of one source stay distinct.
export function prepareDraftDependencies({ base, mapText, project, confirmations }) {
  let doc
  try {
    doc = parseMap(mapText, project)
  } catch {
    return {
      dependencies:mergeExactDependencies(base, legacyConfirmationDependencies(confirmations)),
      legacyCount:Array.isArray(confirmations) ? confirmations.length : 0,
    }
  }
  const active = reconcileLegacyConfirmations(doc, confirmations)
  if (Array.isArray(confirmations)) confirmations.splice(0, confirmations.length, ...active)
  return {
    dependencies:mergeExactDependencies(base, legacyConfirmationDependencies(active)),
    legacyCount:active.length,
  }
}

function mergeExactDependencies(base = [], legacy = []) {
  const merged = []
  const index = new Map()
  for (const dependency of [...base, ...legacy]) {
    if (!isObject(dependency) || !isObject(dependency.target) || !isObject(dependency.revision)) continue
    const key = JSON.stringify([dependency.target, dependency.revision])
    if (index.has(key)) merged[index.get(key)] = { ...merged[index.get(key)], ...dependency }
    else {
      index.set(key, merged.length)
      merged.push(dependency)
    }
  }
  return merged
}

export function reconfirmLegacyTransfer(doc, checked) {
  const entry = checked?.target?.entry
  if (!entry || !checked.canReconfirm || !checked.source)
    throw new RangeError('目标里的旧稿段落已变化，请重新预览后再确认；地图没有改动。')
  if (!entryText(entry).includes(checked.source.quote))
    throw new RangeError('目标里已没有这段旧稿原文，请重新预览后再确认；地图没有改动。')
  const source = checked.source
  const origin = {
    kind:'legacy', document:source.document, documentLabel:source.label,
    season:source.season, revision:source.revision,
    ...(source.operation ? { operation:source.operation } : {}),
    quote:source.quote,
  }
  return {
    ...doc,
    entries:doc.entries.map(item => item.id === entry.id
      ? { ...item, source:origin, revision:item.revision + 1 }
      : item),
  }
}

// Preview or validate one author-selected old-outline snippet before it touches the map draft.
export function checkLegacyTransfer({ doc, source, quote, target, heads, mode }) {
  if (!doc?.entries) throw new RangeError('故事地图无法核对')
  if (mode !== undefined && mode !== null && !['append', 'replace'].includes(mode))
    throw new RangeError('请选择追加或替换')
  const resolved = parseTarget(doc, target)
  if (resolved.type === 'episode' && manuscriptExists(checkedHeads(heads), doc.project, resolved.season, resolved.episode))
    return {
      ok:false, status:'occupied', target:resolved,
      message:`目标第 ${resolved.season} 季第 ${resolved.episode} 集已有正式稿，不能把旧大纲转入覆盖原稿。可以保留原稿，另选空闲集纲或先处理原稿。`,
    }
  if (resolved.conflict)
    return { ok:false, status:'occupied', target:resolved, message:resolved.conflict.message }
  if (entryText(resolved.entry).includes(quote)) {
    const origin = sourceSnapshot(source, quote)
    const prior = resolved.entry?.source
    const canReconfirm = Boolean(prior?.kind === 'legacy' &&
      prior.document === origin.document && prior.season === origin.season &&
      Number.isSafeInteger(prior.revision) && prior.revision >= 1 &&
      prior.revision !== origin.revision)
    return {
      ok:false, status:'duplicate', target:resolved, source:origin, canReconfirm,
      message:canReconfirm
        ? '目标已经有这段旧稿原文，未重复写入。旧稿版本已有变化；可以确认沿用当前版本，不重复正文。'
        : '目标已经有这段旧稿原文，未重复写入，也没有替换现有内容。',
    }
  }
  if (resolved.current.trim() && !mode)
    return {
      ok:false, status:'needs_choice', target:resolved, modes:['append', 'replace'],
      message:'目标位置已有内容。请明确选择追加到现有内容后面，还是替换现有内容；采用前不会改动地图。',
    }
  const nextBody = !resolved.current.trim() ? quote
    : mode === 'append' ? resolved.current.trimEnd() + '\n' + quote
      : quote
  return {
    ok:true, status:'ready', mode:mode ?? null, target:resolved, nextBody,
    source:sourceSnapshot(source, quote),
  }
}

function episodeValues(parsed) {
  return Object.fromEntries(EPISODE_FIELDS.map(def => [def.key, textOf(parsed?.[def.key])]))
}

// Apply a validated transfer to the in-memory story map. Persistence stays with the author's save.
export function applyLegacyTransfer(doc, checked) {
  if (!checked?.ok) throw new RangeError('请先核对旧稿来源和目标')
  const { target, source, nextBody } = checked
  const origin = {
    kind:'legacy', document:source.document, documentLabel:source.label,
    season:source.season, revision:source.revision,
    ...(source.operation ? { operation:source.operation } : {}),
    quote:source.quote,
  }
  if (target.type === 'premise')
    return setField(doc, target.kind, nextBody, { source:origin })
  if (target.type === 'stage') {
    const existing = target.entry
    const parsed = existing ? parseStageBody(existing.body) : null
    return setStage(doc, {
      id:existing?.id,
      range:existing?.range ?? target.range,
      name:parsed?.name ?? textOf(target.spec.name),
      fields:{ ...Object.fromEntries(STAGE_FIELDS.map(def => [def.key, parsed?.[def.key] ?? ''])), goal:nextBody },
      progress:parsed?.progress ?? 'pending', milestones:parsed?.milestones ?? [],
      source:origin, dependencies:existing?.dependencies ?? [],
    })
  }
  if (target.type === 'arc') {
    const existing = target.entry
    const parsed = existing ? parseArcBody(existing.body) : null
    return setArc(doc, {
      id:existing?.id,
      stageId:existing ? existing.parent ?? null : target.parent,
      range:existing ? existing.range ?? null : target.range,
      name:parsed?.name ?? textOf(target.spec.name),
      fields:{ ...Object.fromEntries(ARC_FIELDS.map(def => [def.key, parsed?.[def.key] ?? ''])), goal:nextBody },
      source:origin, dependencies:existing?.dependencies ?? [],
    })
  }
  if (target.type === 'episode') {
    const existing = target.entry
    const parsed = existing ? episodeFields(existing) : null
    return setEpisodePlan(doc, {
      season:target.season, episode:target.episode,
      fields:{ ...episodeValues(parsed), action:nextBody },
      source:origin, dependencies:existing?.dependencies ?? [],
    })
  }
  throw new RangeError('没有可转入的位置')
}

function targetStateOf(target) {
  return JSON.stringify([
    target?.type ?? null, target?.kind ?? null, target?.id ?? null,
    target?.season ?? null, target?.episode ?? null,
    target?.parent ?? null, target?.range ?? null,
    target?.label ?? '', target?.current ?? '', target?.whole ?? '',
    target?.conflict?.message ?? null,
  ])
}

export function createLegacyTransferFlow({ getDoc, setDoc, isActive = () => true }) {
  let preview = null
  let version = 0
  let busy = false

  const detailOf = error => {
    const detail = typeof error?.message === 'string' ? error.message.trim() : ''
    return detail ? `：${detail}` : ''
  }
  const isCurrent = token => token === version && Boolean(isActive())
  const requestOf = current => ({
    source:{
      project:current.snapshot.project, season:current.snapshot.season,
      document:current.snapshot.document,
    },
    target:{
      project:current.snapshot.project, season:current.target.season,
      episode:current.target.episode,
    },
  })

  const readEpisodeFor = async (current, readSnapshot, token) => {
    const request = requestOf(current)
    if (request.source.season !== request.target.season)
      return {
        error:'旧稿来源与目标集不属于同一作品同一季，暂不能转入集纲；地图没有改动。请选择同一季的集纲或换用对应季的旧稿。',
      }
    let snapshot
    try {
      if (typeof readSnapshot !== 'function') throw new Error('缺少旧稿与分集目录快照读取')
      snapshot = await readSnapshot(request)
    } catch (error) {
      if (!isCurrent(token)) return { stale:true }
      return {
        error:`未能核对旧稿与分集目录快照${detailOf(error)}。暂不能转入集纲，地图没有改动；请确认作品库可读后重新预览。`,
      }
    }
    if (!isCurrent(token)) return { stale:true }
    let checked
    try {
      checked = checkedLegacySnapshot(snapshot, request.source, request.target)
    } catch (error) {
      return { error:error.message }
    }
    let unchanged
    try {
      unchanged = sourceUnchanged(sourceSnapshot(current.snapshot, current.quote), checked.page)
    } catch (error) {
      return { error:error.message }
    }
    if (!unchanged) {
      const refreshed = legacySource(
        checked.page, current.snapshot.project, current.snapshot.season, current.snapshot.document,
      )
      return { changed:true, refreshed }
    }
    return {
      ok:true, page:checked.page, episode:checked.episode,
      heads:headsFromBasis(checked.episode, request.target),
    }
  }

  const readSourceFor = async (current, readSource, token) => {
    const source = {
      project:current.snapshot.project, season:current.snapshot.season,
      document:current.snapshot.document,
    }
    let fresh
    try {
      if (typeof readSource !== 'function') throw new Error('缺少旧稿来源读取')
      fresh = await readSource({ target:source })
    } catch (error) {
      if (!isCurrent(token)) return { stale:true }
      return {
        error:`未能核对旧稿原文状态${detailOf(error)}。地图没有改动；请重新打开旧稿核对后再预览。`,
      }
    }
    if (!isCurrent(token)) return { stale:true }
    try { checkedSourcePage(fresh, source) } catch (error) { return { error:error.message } }
    let unchanged
    try {
      unchanged = sourceUnchanged(sourceSnapshot(current.snapshot, current.quote), fresh)
    } catch (error) {
      return { error:error.message }
    }
    if (!unchanged) {
      const refreshed = legacySource(fresh, current.snapshot.project, current.snapshot.season, current.snapshot.document)
      return { changed:true, refreshed }
    }
    return { ok:true, page:fresh }
  }

  async function start({ source, quote, target, readSnapshot }) {
    if (busy) return { kind:'busy' }
    if (!Boolean(isActive())) return { kind:'stale' }
    const token = ++version
    preview = null
    let basis = { ok:true }
    if (target?.type === 'episode') {
      basis = await readEpisodeFor({ snapshot:source, quote, target }, readSnapshot, token)
      if (basis.stale || !isCurrent(token)) return { kind:'stale' }
      if (basis.error) { preview = null; return { kind:'error', message:basis.error } }
      if (basis.changed) { preview = null; return { kind:'source_changed', source, refreshed:basis.refreshed } }
    }
    try {
      const result = checkLegacyTransfer({ doc:getDoc(), source, quote, target, heads:basis.heads })
      if (!isCurrent(token)) return { kind:'stale' }
      preview = { snapshot:source, quote, target, mode:null, targetState:targetStateOf(result.target), result }
      return { kind:'preview' }
    } catch (error) {
      if (!isCurrent(token)) return { kind:'stale' }
      preview = null
      return { kind:'error', message:error.message }
    }
  }

  async function chooseMode({ mode, readSnapshot }) {
    if (busy) return { kind:'busy' }
    const current = preview
    if (!current || !Boolean(isActive())) return { kind:'stale' }
    const token = ++version
    let basis = { ok:true }
    if (current.target.type === 'episode') {
      basis = await readEpisodeFor(current, readSnapshot, token)
      if (basis.stale || !isCurrent(token) || preview !== current) return { kind:'stale' }
      if (basis.error) { preview = null; return { kind:'error', message:basis.error } }
      if (basis.changed) { preview = null; return { kind:'source_changed', source:current.snapshot, refreshed:basis.refreshed } }
    }
    try {
      const result = checkLegacyTransfer({
        doc:getDoc(), source:current.snapshot, quote:current.quote, target:current.target,
        heads:basis.heads, mode,
      })
      if (!isCurrent(token) || preview !== current) return { kind:'stale' }
      if (targetStateOf(result.target) !== current.targetState) {
        preview = null
        return { kind:'blocked', message:'目标内容在预览后已有变化，请重新预览后再采用；地图没有被改动。' }
      }
      preview = { ...current, mode, result }
      return { kind:'preview' }
    } catch (error) {
      if (!isCurrent(token) || preview !== current) return { kind:'stale' }
      preview = null
      return { kind:'error', message:error.message }
    }
  }

  async function adopt({ readSource, readSnapshot }) {
    if (busy) return { kind:'busy' }
    if (!Boolean(isActive())) return { kind:'stale' }
    const current = preview
    if (!current?.result?.ok) return { kind:'ignored' }
    busy = true
    const token = ++version
    try {
      const basis = current.target.type === 'episode'
        ? await readEpisodeFor(current, readSnapshot, token)
        : await readSourceFor(current, readSource, token)
      if (basis.stale || !isCurrent(token) || preview !== current) return { kind:'stale' }
      if (basis.error) { preview = null; return { kind:'error', message:basis.error } }
      if (basis.changed) { preview = null; return { kind:'source_changed', source:current.snapshot, refreshed:basis.refreshed } }
      const doc = getDoc()
      let checked
      try {
        checked = checkLegacyTransfer({
          doc, source:current.snapshot, quote:current.quote, target:current.target,
          heads:basis.heads, mode:current.mode,
        })
      } catch (error) {
        if (!isCurrent(token) || preview !== current) return { kind:'stale' }
        preview = null
        return { kind:'error', message:error.message }
      }
      if (!isCurrent(token) || preview !== current) return { kind:'stale' }
      if (targetStateOf(checked.target) !== current.targetState) {
        preview = null
        return { kind:'blocked', message:'目标内容在预览后已有变化，请重新预览后再采用；地图没有被改动。' }
      }
      if (!checked.ok) {
        preview = { ...current, result:checked }
        return { kind:'blocked', message:checked.message }
      }
      try {
        if (!isCurrent(token) || preview !== current) return { kind:'stale' }
        const next = applyLegacyTransfer(doc, checked)
        const confirmation = createLegacyConfirmation({
          before:doc, after:next, checked, page:basis.page, episode:basis.episode,
        })
        const replaceEntry = current.mode === 'replace'
        const dependencies = legacyConfirmationDependencies([confirmation])
        setDoc(next, dependencies, { confirmation, replaceEntry })
        preview = null
        return { kind:'adopted', dependencies, confirmation, replaceEntry }
      } catch (error) {
        if (!isCurrent(token) || preview !== current) return { kind:'stale' }
        preview = null
        return { kind:'error', message:error.message }
      }
    } finally { busy = false }
  }

  async function reconfirm({ readSource, readSnapshot }) {
    if (busy) return { kind:'busy' }
    if (!Boolean(isActive())) return { kind:'stale' }
    const current = preview
    if (!current?.result?.canReconfirm) return { kind:'ignored' }
    busy = true
    const token = ++version
    try {
      const basis = current.target.type === 'episode'
        ? await readEpisodeFor(current, readSnapshot, token)
        : await readSourceFor(current, readSource, token)
      if (basis.stale || !isCurrent(token) || preview !== current) return { kind:'stale' }
      if (basis.error) { preview = null; return { kind:'error', message:basis.error } }
      if (basis.changed) { preview = null; return { kind:'source_changed', source:current.snapshot, refreshed:basis.refreshed } }
      const doc = getDoc()
      let checked
      try {
        checked = checkLegacyTransfer({
          doc, source:current.snapshot, quote:current.quote, target:current.target,
          heads:basis.heads, mode:current.mode,
        })
      } catch (error) {
        if (!isCurrent(token) || preview !== current) return { kind:'stale' }
        preview = null
        return { kind:'error', message:error.message }
      }
      if (!isCurrent(token) || preview !== current) return { kind:'stale' }
      if (targetStateOf(checked.target) !== current.targetState ||
          checked.status !== 'duplicate' || !checked.canReconfirm) {
        preview = null
        return { kind:'blocked', message:'目标内容或旧稿版本在预览后已有变化，请重新预览后再确认；地图没有被改动。' }
      }
      try {
        const next = reconfirmLegacyTransfer(doc, checked)
        const confirmation = createLegacyConfirmation({
          before:doc, after:next, checked, page:basis.page, episode:basis.episode,
        })
        const dependencies = legacyConfirmationDependencies([confirmation])
        setDoc(next, dependencies, { confirmation, replaceEntry:false })
        preview = null
        return { kind:'confirmed', dependencies, confirmation }
      } catch (error) {
        if (!isCurrent(token) || preview !== current) return { kind:'stale' }
        preview = null
        return { kind:'error', message:error.message }
      }
    } finally { busy = false }
  }

  function invalidate() {
    version++
    preview = null
  }

  return {
    get current() { return preview },
    invalidate,
    start,
    chooseMode,
    adopt,
    reconfirm,
  }
}

export function legacyRecords(doc) {
  if (!doc?.entries?.length) return []
  return doc.entries.filter(entry => entry.source?.kind === 'legacy').map(entry => ({
    entryId:entry.id,
    label:recordLabel(entry),
    source:entry.source,
  }))
}

function recordLabel(entry) {
  if (entry.layer === 'premise') {
    const def = FIELD_DEFS.find(item => item.layer === 'premise' && item.kind === entry.kind)
    if (def) return def.label
  }
  if (entry.layer === 'structure' && entry.kind === 'stage') {
    const parsed = parseStageBody(entry.body)
    return `阶段「${parsed?.name?.trim() || '未命名阶段'}」`
  }
  if (entry.layer === 'arc' && entry.kind === 'arc') {
    const parsed = parseArcBody(entry.body)
    return `篇章「${parsed?.name?.trim() || '未命名篇章'}」`
  }
  if (entry.layer === 'episode' && entry.kind === 'episode') {
    return `第 ${entry.position.season} 季第 ${entry.position.episode} 集集纲`
  }
  return entry.kind
}