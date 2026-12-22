import { fieldEntry } from './story-map-core.mjs'

export const STAGE_FIELDS = [
  { key:'goal', label:'阶段目标' },
  { key:'turns', label:'关键转折' },
  { key:'completion', label:'完成标志' },
  { key:'promise', label:'长线承诺' },
  { key:'unfinished', label:'未竟事项' },
  { key:'next', label:'后续承接' },
]
export const MILESTONE_FIELDS = [
  { key:'event', label:'主要事件' },
  { key:'character', label:'人物计划变化' },
  { key:'emotion', label:'预期情感' },
]
export const PROGRESS_OPTIONS = [
  { key:'pending', label:'未验证' },
  { key:'partial', label:'部分达成' },
  { key:'done', label:'已达成' },
  { key:'unmet', label:'未兑现' },
]
const PROGRESS = new Set(PROGRESS_OPTIONS.map(option => option.key))
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const positive = value => Number.isSafeInteger(value) && value > 0 && value <= 4294967295
const nonempty = value => typeof value === 'string' && value.trim().length > 0

export function comparePosition(a, b) {
  return a.season !== b.season ? a.season - b.season : a.episode - b.episode
}

function point(value, label) {
  if (!isObject(value) || !positive(value.season) || !positive(value.episode)) throw new RangeError(label + '无效')
  return { season:value.season, episode:value.episode }
}

export function normalizeStageRange(range) {
  if (!isObject(range)) throw new RangeError('阶段起止季集无效')
  const start = point(range.start, '阶段开始位置')
  const end = point(range.end, '阶段结束位置')
  if (comparePosition(start, end) > 0) throw new RangeError('阶段开始不能晚于结束')
  return { start, end }
}

function blankFields() {
  return Object.fromEntries(STAGE_FIELDS.map(def => [def.key, '']))
}

function normalizeMilestone(value) {
  if (!isObject(value)) return null
  const milestone = {}
  for (const def of MILESTONE_FIELDS) {
    const raw = value[def.key] ?? ''
    if (typeof raw !== 'string') return null
    milestone[def.key] = raw
  }
  const actual = value.actual ?? 'pending'
  if (!PROGRESS.has(actual)) return null
  const actualNote = value.actualNote ?? ''
  if (typeof actualNote !== 'string') return null
  let at = null
  if (value.at != null) {
    if (!isObject(value.at) || !positive(value.at.season) || !positive(value.at.episode)) return null
    at = { season:value.at.season, episode:value.at.episode }
  }
  return { ...milestone, actual, actualNote, at }
}

export function parseStageBody(body) {
  if (typeof body !== 'string' || !body.trim()) return null
  let raw
  try { raw = JSON.parse(body) } catch { return null }
  if (!isObject(raw)) return null
  const name = raw.name ?? ''
  if (typeof name !== 'string') return null
  const fields = blankFields()
  for (const def of STAGE_FIELDS) {
    const value = raw[def.key] ?? ''
    if (typeof value !== 'string') return null
    fields[def.key] = value
  }
  const progress = raw.progress ?? 'pending'
  if (!PROGRESS.has(progress)) return null
  const rawMilestones = raw.milestones ?? []
  if (!Array.isArray(rawMilestones)) return null
  const milestones = rawMilestones.map(normalizeMilestone)
  if (milestones.some(item => !item)) return null
  return { name, ...fields, progress, milestones }
}

function serializeStageBody(values) {
  return JSON.stringify({
    name:values.name,
    ...Object.fromEntries(STAGE_FIELDS.map(def => [def.key, values.fields[def.key] ?? ''])),
    progress:values.progress,
    milestones:values.milestones,
  })
}

export function stageEntries(doc) {
  return (doc?.entries ?? []).filter(entry => entry.layer === 'structure' && entry.kind === 'stage')
}

export function stageName(stage, fallback = '未命名阶段') {
  const name = typeof stage?.name === 'string' ? stage.name : stage?.fields?.name
  return name?.trim() || fallback
}

