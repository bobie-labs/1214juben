export const MAP_FORMAT = 1
export const FIELD_DEFS = [
  { layer:'premise', kind:'core', label:'一句话前提' },
  { layer:'premise', kind:'world', label:'世界限制' },
  { layer:'premise', kind:'characters', label:'人物目标与关系起点' },
  { layer:'premise', kind:'conflict', label:'核心冲突' },
  { layer:'structure', kind:'endpoint', label:'指定终点' },
]
export const LAYERS = ['premise','structure','arc','episode','beat']
const STATUS = ['adopted','planned','done']
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const positive = value => Number.isSafeInteger(value) && value > 0 && value <= 4294967295
const text = value => typeof value === 'string' ? value.trim() : ''

function fail(what) {
  throw new RangeError('故事地图格式无法核对：' + what)
}

function normalizePosition(position) {
  if (position == null) return null
  if (!isObject(position) || Object.keys(position).some(key => !['season','episode'].includes(key)) ||
      !positive(position.season) || !positive(position.episode)) fail('季集位置')
  return { season:position.season, episode:position.episode }
}

function normalizeRange(range) {
  if (range == null) return null
  if (!isObject(range) || Object.keys(range).some(key => !['start','end'].includes(key))) fail('阶段区间')
  const start = normalizePosition(range.start)
  const end = normalizePosition(range.end)
  if (!start || !end || start.season > end.season ||
      (start.season === end.season && start.episode > end.episode)) fail('阶段区间')
  return { start, end }
}

function normalizeDependency(dep, project) {
  if (!isObject(dep) || !isObject(dep.target) || dep.target.project !== project ||
      (dep.target.entry !== undefined && (typeof dep.target.entry !== 'string' || !dep.target.entry.trim())) ||
      !isObject(dep.revision) || !Number.isSafeInteger(dep.revision.number) || dep.revision.number < 0)
    fail('依赖')
  const target = { project:dep.target.project }
  for (const key of ['season','episode','document','entry']) if (dep.target[key] !== undefined) target[key] = dep.target[key]
  return { target, revision:{ ...dep.revision } }
}

function normalizeSource(source) {
  if (!isObject(source) || typeof source.kind !== 'string' || !source.kind.trim()) fail('出处')
  return { ...source }
}

function normalizeEntry(entry, project) {
  if (!isObject(entry)) fail('条目')
  if (typeof entry.id !== 'string' || !entry.id.trim()) fail('条目编号')
  if (entry.project !== project) fail('作品身份')
  if (!LAYERS.includes(entry.layer)) fail('条目层次')
  if (typeof entry.kind !== 'string' || !entry.kind.trim()) fail('条目类型')
  if (typeof entry.body !== 'string' || !entry.body.trim()) fail('条目正文')
  if (entry.parent != null && (typeof entry.parent !== 'string' || !entry.parent.trim())) fail('上级条目')
  if (!STATUS.includes(entry.status)) fail('条目状态')
  if (!Number.isSafeInteger(entry.revision) || entry.revision <= 0) fail('条目修订')
  if (!Array.isArray(entry.dependencies)) fail('条目依赖')
  const range = normalizeRange(entry.range)
  return {
    id:entry.id,
    project:entry.project,
    layer:entry.layer,
    kind:entry.kind,
    body:entry.body,
    parent:entry.parent ?? null,
    ...(range ? { range } : {}),
    position:normalizePosition(entry.position),
    status:entry.status,
    source:normalizeSource(entry.source),
    revision:entry.revision,
    dependencies:entry.dependencies.map(dep => normalizeDependency(dep, project)),
  }
}

export function entryMeaning(entry) {
  if (!entry) return ''
  let body = entry.body.trim()
  try {
    const parsed = JSON.parse(body)
    if (isObject(parsed)) {
      const copy = { ...parsed }
      delete copy.name
      delete copy.title
      body = JSON.stringify(copy)
    }
  } catch {}
  return JSON.stringify({
    layer:entry.layer, kind:entry.kind, parent:entry.parent,
    position:entry.position ?? null, range:entry.range ?? null,
    dependencies:entry.dependencies.map(dep => ({
      target:dep.target, number:dep.revision?.number ?? null,
    })),
    body,
  })
}

