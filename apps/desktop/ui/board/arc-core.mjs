import { comparePosition, parseStageBody, stageEntries, stageLookup, stageName, stageRangeText } from './structure-core.mjs'

export const ARC_FIELDS = [
  { key:'goal', label:'局部目标或难题', lens:'plot' },
  { key:'turn', label:'转折', lens:'plot' },
  { key:'result', label:'结果', lens:'plot' },
  { key:'cost', label:'代价', lens:'plot' },
  { key:'promise', label:'兑现或延续的承诺', lens:'plot' },
  { key:'reveal', label:'当前揭露的部分', lens:'plot' },
  { key:'later', label:'留待后续的答案', lens:'plot' },
  { key:'impact', label:'对后篇的影响', lens:'plot' },
  { key:'character', label:'人物或关系变化', lens:'character' },
  { key:'emotion', label:'独立情感价值', lens:'emotion' },
]
export const ARC_LENSES = [
  { key:'all', label:'全部' },
  { key:'character', label:'人物' },
  { key:'plot', label:'剧情' },
  { key:'emotion', label:'情感' },
]
const LENS = new Set(ARC_LENSES.map(item => item.key))
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const positive = value => Number.isSafeInteger(value) && value > 0 && value <= 4294967295
const nonempty = value => typeof value === 'string' && value.trim().length > 0

function point(value, label) {
  if (!isObject(value) || !positive(value.season) || !positive(value.episode)) throw new RangeError(label + '无效')
  return { season:value.season, episode:value.episode }
}

export function normalizeArcRange(range) {
  if (range == null) return null
  if (!isObject(range)) throw new RangeError('篇章起止季集无效')
  const start = point(range.start, '篇章开始位置')
  const end = point(range.end, '篇章结束位置')
  if (comparePosition(start, end) > 0) throw new RangeError('篇章开始不能晚于结束')
  return { start, end }
}

function blankFields() {
  return Object.fromEntries(ARC_FIELDS.map(def => [def.key, '']))
}

export function parseArcBody(body) {
  if (typeof body !== 'string' || !body.trim()) return null
  let raw
  try { raw = JSON.parse(body) } catch { return null }
  if (!isObject(raw)) return null
  const name = raw.name ?? ''
  if (typeof name !== 'string') return null
  const fields = blankFields()
  for (const def of ARC_FIELDS) {
    const value = raw[def.key] ?? ''
    if (typeof value !== 'string') return null
    fields[def.key] = value
  }
  return { name, ...fields }
}

function serializeArcBody(name, fields) {
  return JSON.stringify({ name, ...Object.fromEntries(ARC_FIELDS.map(def => [def.key, fields[def.key] ?? ''])) })
}

function normalizeFields(fields) {
  if (!isObject(fields)) throw new RangeError('篇章内容格式无效')
  const normalized = blankFields()
  for (const def of ARC_FIELDS) {
    const value = fields[def.key] ?? ''
    if (typeof value !== 'string') throw new RangeError('篇章里的' + def.label + '必须是文字')
    normalized[def.key] = value
  }
  return normalized
}

export function arcEntries(doc) {
  return (doc?.entries ?? []).filter(entry => entry.layer === 'arc' && entry.kind === 'arc')
}

export function arcName(arc, fallback = '未命名篇章') {
  const name = typeof arc?.name === 'string' ? arc.name : arc?.fields?.name
  return name?.trim() || fallback
}

export function arcFields(entry) {
  return entry ? parseArcBody(entry.body) : null
}

export function arcChildren(doc, stageId) {
  return arcEntries(doc).filter(entry => entry.parent === stageId)
}

function inRange(range, position) {
  return comparePosition(position, range.start) >= 0 && comparePosition(position, range.end) <= 0
}

export function arcRangeText(range) {
  return range ? stageRangeText(range) : '区间待定'
}

function stageOf(doc, stageId) {
  if (!stageId) return null
  return stageEntries(doc).find(entry => entry.id === stageId) ?? null
}