export function setStage(doc, { id, range, name = '', fields = {}, progress = 'pending', milestones = [],
  source, dependencies }) {
  const checkedRange = normalizeStageRange(range)
  if (typeof name !== 'string') throw new RangeError('阶段名称必须是文字')
  if (!isObject(fields)) throw new RangeError('阶段内容格式无效')
  const normalized = blankFields()
  for (const def of STAGE_FIELDS) {
    const value = fields[def.key] ?? ''
    if (typeof value !== 'string') throw new RangeError('阶段里的' + def.label + '必须是文字')
    normalized[def.key] = value
  }
  if (!PROGRESS.has(progress)) throw new RangeError('阶段达成状态无效')
  if (!Array.isArray(milestones)) throw new RangeError('阶段里程碑必须是列表')
  const checkedMilestones = milestones.map(normalizeMilestone)
  if (checkedMilestones.some(item => !item)) throw new RangeError('阶段里程碑格式无效')
  const existing = id ? doc.entries.find(entry => entry.id === id && entry.layer === 'structure' && entry.kind === 'stage') : null
  if (id && !existing) throw new RangeError('没有找到这个阶段')
  const body = serializeStageBody({
    name, fields:normalized, progress, milestones:checkedMilestones,
  })
  const nextSource = source ?? existing?.source ?? { kind:'author' }
  const nextDependencies = dependencies !== undefined ? dependencies : existing?.dependencies ?? []
  if (existing && existing.body === body && JSON.stringify(existing.range) === JSON.stringify(checkedRange) &&
      JSON.stringify(existing.source) === JSON.stringify(nextSource) &&
      JSON.stringify(existing.dependencies) === JSON.stringify(nextDependencies)) return doc
  const entry = {
    id:existing?.id ?? globalThis.crypto.randomUUID(),
    project:doc.project,
    layer:'structure',
    kind:'stage',
    body,
    parent:null,
    range:checkedRange,
    position:null,
    status:existing?.status ?? 'adopted',
    source:nextSource,
    revision:existing ? existing.revision + 1 : 1,
    dependencies:nextDependencies,
  }
  const entries = existing ? doc.entries.map(item => item === existing ? entry : item) : [...doc.entries, entry]
  return { ...doc, entries }
}

export function removeStage(doc, id) {
  const existing = doc.entries.find(entry => entry.id === id && entry.layer === 'structure' && entry.kind === 'stage')
  if (!existing) return doc
  const entries = doc.entries.filter(entry => entry !== existing).map(entry =>
    entry.parent === id ? { ...entry, parent:null, revision:entry.revision + 1 } : entry)
  return { ...doc, entries }
}

export function inRange(range, position) {
  const { start, end } = range
  return comparePosition(position, start) >= 0 && comparePosition(position, end) <= 0
}

export function stageLookup(doc, season, episode) {
  if (!positive(season) || !positive(episode)) throw new RangeError('请填写有效的季号和集号')
  const position = { season, episode }
  const matches = stageEntries(doc).filter(entry => entry.range && inRange(entry.range, position)).map(entry => ({
    entry,
    fields:parseStageBody(entry.body),
    atStart:comparePosition(position, entry.range.start) === 0,
    atEnd:comparePosition(position, entry.range.end) === 0,
  }))
  const state = matches.length === 0 ? 'gap' : matches.length > 1 ? 'overlap' : 'covered'
  return { state, matches }
}

function label(entry) {
  const fields = parseStageBody(entry.body)
  return fields ? stageName(fields) : '未命名阶段'
}

function rangeText(range) {
  return `第 ${range.start.season} 季第 ${range.start.episode} 集至第 ${range.end.season} 季第 ${range.end.episode} 集`
}