export function setEntryDependencies(doc, entryId, dependencies) {
  const checked = parseMap(JSON.stringify(doc), doc.project)
  if (!checked.entries.some(entry => entry.id === entryId)) throw new RangeError('没有这个条目')
  const next = dependencies.map(dep => normalizeDependency(dep, doc.project))
  return {
    ...checked,
    entries:checked.entries.map(entry => {
      if (entry.id !== entryId) return entry
      if (JSON.stringify(entry.dependencies) === JSON.stringify(next)) return entry
      return { ...entry, revision:entry.revision + 1, dependencies:next }
    }),
  }
}

export function mergeSaveDependencies(current, added) {
  const merged = []
  const index = new Map()
  const keyOf = dep => JSON.stringify([
    dep?.target?.project ?? null, dep?.target?.season ?? null,
    dep?.target?.episode ?? null, dep?.target?.document ?? null,
    dep?.target?.entry ?? null,
  ])
  for (const dep of [...(current ?? []), ...(added ?? [])]) {
    if (!dep?.target?.project) continue
    const key = keyOf(dep)
    if (index.has(key)) merged[index.get(key)] = { ...merged[index.get(key)], ...dep }
    else {
      index.set(key, merged.length)
      merged.push(dep)
    }
  }
  return merged
}

export function emptyMap(project) {
  return { format:MAP_FORMAT, project, entries:[] }
}

export function parseMap(value, project) {
  if (typeof value !== 'string') fail('文本')
  if (!value.trim()) return emptyMap(project)
  let raw
  try { raw = JSON.parse(value) } catch { fail('不是有效的故事地图') }
  if (!isObject(raw) || raw.format !== MAP_FORMAT || raw.project !== project || !Array.isArray(raw.entries))
    fail('作品身份或格式')
  const entries = raw.entries.map(entry => normalizeEntry(entry, project))
  const ids = new Set()
  for (const entry of entries) {
    if (ids.has(entry.id)) fail('条目编号重复')
    ids.add(entry.id)
  }
  for (const entry of entries) {
    if (entry.parent !== null && (entry.parent === entry.id || !ids.has(entry.parent))) fail('上级条目')
  }
  return { format:MAP_FORMAT, project, entries }
}

function sortEntries(entries) {
  const order = new Map(FIELD_DEFS.map((def, index) => [def.layer + '/' + def.kind, index]))
  return entries.map((entry, index) => ({ entry, index }))
    .sort((a, b) => {
      const left = order.get(a.entry.layer + '/' + a.entry.kind) ?? FIELD_DEFS.length + a.index
      const right = order.get(b.entry.layer + '/' + b.entry.kind) ?? FIELD_DEFS.length + b.index
      return left - right
    }).map(item => item.entry)
}

export function serializeMap(doc, project = doc?.project) {
  const checked = parseMap(JSON.stringify(doc), project)
  return JSON.stringify({ format:MAP_FORMAT, project:checked.project, entries:sortEntries(checked.entries) })
}

export function fieldEntry(doc, kind) {
  const def = FIELD_DEFS.find(item => item.kind === kind)
  if (!def || !doc) return
  return doc.entries.find(entry => entry.layer === def.layer && entry.kind === def.kind)
}

export function fieldValue(doc, kind) {
  return fieldEntry(doc, kind)?.body ?? ''
}

export function setField(doc, kind, body, options = {}) {
  const def = FIELD_DEFS.find(item => item.kind === kind)
  if (!def) throw new RangeError('没有这个前提位置')
  if (typeof body !== 'string') throw new RangeError('前提正文必须是文字')
  const existing = fieldEntry(doc, kind)
  const position = kind === 'endpoint' ? normalizePosition(options.position ?? null) : null
  if (!body.trim()) {
    if (!existing) return doc
    return { ...doc, entries:doc.entries.filter(entry => entry !== existing) }
  }
  const changed = !existing || existing.body !== body ||
    JSON.stringify(existing.position) !== JSON.stringify(position)
  if (!changed) return doc
  const source = options.source !== undefined ? normalizeSource(options.source) : existing?.source ?? { kind:'author' }
  const dependencies = options.dependencies !== undefined
    ? options.dependencies.map(dep => normalizeDependency(dep, doc.project))
    : existing?.dependencies ?? []
  const entry = {
    id:existing?.id ?? globalThis.crypto.randomUUID(),
    project:doc.project,
    layer:def.layer,
    kind:def.kind,
    body,
    parent:existing?.parent ?? null,
    position,
    status:existing?.status ?? 'adopted',
    source,
    revision:existing ? existing.revision + 1 : 1,
    dependencies,
  }
  const entries = existing ? doc.entries.map(item => item === existing ? entry : item) : [...doc.entries, entry]
  return { ...doc, entries }
}