function insertArcEntry(entries, entry) {
  const next = [...entries]
  if (!entry.range) { next.push(entry); return next }
  let at = -1
  for (let index = 0; index < next.length; index++) {
    const item = next[index]
    if (item.layer !== 'arc' || item.kind !== 'arc' || item.parent !== entry.parent || !item.range) continue
    if (comparePosition(item.range.start, entry.range.start) > 0) { at = index; break }
  }
  if (at < 0) next.push(entry)
  else next.splice(at, 0, entry)
  return next
}

export function setArc(doc, { id, stageId = null, range = null, name = '', fields = {}, source, dependencies }) {
  const checkedRange = normalizeArcRange(range)
  if (typeof name !== 'string') throw new RangeError('篇章名称必须是文字')
  if (stageId != null && (typeof stageId !== 'string' || !stageId.trim())) throw new RangeError('所属阶段无效')
  const parent = stageId || null
  if (parent && !stageOf(doc, parent)) throw new RangeError('没有找到这个所属阶段')
  const normalized = normalizeFields(fields)
  const existing = id ? doc.entries.find(entry => entry.id === id && entry.layer === 'arc' && entry.kind === 'arc') : null
  if (id && !existing) throw new RangeError('没有找到这个篇章')
  if (existing && existing.parent && !stageOf(doc, existing.parent) && parent === existing.parent)
    throw new RangeError('没有找到这个所属阶段')
  const body = serializeArcBody(name, normalized)
  const nextSource = source ?? existing?.source ?? { kind:'author' }
  const nextDependencies = dependencies !== undefined ? dependencies : existing?.dependencies ?? []
  if (existing && existing.body === body && (existing.parent ?? null) === parent &&
      JSON.stringify(existing.range ?? null) === JSON.stringify(checkedRange) &&
      JSON.stringify(existing.source) === JSON.stringify(nextSource) &&
      JSON.stringify(existing.dependencies) === JSON.stringify(nextDependencies)) return doc
  const entry = {
    id:existing?.id ?? globalThis.crypto.randomUUID(),
    project:doc.project,
    layer:'arc',
    kind:'arc',
    body,
    parent,
    ...(checkedRange ? { range:checkedRange } : {}),
    position:null,
    status:existing?.status ?? 'adopted',
    source:nextSource,
    revision:existing ? existing.revision + 1 : 1,
    dependencies:nextDependencies,
  }
  const entries = existing
    ? doc.entries.map(item => item === existing ? entry : item)
    : insertArcEntry(doc.entries, entry)
  return { ...doc, entries }
}

export function removeArc(doc, id) {
  const existing = arcEntries(doc).find(entry => entry.id === id)
  if (!existing) return doc
  const entries = doc.entries.filter(entry => entry !== existing).map(entry =>
    entry.parent === id ? { ...entry, parent:null, revision:entry.revision + 1 } : entry)
  return { ...doc, entries }
}

export function splitArc(doc, id, at) {
  const existing = arcEntries(doc).find(entry => entry.id === id)
  if (!existing) throw new RangeError('没有找到这个篇章')
  if (!existing.range) throw new RangeError('先给篇章定起止季集，再拆分')
  const cut = point(at, '拆分位置')
  if (comparePosition(cut, existing.range.start) <= 0 || comparePosition(cut, existing.range.end) >= 0)
    throw new RangeError('拆分位置要在本篇开始之后、结束之前')
  const values = parseArcBody(existing.body)
  if (!values) throw new RangeError('这个篇章原文件格式无法核对，原文已保留，不能自动拆分')
  const { name, ...fields } = values
  const first = setArc(doc, {
    id:existing.id, stageId:existing.parent, range:{ start:existing.range.start, end:cut }, name, fields,
    source:{ kind:'author' }, dependencies:existing.dependencies ?? [],
  })
  return setArc(first, {
    stageId:existing.parent, range:{ start:{ season:cut.season, episode:cut.episode + 1 }, end:existing.range.end }, name, fields,
    source:{ kind:'author' }, dependencies:[],
  })
}