function spanText(start, end) {
  return start.season === end.season
    ? `第 ${start.season} 季第 ${start.episode}–${end.episode} 集`
    : `第 ${start.season} 季第 ${start.episode} 集至第 ${end.season} 季第 ${end.episode} 集`
}

export function stageCoverage(doc) {
  const notices = []
  const stages = stageEntries(doc).filter(entry => entry.range)
    .sort((a, b) => comparePosition(a.range.start, b.range.start) || comparePosition(a.range.end, b.range.end))
  for (let index = 1; index < stages.length; index++) {
    const previous = stages[index - 1]
    const next = stages[index]
    if (comparePosition(next.range.start, previous.range.end) <= 0) {
      const start = comparePosition(next.range.start, previous.range.start) > 0 ? next.range.start : previous.range.start
      const end = comparePosition(next.range.end, previous.range.end) < 0 ? next.range.end : previous.range.end
      notices.push({
        kind:'overlap',
        text:`重叠：${spanText(start, end)}同时在「${label(previous)}」和「${label(next)}」中，请明确安排。`,
      })
    } else if (next.range.start.season === previous.range.end.season && next.range.start.episode > previous.range.end.episode + 1) {
      notices.push({
        kind:'gap',
        text:`空档：第 ${previous.range.end.season} 季第 ${previous.range.end.episode + 1}–${next.range.start.episode - 1} 集没有阶段。`,
      })
    } else if (next.range.start.season !== previous.range.end.season) {
      notices.push({
        kind:'gap',
        text:`跨季衔接：第 ${previous.range.end.season} 季第 ${previous.range.end.episode} 集后接第 ${next.range.start.season} 季第 ${next.range.start.episode} 集，季长未定，请核对是否有空档。`,
      })
    }
  }
  const endpoint = fieldEntry(doc, 'endpoint')
  if (!endpoint || !nonempty(endpoint.body)) {
    notices.push({ kind:'endpoint', text:'未定终点：指定终点尚未填写。' })
  } else if (!endpoint.position) {
    notices.push({ kind:'endpoint', text:'未定终点：指定终点只写了方向，没有定最迟完成集号。' })
  } else {
    const position = endpoint.position
    if (stages.length) {
      const covered = stages.some(stage => inRange(stage.range, position))
      if (!covered) {
        const last = [...stages].sort((a, b) => comparePosition(a.range.end, b.range.end)).at(-1)
        if (comparePosition(position, last.range.end) > 0) {
          if (position.season === last.range.end.season)
            notices.push({ kind:'gap', text:`空档：第 ${last.range.end.season} 季第 ${last.range.end.episode + 1}–${position.episode} 集直到指定终点没有阶段。` })
          else
            notices.push({ kind:'gap', text:`未覆盖：最后一个阶段在${rangeText({ start:last.range.start, end:last.range.end })}结束，指定终点在第 ${position.season} 季第 ${position.episode} 集。` })
        } else {
          notices.push({ kind:'gap', text:`指定终点不在任何阶段内：第 ${position.season} 季第 ${position.episode} 集。` })
        }
      }
      const beyond = stages.find(stage => comparePosition(stage.range.end, position) > 0)
      if (beyond) {
        notices.push({
          kind:'endpoint',
          text:`阶段超出指定终点：「${label(beyond)}」到第 ${beyond.range.end.season} 季第 ${beyond.range.end.episode} 集，晚于指定终点第 ${position.season} 季第 ${position.episode} 集；未自动改期。`,
        })
      }
    }
  }
  return { notices, stages }
}

function parseJsonBody(body) {
  if (typeof body !== 'string' || !body.trim()) return null
  const trimmed = body.trim()
  const fenced = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed)
  try { return JSON.parse(fenced ? fenced[1] : trimmed) } catch { return null }
}

function candidateMilestone(value) {
  if (!isObject(value)) return null
  const milestone = normalizeMilestone(value)
  if (!milestone) return null
  if (!MILESTONE_FIELDS.some(def => nonempty(milestone[def.key]))) return null
  return { ...milestone, actual:'pending', actualNote:'' }
}