export function applyDirection(doc, direction, { operation, source, dependencies = [] } = {}) {
  if (!isObject(direction)) throw new RangeError('候选方向无法核对')
  let next = doc
  const prem = { ...(source ?? {}), kind:'ai', operation }
  const fields = [
    ['core', direction.premise ?? direction.core],
    ['world', direction.world],
    ['characters', direction.characters],
    ['conflict', direction.conflict],
  ]
  for (const [kind, value] of fields) {
    next = setField(next, kind, typeof value === 'string' ? value : '', { source:prem, dependencies })
  }
  return next
}

function direction(value) {
  if (!isObject(value)) return null
  const choice = typeof value.choice === 'string' ? value.choice.trim() : ''
  if (!choice) return null
  const result = { choice }
  let filled = false
  for (const [key, names] of [['premise',['premise','core']],['world',['world']],
    ['characters',['characters']],['conflict',['conflict']]]) {
    const raw = names.map(name => value[name]).find(item => item !== undefined)
    if (raw !== undefined && typeof raw !== 'string') return null
    result[key] = (raw ?? '').trim()
    if (result[key]) filled = true
  }
  return filled ? result : null
}

export function parsePremiseCandidate(body) {
  if (typeof body !== 'string' || !body.trim()) return { ok:false, raw:typeof body === 'string' ? body : '' }
  const trimmed = body.trim()
  const fenced = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed)
  let raw
  try { raw = JSON.parse(fenced ? fenced[1] : trimmed) } catch { return { ok:false, raw:body } }
  if (!isObject(raw) || !Array.isArray(raw.directions) || raw.directions.length < 1 || raw.directions.length > 5)
    return { ok:false, raw:body }
  const directions = raw.directions.map(direction)
  if (directions.some(item => !item)) return { ok:false, raw:body }
  return { ok:true, raw:body, directions }
}

export function summaryDependency(turn, project, season) {
  return (turn?.dependencies ?? []).find(dep => dep?.target?.project === project &&
    dep.target.season === season && dep.target.document === 'summary')
}

export function candidateStatus(turn, { project, season, summaryRevision, mapRevision, mapOperation }) {
  if (!turn || turn.kind !== 'premise') return null
  if (turn.state === 'running') return { adoptable:false, adopted:false, reason:'正在构思候选。' }
  if (turn.state !== 'written')
    return { adoptable:false, adopted:false, reason:turn.state === 'stopped' ? '已停止 · 保留片段' : '上次没有收全 · 保留片段' }
  if (mapOperation && turn.operation === mapOperation)
    return { adoptable:false, adopted:true, reason:'已采用' }
  if (turn.base?.number !== mapRevision)
    return { adoptable:false, adopted:false, reason:'故事地图已有更新，这版候选仅供回看。' }
  const dep = summaryDependency(turn, project, season)
  if (dep && dep.revision?.number !== summaryRevision)
    return { adoptable:false, adopted:false, reason:'灵感总结已有更新，这版候选仅供回看。' }
  return { adoptable:true, adopted:false, reason:'' }
}

export function mapHistoryText(value, project) {
  try {
    const doc = parseMap(value, project)
    if (!doc.entries.length) return '（尚无内容）'
    return doc.entries.map(entry => {
      const label = FIELD_DEFS.find(def => def.layer === entry.layer && def.kind === entry.kind)?.label ??
        (entry.layer === 'structure' && entry.kind === 'stage' ? '阶段' :
          entry.layer === 'arc' && entry.kind === 'arc' ? '篇章' : entry.kind)
      const pos = entry.range
        ? `（第 ${entry.range.start.season} 季第 ${entry.range.start.episode} 集至第 ${entry.range.end.season} 季第 ${entry.range.end.episode} 集）`
        : entry.position ? `（第 ${entry.position.season} 季第 ${entry.position.episode} 集）` : ''
      return `【${label}】${pos}\n${entry.body}`
    }).join('\n\n')
  } catch { return value }
}