export function mergeArcs(doc, firstId, secondId) {
  if (firstId === secondId) throw new RangeError('请选择两个相邻篇章再合并')
  const first = arcEntries(doc).find(entry => entry.id === firstId)
  const second = arcEntries(doc).find(entry => entry.id === secondId)
  if (!first || !second) throw new RangeError('没有找到要合并的篇章')
  if (!first.range || !second.range) throw new RangeError('先给两篇定起止季集，再合并')
  if ((first.parent ?? null) !== (second.parent ?? null)) throw new RangeError('只能合并同一阶段下的两篇')
  if (comparePosition(first.range.end, second.range.start) >= 0 ||
      first.range.end.season !== second.range.start.season ||
      first.range.end.episode + 1 !== second.range.start.episode)
    throw new RangeError('只能合并同季首尾相接的两篇，中间的空档或重叠要先由作者处理')
  const a = parseArcBody(first.body)
  const b = parseArcBody(second.body)
  if (!a || !b) throw new RangeError('要合并的篇章原文件格式无法核对，原文已保留')
  const fields = {}
  for (const def of ARC_FIELDS) {
    const left = a[def.key].trim()
    const right = b[def.key].trim()
    fields[def.key] = [left, right].filter(Boolean).filter((text, index, list) => list.indexOf(text) === index).join('\n')
  }
  const name = a.name.trim() ? a.name : b.name
  const next = setArc(doc, {
    id:first.id, stageId:first.parent, range:{ start:first.range.start, end:second.range.end }, name, fields,
    source:{ kind:'author' }, dependencies:first.dependencies ?? [],
  })
  const entries = next.entries.filter(entry => entry !== second).map(entry => {
    if (entry.layer === 'episode' && entry.kind === 'episode' && entry.parent === second.id)
      return { ...entry, parent:first.id, revision:entry.revision + 1 }
    return entry
  })
  return { ...next, entries }
}

export function episodeEntryAtPosition(doc, season, episode) {
  return (doc?.entries ?? []).find(entry => entry.layer === 'episode' && entry.kind === 'episode' &&
    entry.position?.season === season && entry.position?.episode === episode) ?? null
}

function attachedArcEntry(doc, episodeEntry) {
  if (!episodeEntry?.parent) return null
  return arcEntries(doc).find(entry => entry.id === episodeEntry.parent) ?? null
}

export function setEpisodeArc(doc, season, episode, arcId) {
  if (!positive(season) || !positive(episode)) throw new RangeError('请填写有效的季号和集号')
  const existing = episodeEntryAtPosition(doc, season, episode)
  if (!existing) throw new RangeError('这一集还没有已保存的集纲，先排集纲再挂到篇章')
  const currentArc = attachedArcEntry(doc, existing)
  if (arcId == null || arcId === '') {
    if (!currentArc) return doc
    return { ...doc, entries:doc.entries.map(entry => entry === existing
      ? { ...entry, parent:null, revision:entry.revision + 1 } : entry) }
  }
  const arc = arcEntries(doc).find(entry => entry.id === arcId)
  if (!arc) throw new RangeError('没有找到这个篇章')
  if (existing.parent === arc.id) return doc
  return { ...doc, entries:doc.entries.map(entry => entry === existing
    ? { ...entry, parent:arc.id, revision:entry.revision + 1 } : entry) }
}

export function arcEpisodes(doc, arcId) {
  return (doc?.entries ?? []).filter(entry => entry.layer === 'episode' && entry.kind === 'episode' &&
    entry.parent === arcId).sort((a, b) => comparePosition(a.position, b.position))
}