function checkedStage(stage) {
  if (!isObject(stage)) return null
  let range
  try { range = normalizeStageRange(stage.range ?? { start:stage.start, end:stage.end }) } catch { return null }
  const name = stage.name ?? ''
  if (typeof name !== 'string') return null
  const rawFields = isObject(stage.fields) ? stage.fields : stage
  const fields = blankFields()
  for (const def of STAGE_FIELDS) {
    const raw = rawFields[def.key] ?? ''
    if (typeof raw !== 'string') return null
    fields[def.key] = raw
  }
  if (!STAGE_FIELDS.some(def => nonempty(fields[def.key]))) return null
  const progress = stage.progress ?? 'pending'
  if (!PROGRESS.has(progress)) return null
  let milestones = []
  if (stage.milestones !== undefined) {
    if (!Array.isArray(stage.milestones)) return null
    milestones = stage.milestones.map(candidateMilestone)
    if (milestones.some(item => !item)) return null
  }
  return { name, fields, progress, milestones, range }
}

export function parseStageCandidate(body) {
  const raw = parseJsonBody(body)
  if (!isObject(raw) || !Array.isArray(raw.stages) || raw.stages.length < 1 || raw.stages.length > 12)
    return { ok:false, raw:typeof body === 'string' ? body : '' }
  const stages = raw.stages.map(checkedStage)
  if (stages.some(item => !item)) return { ok:false, raw:typeof body === 'string' ? body : '' }
  return { ok:true, raw:typeof body === 'string' ? body : '', stages }
}

export function applyStageSelection(doc, stages, selected, options = {}) {
  if (!Array.isArray(stages)) throw new RangeError('阶段候选无法核对')
  const checked = stages.map(stage => {
    const normalized = checkedStage(stage)
    return normalized && { ...normalized, progress:'pending', milestones:normalized.milestones.map(item => ({
      ...item, actual:'pending', actualNote:'',
    })) }
  })
  if (checked.some(item => !item)) throw new RangeError('阶段候选无法核对')
  const allowed = new Set(selected.map(Number))
  let next = doc
  for (let index = 0; index < checked.length; index++) {
    if (!allowed.has(index)) continue
    const stage = checked[index]
    next = setStage(next, {
      name:stage.name,
      fields:stage.fields,
      range:stage.range,
      progress:'pending',
      milestones:stage.milestones,
      source:{ ...(options.source ?? {}), kind:'ai', operation:options.operation ?? options.source?.operation },
      dependencies:options.dependencies ?? [],
    })
  }
  return next
}

export function stageSummaryDependency(turn, project, season) {
  return (turn?.dependencies ?? []).find(dep => dep?.target?.project === project &&
    dep.target.season === season && dep.target.document === 'summary')
}

export function stageCandidateStatus(turn, { project, season, summaryRevision, mapRevision, mapOperation }) {
  if (!turn || turn.kind !== 'structure') return null
  if (turn.state === 'running') return { adoptable:false, adopted:false, reason:'正在构思候选。' }
  if (turn.state !== 'written')
    return { adoptable:false, adopted:false, reason:turn.state === 'stopped' ? '已停止 · 保留片段' : '上次没有收全 · 保留片段' }
  if (mapOperation && turn.operation === mapOperation)
    return { adoptable:false, adopted:true, reason:'已采用' }
  if (turn.base?.number !== mapRevision)
    return { adoptable:false, adopted:false, reason:'故事地图已有更新，这版候选仅供回看。' }
  const dep = stageSummaryDependency(turn, project, season)
  if (dep && dep.revision?.number !== summaryRevision)
    return { adoptable:false, adopted:false, reason:'灵感总结已有更新，这版候选仅供回看。' }
  return { adoptable:true, adopted:false, reason:'' }
}

export function stageRangeText(range) {
  return rangeText(range)
}