export function arcLookup(doc, season, episode) {
  if (!positive(season) || !positive(episode)) throw new RangeError('请填写有效的季号和集号')
  const position = { season, episode }
  const stage = stageLookup(doc, season, episode)
  const episodeEntry = episodeEntryAtPosition(doc, season, episode)
  const attached = attachedArcEntry(doc, episodeEntry)
  const matches = arcEntries(doc).filter(entry => entry.range && inRange(entry.range, position)).map(entry => ({
    entry,
    fields:parseArcBody(entry.body),
    atStart:comparePosition(position, entry.range.start) === 0,
    atEnd:comparePosition(position, entry.range.end) === 0,
  }))
  const sorted = arcEntries(doc).filter(entry => entry.range).sort((a, b) =>
    comparePosition(a.range.start, b.range.start) || comparePosition(a.range.end, b.range.end))
  const previous = [...sorted].reverse().find(entry => comparePosition(entry.range.end, position) < 0) ?? null
  const next = sorted.find(entry => comparePosition(entry.range.start, position) > 0) ?? null
  const state = matches.length === 0 ? 'gap' : matches.length > 1 ? 'overlap' : 'covered'
  const primary = attached ? {
    entry:attached,
    fields:parseArcBody(attached.body),
    covers:Boolean(attached.range && inRange(attached.range, position)),
    atEnd:Boolean(attached.range && comparePosition(position, attached.range.end) === 0),
  } : null
  const warnings = []
  if (primary && !primary.covers)
    warnings.push(`主要归属不符：本集集纲挂在「${arcName(primary.fields ?? { name:'' }, '未命名篇章')}」${primary.entry.range ? '（' + arcRangeText(primary.entry.range) + '）' : '（区间待定）'}，但不覆盖第 ${season} 季第 ${episode} 集。`)
  if (matches.length > 1 && !primary)
    warnings.push(`一集落入两篇：第 ${season} 季第 ${episode} 集同时在 ${matches.length} 个篇章区间内，主要归属由作者指定，不按列表先后自动选择。`)
  return {
    season, episode, position, stage, matches, state, episodeEntry,
    attached:primary, primary,
    previous:{ entry:previous, fields:previous ? parseArcBody(previous.body) : null },
    next:{ entry:next, fields:next ? parseArcBody(next.body) : null },
    warnings,
  }
}

function spanText(start, end) {
  return start.season === end.season
    ? `第 ${start.season} 季第 ${start.episode}–${end.episode} 集`
    : `第 ${start.season} 季第 ${start.episode} 集至第 ${end.season} 季第 ${end.episode} 集`
}

function rangeText(range) {
  return stageRangeText(range)
}

function label(entry) {
  return arcName(parseArcBody(entry.body) ?? { name:'' })
}

function addGapNotice(notices, stageLabel, from, to) {
  if (!from || !to || comparePosition(from, to) > 0) return
  if (from.season === to.season) {
    notices.push({ kind:'gap', text:`留空：所属阶段「${stageLabel}」第 ${from.season} 季第 ${from.episode}–${to.episode} 集没有篇章安排。` })
  } else {
    notices.push({ kind:'gap', text:`跨季衔接：所属阶段「${stageLabel}」第 ${from.season} 季第 ${from.episode} 集后接第 ${to.season} 季第 ${to.episode} 集，季长未定，请核对是否有空档。` })
  }
}

function stageGaps(doc, stageEntry, notices) {
  if (!stageEntry?.range) return
  const sName = stageName(parseStageBody(stageEntry.body) ?? { name:'' })
  const children = arcChildren(doc, stageEntry.id).filter(entry => entry.range).map(entry => {
    const start = comparePosition(entry.range.start, stageEntry.range.start) < 0 ? { ...stageEntry.range.start } : { ...entry.range.start }
    const end = comparePosition(entry.range.end, stageEntry.range.end) > 0 ? { ...stageEntry.range.end } : { ...entry.range.end }
    return { start, end }
  }).filter(item => comparePosition(item.start, item.end) <= 0)
    .sort((a, b) => comparePosition(a.start, b.start) || comparePosition(a.end, b.end))
  if (!children.length) {
    notices.push({ kind:'gap', text:`留空：所属阶段「${sName}」${rangeText(stageEntry.range)}还没有篇章安排。` })
    return
  }
  const merged = []
  for (const item of children) {
    const last = merged.at(-1)
    if (last && (comparePosition(item.start, last.end) <= 0 ||
        (item.start.season === last.end.season && item.start.episode <= last.end.episode + 1))) {
      if (comparePosition(item.end, last.end) > 0) last.end = item.end
    } else {
      merged.push({ start:{ ...item.start }, end:{ ...item.end } })
    }
  }
  const first = merged[0]
  if (comparePosition(first.start, stageEntry.range.start) > 0) {
    if (first.start.season === stageEntry.range.start.season && first.start.episode > stageEntry.range.start.episode + 1)
      addGapNotice(notices, sName, { season:first.start.season, episode:stageEntry.range.start.episode },
        { season:first.start.season, episode:first.start.episode - 1 })
    else if (first.start.season !== stageEntry.range.start.season)
      notices.push({ kind:'gap', text:`跨季衔接：所属阶段「${sName}」第 ${stageEntry.range.start.season} 季第 ${stageEntry.range.start.episode} 集后接第 ${first.start.season} 季第 ${first.start.episode} 集，季长未定，请核对是否有空档。` })
  }
  for (let index = 1; index < merged.length; index++) {
    const prev = merged[index - 1].end
    const next = merged[index].start
    if (prev.season === next.season && next.episode > prev.episode + 1)
      addGapNotice(notices, sName, { season:prev.season, episode:prev.episode + 1 }, { season:next.season, episode:next.episode - 1 })
    else if (prev.season !== next.season)
      notices.push({ kind:'gap', text:`跨季衔接：所属阶段「${sName}」第 ${prev.season} 季第 ${prev.episode} 集后接第 ${next.season} 季第 ${next.episode} 集，季长未定，请核对是否有空档。` })
  }
  const last = merged.at(-1).end
  if (comparePosition(last, stageEntry.range.end) < 0) {
    if (last.season === stageEntry.range.end.season && last.episode < stageEntry.range.end.episode)
      addGapNotice(notices, sName, { season:last.season, episode:last.episode + 1 },
        { season:stageEntry.range.end.season, episode:stageEntry.range.end.episode })
    else if (last.season !== stageEntry.range.end.season)
      notices.push({ kind:'gap', text:`跨季衔接：所属阶段「${sName}」第 ${last.season} 季第 ${last.episode} 集后接第 ${stageEntry.range.end.season} 季第 ${stageEntry.range.end.episode} 集，季长未定，请核对是否有空档。` })
  }
}

export function arcConflicts(doc, stageId = null) {
  const notices = []
  const arcs = arcEntries(doc)
  const byId = new Map(arcEntries(doc).map(entry => [entry.id, entry]))
  for (const entry of arcs) {
    const fields = parseArcBody(entry.body)
    const name = fields ? arcName(fields) : '未命名篇章'
    if (!fields) {
      notices.push({ kind:'broken', text:`原文无法核对：篇章「${name}」格式无法核对，原文已保留。` })
      continue
    }
    if (!entry.range) {
      notices.push({ kind:'blank', text:`留空：篇章「${name}」还没有起止季集。` })
    }
    if (!entry.parent) {
      notices.push({ kind:'blank', text:`未归属阶段：篇章「${name}」还没有所属阶段；仍可保存草稿，主要归属由作者指定。` })
    } else {
      const stage = stageOf(doc, entry.parent)
      if (!stage) {
        notices.push({ kind:'stage', text:`所属阶段缺失：篇章「${name}」引用的阶段已不存在，请重新选择所属阶段。` })
      } else if (entry.range) {
        if (!stage.range) {
          notices.push({ kind:'stage', text:`阶段区间留空：篇章「${name}」所属阶段「${stageName(parseStageBody(stage.body) ?? { name:'' })}」还没有起止季集，无法核对承接。` })
        } else if (comparePosition(entry.range.start, stage.range.start) < 0 || comparePosition(entry.range.end, stage.range.end) > 0) {
          notices.push({ kind:'stage', text:`跨越阶段边界：篇章「${name}」${rangeText(entry.range)}超出所属阶段「${stageName(parseStageBody(stage.body) ?? { name:'' })}」${rangeText(stage.range)}，请调整边界或所属阶段；未自动改期。` })
        }
      }
    }
  }
  const ranged = arcs.filter(entry => entry.range).map((entry, index) => ({
    entry, index, fields:parseArcBody(entry.body),
  }))
  for (let i = 0; i < ranged.length; i++) {
    for (let j = i + 1; j < ranged.length; j++) {
      const a = ranged[i], b = ranged[j]
      const start = comparePosition(a.entry.range.start, b.entry.range.start) >= 0 ? a.entry.range.start : b.entry.range.start
      const end = comparePosition(a.entry.range.end, b.entry.range.end) <= 0 ? a.entry.range.end : b.entry.range.end
      if (comparePosition(start, end) <= 0) {
        notices.push({
          kind:'overlap',
          text:`一集落入两篇：${spanText(start, end)}同时在「${label(a.entry)}」和「${label(b.entry)}」中，请由作者指定主要归属；不按列表先后自动选择。`,
        })
      }
    }
  }
  const byParent = new Map()
  for (const entry of arcs) {
    if (!entry.range) continue
    const key = entry.parent ?? '__none__'
    if (!byParent.has(key)) byParent.set(key, [])
    byParent.get(key).push(entry)
  }
  for (const group of byParent.values()) {
    for (let index = 1; index < group.length; index++) {
      const prev = group[index - 1], next = group[index]
      if (comparePosition(prev.range.start, next.range.start) > 0) {
        notices.push({
          kind:'order',
          text:`承接变化：「${label(prev)}」${rangeText(prev.range)}排在「${label(next)}」${rangeText(next.range)}之前，但季集区间在后；请核对前篇与后篇的承接顺序，未自动重排原稿。`,
        })
      }
    }
  }
  for (const entry of doc?.entries ?? []) {
    if (entry.layer !== 'episode' || entry.kind !== 'episode' || !entry.parent) continue
    const arc = byId.get(entry.parent)
    if (!arc || !entry.position) continue
    if (!arc.range || !inRange(arc.range, entry.position)) {
      notices.push({
        kind:'assignment',
        text:`主要归属不符：第 ${entry.position.season} 季第 ${entry.position.episode} 集集纲挂在「${label(arc)}」${arc.range ? '（' + rangeText(arc.range) + '）' : '（区间待定）'}，但本集不在该篇区间内。`,
      })
    }
  }
  const stages = stageEntries(doc)
  const hasAnyChildren = stages.some(stage => arcChildren(doc, stage.id).length > 0)
  if (stageId) {
    const stage = stages.find(entry => entry.id === stageId)
    if (stage) stageGaps(doc, stage, notices)
  } else {
    for (const stage of stages) {
      if (arcChildren(doc, stage.id).length > 0) stageGaps(doc, stage, notices)
    }
    if (!arcs.length && stages.length) {
      notices.push({ kind:'gap', text:'留空：还没有任何篇章安排。' })
    } else if (!stages.length && arcs.length) {
      notices.push({ kind:'blank', text:'还没有阶段；篇章可先存草稿，所属阶段留空。' })
    }
  }
  return { notices, arcs }
}

function parseJsonBody(body) {
  if (typeof body !== 'string' || !body.trim()) return null
  const trimmed = body.trim()
  const fenced = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed)
  try { return JSON.parse(fenced ? fenced[1] : trimmed) } catch { return null }
}

function checkedCandidateArc(value) {
  if (!isObject(value)) return null
  let range
  try { range = normalizeArcRange(value.range ?? { start:value.start, end:value.end }) } catch { return null }
  if (!range) return null
  const name = value.name ?? ''
  if (typeof name !== 'string') return null
  const rawFields = isObject(value.fields) ? value.fields : value
  const fields = blankFields()
  for (const def of ARC_FIELDS) {
    const raw = rawFields[def.key] ?? ''
    if (typeof raw !== 'string') return null
    fields[def.key] = raw
  }
  if (!ARC_FIELDS.some(def => nonempty(fields[def.key]))) return null
  return { name, fields, range }
}

export function parseArcCandidate(body) {
  const raw = parseJsonBody(body)
  if (!isObject(raw) || !Array.isArray(raw.arcs) || raw.arcs.length < 1 || raw.arcs.length > 12)
    return { ok:false, raw:typeof body === 'string' ? body : '' }
  const arcs = raw.arcs.map(checkedCandidateArc)
  if (arcs.some(item => !item)) return { ok:false, raw:typeof body === 'string' ? body : '' }
  return { ok:true, raw:typeof body === 'string' ? body : '', arcs }
}

export function applyArcSelection(doc, stageId, arcs, selected, options = {}) {
  if (!stageId || !stageOf(doc, stageId)) throw new RangeError('请先选择并保存一个阶段，再采用篇章候选')
  if (!Array.isArray(arcs)) throw new RangeError('篇章候选无法核对')
  const checked = arcs.map(checkedCandidateArc)
  if (checked.some(item => !item)) throw new RangeError('篇章候选无法核对')
  const allowed = new Set(selected.map(Number))
  let next = doc
  for (let index = 0; index < checked.length; index++) {
    if (!allowed.has(index)) continue
    const arc = checked[index]
    next = setArc(next, {
      stageId,
      range:arc.range,
      name:arc.name,
      fields:arc.fields,
      source:{ ...(options.source ?? {}), kind:'ai', operation:options.operation ?? options.source?.operation },
      dependencies:options.dependencies ?? [],
    })
  }
  return next
}

export function arcSummaryDependency(turn, project, season) {
  return (turn?.dependencies ?? []).find(dep => dep?.target?.project === project &&
    dep.target.season === season && dep.target.document === 'summary')
}

export function arcCandidateStatus(turn, { project, season, summaryRevision, mapRevision, mapOperation }) {
  if (!turn || turn.kind !== 'arc') return null
  if (turn.state === 'running') return { adoptable:false, adopted:false, reason:'正在构思候选。' }
  if (turn.state !== 'written')
    return { adoptable:false, adopted:false, reason:turn.state === 'stopped' ? '已停止 · 保留片段' : '上次没有收全 · 保留片段' }
  if (mapOperation && turn.operation === mapOperation)
    return { adoptable:false, adopted:true, reason:'已采用' }
  if (turn.base?.number !== mapRevision)
    return { adoptable:false, adopted:false, reason:'故事地图已有更新，这版候选仅供回看。' }
  const dep = arcSummaryDependency(turn, project, season)
  if (dep && dep.revision?.number !== summaryRevision)
    return { adoptable:false, adopted:false, reason:'灵感总结已有更新，这版候选仅供回看。' }
  return { adoptable:true, adopted:false, reason:'' }
}

export function arcLensView(doc, stageId, lens = 'all') {
  if (!LENS.has(lens)) throw new RangeError('没有这个查看线索')
  const stage = stageOf(doc, stageId)
  const stageValues = stage ? parseStageBody(stage.body) : null
  const arcs = (stageId ? arcChildren(doc, stageId) : arcEntries(doc)).filter(entry => entry.range)
    .sort((a, b) => comparePosition(a.range.start, b.range.start) || comparePosition(a.range.end, b.range.end))
    .map(entry => {
      const values = parseArcBody(entry.body)
      return {
        id:entry.id,
        revision:entry.revision,
        range:entry.range,
        name:values ? arcName(values) : '未命名篇章',
        broken:!values,
        fields:values ? ARC_FIELDS.filter(def => (lens === 'all' || def.lens === lens) && nonempty(values[def.key]))
          .map(def => ({ key:def.key, label:def.label, text:values[def.key] })) : [],
      }
    })
  const milestoneKey = { all:null, character:'character', plot:'event', emotion:'emotion' }[lens]
  const milestones = stageValues ? stageValues.milestones.flatMap((item, index) => {
    const keys = milestoneKey ? [milestoneKey] : ['event', 'character', 'emotion']
    const fields = keys.filter(key => nonempty(item[key])).map(key => ({
      key, label:{ event:'主要事件', character:'人物计划变化', emotion:'预期情感' }[key], text:item[key],
    }))
    return fields.length ? [{ index:index + 1, at:item.at, actual:item.actual, fields }] : []
  }) : []
  return { lens, arcs, milestones }
}