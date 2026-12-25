import { candidateStatus } from './candidate-core.mjs'
import { FIELD_DEFS, fieldEntry, parseMap } from './story-map-core.mjs'
import { stageLookup } from './structure-core.mjs'
import { ARC_FIELDS, arcName, boundArcAt, parseArcBody } from './arc-core.mjs'

export const EPISODE_FIELDS = [
  { key:'from', label:'承接' },
  { key:'action', label:'本集行动' },
  { key:'result', label:'可观察结果' },
  { key:'defer', label:'暂留事项' },
  { key:'constraint', label:'后续约束' },
]
export const BEAT_FIELDS = [
  { key:'content', label:'动作与反应' },
  { key:'audience', label:'观众知道 / 看见' },
  { key:'known', label:'人物知情' },
  { key:'choice', label:'选择或情感变化' },
  { key:'knowledgeChange', label:'知情变化' },
  { key:'authSource', label:'授权来源' },
  { key:'authAction', label:'获批动作' },
]
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const positive = value => Number.isSafeInteger(value) && value > 0 && value <= 4294967295
const nonempty = value => typeof value === 'string' && value.trim().length > 0
const textOf = value => typeof value === 'string' ? value.trim() : ''

function position(season, episode) {
  if (!positive(season) || !positive(episode)) throw new RangeError('请写有效的季号和集号')
  return { season, episode }
}

function blankFields(defs) {
  return Object.fromEntries(defs.map(def => [def.key, '']))
}

function normalizeFields(value, defs, label, { allowEmpty = false } = {}) {
  if (!isObject(value)) throw new RangeError(label + '格式无法核对')
  const fields = {}
  for (const def of defs) {
    const raw = value[def.key] ?? ''
    if (typeof raw !== 'string') throw new RangeError(label + '里的' + def.label + '必须是文字')
    fields[def.key] = raw
  }
  if (!allowEmpty && !defs.some(def => nonempty(fields[def.key]))) throw new RangeError(label + '至少写一项')
  return fields
}

export function parseEpisodeBody(body) {
  if (typeof body !== 'string' || !body.trim()) return null
  let raw
  try { raw = JSON.parse(body) } catch { return null }
  if (!isObject(raw)) return null
  if (raw.blank === true) {
    for (const def of EPISODE_FIELDS)
      if (raw[def.key] !== undefined && (typeof raw[def.key] !== 'string' || raw[def.key].trim()))
        return null
    return { blank:true, ...blankFields(EPISODE_FIELDS) }
  }
  if (raw.blank !== undefined && raw.blank !== false) return null
  const fields = { blank:false, ...blankFields(EPISODE_FIELDS) }
  for (const def of EPISODE_FIELDS) {
    const value = raw[def.key] ?? ''
    if (typeof value !== 'string') return null
    fields[def.key] = value
  }
  return EPISODE_FIELDS.some(def => nonempty(fields[def.key])) ? fields : null
}

export function parseBeatBody(body) {
  if (typeof body !== 'string' || !body.trim()) return null
  let raw
  try { raw = JSON.parse(body) } catch { return null }
  if (!isObject(raw)) return null
  const fields = blankFields(BEAT_FIELDS)
  for (const def of BEAT_FIELDS) {
    const value = raw[def.key] ?? ''
    if (typeof value !== 'string') return null
    fields[def.key] = value
  }
  return BEAT_FIELDS.some(def => nonempty(fields[def.key])) ? fields : null
}

function serializeFields(fields, defs) {
  return JSON.stringify(Object.fromEntries(defs.map(def => [def.key, fields[def.key] ?? ''])))
}

export function episodeEntryAt(doc, season, episode) {
  position(season, episode)
  return doc?.entries?.find(entry => entry.layer === 'episode' && entry.kind === 'episode' &&
    entry.position?.season === season && entry.position?.episode === episode) ?? null
}

export function episodeEntries(doc, season) {
  if (!doc?.entries) return []
  return doc.entries.filter(entry => entry.layer === 'episode' && entry.kind === 'episode' &&
    (!season || entry.position?.season === season))
}

export function episodeFields(entry) {
  return entry ? parseEpisodeBody(entry.body) : null
}

export function beatEntries(doc, episodeId) {
  if (!doc?.entries) return []
  return doc.entries.filter(entry => entry.layer === 'beat' && entry.kind === 'beat' && entry.parent === episodeId)
}

export function beatFields(entry) {
  return entry ? parseBeatBody(entry.body) : null
}

function compactFields(fields, defs) {
  return Object.fromEntries(defs.flatMap(def => {
    const value = fields?.[def.key]?.trim()
    return value ? [[def.key, fields[def.key]]] : []
  }))
}

// 单场知情变化逐行读「角色：原状态→后状态（触发依据）」；不合的行记错误并保留原文与行号。
function knowledgeRecord(line) {
  const separator = line.indexOf('：')
  if (separator < 0) return { reason:'missing-separator' }
  const who = line.slice(0, separator).trim()
  const rest = line.slice(separator + 1)
  const arrow = rest.indexOf('→')
  if (arrow < 0) return { reason:'missing-arrow' }
  const from = rest.slice(0, arrow).trim()
  const tail = rest.slice(arrow + 1)
  const open = tail.indexOf('（')
  const close = tail.lastIndexOf('）')
  if (open < 0 || close < open) return { reason:'missing-trigger' }
  const to = tail.slice(0, open).trim()
  const trigger = tail.slice(open + 1, close).trim()
  if (!trigger) return { reason:'missing-trigger' }
  if (!who || !from || !to || tail.slice(close + 1).trim()) return { reason:'invalid-line' }
  return { record:{ who, from, to, trigger } }
}

export function parseKnowledgeChange(text) {
  if (typeof text !== 'string' || !text.trim())
    return { provided:false, valid:true, records:[], errors:[] }
  const records = []
  const errors = []
  text.split(/\r?\n/).forEach((line, index) => {
    if (!line.trim()) return
    const parsed = knowledgeRecord(line)
    if (parsed.record) records.push(parsed.record)
    else errors.push({ line:index + 1, text:line, reason:parsed.reason })
  })
  return { provided:true, valid:errors.length === 0, records, errors }
}

// 获批动作须整句或完整分句等值：短子串不算获批，免得小动作套大动作。
const CLAUSE_BREAK = /[，；;、!！?？。](?:\s*[，；;、!！?？。])*|\r?\n/

function clausesOf(text) {
  return text.split(CLAUSE_BREAK).map(part => part.trim()).filter(Boolean)
}

// 授权只判定不拦截：来源与动作都写清、且获批动作整句或整分句落在本场动作里才算获批。
export function authorizationOf(fields) {
  const source = textOf(fields?.authSource)
  const action = textOf(fields?.authAction)
  if (!source && !action)
    return { provided:false, granted:false, source:'', action:'', reason:'not-provided' }
  if (!source)
    return { provided:true, granted:false, source:'', action, reason:'missing-source' }
  if (!action)
    return { provided:true, granted:false, source, action:'', reason:'missing-action' }
  const wanted = action.replace(/\s+/g, '')
  const matched = [fields?.content, fields?.choice].some(text => {
    const whole = textOf(text)
    if (!whole) return false
    if (whole.replace(/\s+/g, '') === wanted) return true
    return clausesOf(whole).some(clause => clause.replace(/\s+/g, '') === wanted)
  })
  return { provided:true, granted:matched, source, action, reason:matched ? 'granted' : 'action-mismatch' }
}

// One scene builder for both writing routes: order follows the given bodies,
// empty scenes are skipped, and the extra keys appear only when the scene has
// the matching content so old cards stay byte-identical.
export function beatScenes(bodies) {
  if (!Array.isArray(bodies)) return []
  return bodies.flatMap((body, index) => {
    const values = parseBeatBody(body)
    if (!values) return []
    const picked = compactFields(values, BEAT_FIELDS)
    if (!Object.keys(picked).length) return []
    const scene = { order:index + 1, ...picked }
    if (textOf(values.authSource) || textOf(values.authAction)) scene.authorization = authorizationOf(values)
    const knowledge = parseKnowledgeChange(values.knowledgeChange)
    if (knowledge.errors.length) scene.knowledgeChangeIssues = knowledge.errors
    return [scene]
  })
}

// One focused view of the adopted map for writing: premise, endpoint, this episode's
// task, ordered scenes and only the explicitly attached arc/stage boundaries.
export function episodeWritingPlan(doc, season, episode) {
  if (!doc?.entries?.length) return null
  const pos = position(season, episode)
  const entry = episodeEntryAt(doc, pos.season, pos.episode)
  const fields = entry ? episodeFields(entry) : null
  if (entry && !fields) return null
  const premise = FIELD_DEFS
    .filter(def => def.layer === 'premise')
    .flatMap(def => {
      const value = fieldEntry(doc, def.kind)?.body
      return value?.trim() ? [{ label:def.label, text:value }] : []
    })
  const endpointEntry = fieldEntry(doc, 'endpoint')
  const endpoint = endpointEntry?.body?.trim() ? {
    label:'指定终点', text:endpointEntry.body,
    ...(endpointEntry.position ? { position:endpointEntry.position } : {}),
  } : null
  const scenes = entry && fields && !fields.blank
    ? beatScenes(beatEntries(doc, entry.id).map(beat => beat.body))
    : []
  const upstream = []
  if (entry && fields && !fields.blank) {
    for (const dep of entry.dependencies) {
      const target = dep?.target
      if (!target || target.project !== doc.project || !positive(target.season) || !positive(target.episode)) continue
      if (target.season > pos.season || target.season === pos.season && target.episode >= pos.episode) continue
      if (!upstream.some(item => item.season === target.season && item.episode === target.episode))
        upstream.push({ season:target.season, episode:target.episode })
    }
  }
  if (!entry && !premise.length && !endpoint) return null
  const status = !entry ? 'none' : fields.blank ? 'blank' : 'planned'
  const stages = stageLookup(doc, pos.season, pos.episode).matches.flatMap(match => {
    const values = match.fields
    if (!values) return []
    const stage = {
      ...(values.name.trim() ? { name:values.name.trim() } : {}),
      ...(values.goal.trim() ? { goal:values.goal } : {}),
      boundary:{ start:match.entry.range.start, end:match.entry.range.end },
    }
    if (match.atEnd && values.completion.trim()) stage.completion = values.completion
    return [stage]
  })
  let arc = null
  const bound = entry && fields && !fields.blank ? boundArcAt(doc, pos.season, pos.episode) : null
  if (bound?.fields) {
    const values = bound.fields
    const picked = {
      ...(values.name.trim() ? { name:values.name.trim() } : {}),
      ...(values.goal.trim() ? { goal:values.goal } : {}),
      ...(values.emotion.trim() ? { emotion:values.emotion } : {}),
      boundary:{ start:bound.range.start, end:bound.range.end },
    }
    if (bound.atEnd) {
      for (const key of ['turn', 'result', 'cost', 'promise', 'reveal', 'character', 'impact'])
        if (values[key].trim()) picked[key] = values[key]
    }
    if (Object.keys(picked).length > 1) arc = picked
  }
  return {
    status, season:pos.season, episode:pos.episode,
    ...(entry ? { entryRevision:entry.revision } : {}),
    premise, endpoint,
    episode: status === 'planned' ? compactFields(fields, EPISODE_FIELDS) : null,
    scenes, upstream,
    ...(stages.length ? { stages } : {}),
    ...(arc ? { arc } : {}),
  }
}

function sourceOf(existing, options) {
  return options.source ?? existing?.source ?? { kind:'author' }
}

function dependenciesOf(existing, options) {
  return options.dependencies !== undefined ? options.dependencies : existing?.dependencies ?? []
}

function withoutChildren(doc, episodeIds) {
  const ids = new Set(episodeIds)
  return doc.entries.filter(entry => !(entry.layer === 'beat' && ids.has(entry.parent)))
}

export function setEpisodePlan(doc, { season, episode, fields, blank = false, source, dependencies }) {
  const pos = position(season, episode)
  const existing = episodeEntryAt(doc, season, episode)
  let normalized
  if (blank) {
    if (fields && EPISODE_FIELDS.some(def => nonempty(fields[def.key])))
      throw new RangeError('明确留白的集不写任务')
    normalized = { blank:true, ...blankFields(EPISODE_FIELDS) }
  } else {
    normalized = { blank:false, ...normalizeFields(fields, EPISODE_FIELDS, '集纲', { allowEmpty:true }) }
  }
  if (!blank && !EPISODE_FIELDS.some(def => nonempty(normalized[def.key]))) {
    if (!existing) return doc
    return { ...doc, entries:withoutChildren(doc, [existing.id]).filter(entry => entry !== existing) }
  }
  const body = blank ? JSON.stringify({ blank:true }) : serializeFields(normalized, EPISODE_FIELDS)
  const nextSource = sourceOf(existing, { source })
  const nextDependencies = dependenciesOf(existing, { dependencies })
  if (existing && existing.body === body &&
      JSON.stringify(nextSource) === JSON.stringify(existing.source) &&
      JSON.stringify(nextDependencies) === JSON.stringify(existing.dependencies)) return doc
  const entry = {
    id:existing?.id ?? globalThis.crypto.randomUUID(),
    project:doc.project,
    layer:'episode',
    kind:'episode',
    body,
    parent:existing?.parent ?? null,
    position:pos,
    status:existing?.status ?? 'adopted',
    source:nextSource,
    revision:existing ? existing.revision + 1 : 1,
    dependencies:nextDependencies,
  }
  let entries = existing ? doc.entries.map(item => item === existing ? entry : item) : [...doc.entries, entry]
  // An explicit blank episode has no key scenes; editing a normal plan keeps its existing scenes.
  if (blank && existing) {
    const cleaned = withoutChildren({ ...doc, entries }, [existing.id])
    entries = cleaned.map(item => item.id === existing.id ? entry : item)
  }
  return { ...doc, entries }
}

export function removeEpisodePlan(doc, season, episode) {
  const existing = episodeEntryAt(doc, season, episode)
  if (!existing) return doc
  return { ...doc, entries:withoutChildren(doc, [existing.id]).filter(entry => entry !== existing) }
}

function makeBeat(doc, episode, fields, options = {}, existing) {
  const normalized = normalizeFields(fields, BEAT_FIELDS, '场次')
  return {
    id:existing?.id ?? globalThis.crypto.randomUUID(),
    project:doc.project,
    layer:'beat',
    kind:'beat',
    body:serializeFields(normalized, BEAT_FIELDS),
    parent:episode.id,
    position:{ ...episode.position },
    status:existing?.status ?? 'adopted',
    source:sourceOf(existing, options),
    revision:existing ? existing.revision + 1 : 1,
    dependencies:dependenciesOf(existing, options),
  }
}

export function addBeat(doc, episodeId, fields, options = {}) {
  const episode = doc.entries.find(entry => entry.id === episodeId && entry.layer === 'episode' && entry.kind === 'episode')
  if (!episode) throw new RangeError('请先保存这一集的集纲')
  const episodeValues = episodeFields(episode)
  if (!episodeValues || episodeValues.blank) throw new RangeError('明确留白的集不能加场次')
  const beat = makeBeat(doc, episode, fields, options)
  const entries = [...doc.entries]
  let at = entries.findLastIndex(entry => entry.layer === 'beat' && entry.kind === 'beat' && entry.parent === episode.id)
  if (at < 0) at = entries.findIndex(entry => entry.id === episode.id)
  entries.splice(at + 1, 0, beat)
  return { doc:{ ...doc, entries }, beat }
}

export function updateBeat(doc, beatId, fields, options = {}) {
  const existing = doc.entries.find(entry => entry.id === beatId && entry.layer === 'beat' && entry.kind === 'beat')
  if (!existing) throw new RangeError('没有找到这一场')
  const episode = doc.entries.find(entry => entry.id === existing.parent)
  if (!episode) throw new RangeError('这一场没有所属集纲')
  const beat = makeBeat(doc, episode, fields, options, existing)
  if (beat.body === existing.body && options.source === undefined && options.dependencies === undefined)
    return { doc, beat:existing }
  return { doc:{ ...doc, entries:doc.entries.map(entry => entry === existing ? beat : entry) }, beat }
}

export function deleteBeat(doc, beatId) {
  return { ...doc, entries:doc.entries.filter(entry => !(entry.id === beatId && entry.layer === 'beat' && entry.kind === 'beat')) }
}

export function reorderBeats(doc, episodeId, orderedIds) {
  const current = beatEntries(doc, episodeId)
  if (!Array.isArray(orderedIds) || orderedIds.length !== current.length ||
      new Set(orderedIds).size !== orderedIds.length ||
      !orderedIds.every(id => current.some(entry => entry.id === id)))
    throw new RangeError('场次顺序不完整')
  const byId = new Map(current.map(entry => [entry.id, entry]))
  let index = 0
  return { ...doc, entries:doc.entries.map(entry => entry.layer === 'beat' && entry.kind === 'beat' &&
    entry.parent === episodeId ? byId.get(orderedIds[index++]) : entry) }
}

export function moveBeat(doc, episodeId, beatId, delta) {
  const current = beatEntries(doc, episodeId).map(entry => entry.id)
  const from = current.indexOf(beatId)
  const to = from + delta
  if (from < 0 || to < 0 || to >= current.length) return doc
  const ordered = [...current]
  ;[ordered[from], ordered[to]] = [ordered[to], ordered[from]]
  return reorderBeats(doc, episodeId, ordered)
}

function clearBeats(doc, episodeId) {
  return { ...doc, entries:doc.entries.filter(entry => !(entry.layer === 'beat' && entry.kind === 'beat' && entry.parent === episodeId)) }
}

// A candidate only replaces the episode's scenes when it actually carries new ones.
function replacesScenes(candidate) {
  return Array.isArray(candidate?.scenes) && candidate.scenes.length > 0
}

export function resolveEpisodeDependencies(doc, season, dependsOn, excludeEpisode) {
  if (!Array.isArray(dependsOn)) return []
  const deps = []
  const seen = new Set()
  for (const number of dependsOn) {
    if (!positive(number) || number === excludeEpisode || seen.has(number)) continue
    const target = episodeEntryAt(doc, season, number)
    if (!target) continue
    seen.add(number)
    deps.push({
      target:{ project:doc.project, season, episode:number, document:'map', entry:target.id },
      revision:{ project:doc.project, season:'s'+season, entry:target.id, number:target.revision },
    })
  }
  return deps
}

export function applyEpisodeSelection(doc, season, episodes, selected, options = {}) {
  const allowed = new Set(selected.map(Number))
  const picked = episodes.filter(candidate => allowed.has(candidate.episode))
  let next = doc
  for (const candidate of picked) {
    if (!isObject(candidate) || !positive(candidate.episode)) throw new RangeError('集纲候选无法核对')
    const source = { ...(options.source ?? {}), kind:'ai', operation:options.operation ?? options.source?.operation }
    next = setEpisodePlan(next, { season, episode:candidate.episode, fields:candidate.fields, source })
    if (!replacesScenes(candidate)) continue
    const saved = episodeEntryAt(next, season, candidate.episode)
    let result = clearBeats(next, saved.id)
    for (const scene of candidate.scenes)
      result = addBeat(result, saved.id, scene, { source }).doc
    next = result
  }
  // Bind explicit upstream against the final map of this batch, without bumping revisions again.
  for (const candidate of picked) {
    const entry = episodeEntryAt(next, season, candidate.episode)
    const deps = options.dependencies !== undefined
      ? options.dependencies
      : resolveEpisodeDependencies(next, season, candidate.dependsOn, candidate.episode)
    if (JSON.stringify(deps) === JSON.stringify(entry.dependencies)) continue
    next = { ...next, entries:next.entries.map(item => item === entry ? { ...entry, dependencies:deps } : item) }
  }
  return next
}

export function applyEpisodeCandidate(doc, season, candidate, options = {}) {
  if (!isObject(candidate) || !positive(candidate.episode)) throw new RangeError('集纲候选无法核对')
  return applyEpisodeSelection(doc, season, [candidate], [candidate.episode], options)
}

export function applySceneCandidate(doc, season, target, scene, options = {}) {
  const episode = episodeEntryAt(doc, season, target.episode)
  if (!episode) throw new RangeError('请先保存这一集的集纲，再补写场次')
  const source = { ...(options.source ?? {}), kind:'ai', operation:options.operation ?? options.source?.operation }
  if (target.beatId) {
    const existing = beatEntries(doc, episode.id).find(entry => entry.id === target.beatId)
    if (!existing) throw new RangeError('选中的场次已经改动，请重新打开候选。')
    return updateBeat(doc, target.beatId, scene, { source, dependencies:options.dependencies }).doc
  }
  return addBeat(doc, episode.id, scene, { source, dependencies:options.dependencies }).doc
}

function parseJsonBody(body) {
  if (typeof body !== 'string' || !body.trim()) return null
  const trimmed = body.trim()
  const fenced = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed)
  try { return JSON.parse(fenced ? fenced[1] : trimmed) } catch { return null }
}

function candidateScene(value) {
  if (!isObject(value)) return null
  const scene = {}
  let filled = false
  for (const def of BEAT_FIELDS) {
    const raw = value[def.key]
    if (raw !== undefined && typeof raw !== 'string') return null
    scene[def.key] = raw ?? ''
    if (nonempty(scene[def.key])) filled = true
  }
  return filled ? scene : null
}

function candidateEpisode(value) {
  if (!isObject(value) || !positive(value.episode)) return null
  const fields = {}
  let filled = false
  for (const def of EPISODE_FIELDS) {
    const raw = value[def.key]
    if (raw !== undefined && typeof raw !== 'string') return null
    fields[def.key] = raw ?? ''
    if (nonempty(fields[def.key])) filled = true
  }
  if (!filled) return null
  let scenes = []
  if (value.scenes !== undefined) {
    if (!Array.isArray(value.scenes)) return null
    scenes = value.scenes.map(candidateScene)
    if (scenes.some(scene => !scene)) return null
  }
  let dependsOn = []
  if (value.dependsOn !== undefined) {
    if (!Array.isArray(value.dependsOn) || value.dependsOn.some(number => !positive(number))) return null
    dependsOn = [...new Set(value.dependsOn)]
  }
  return { episode:value.episode, fields, scenes, dependsOn }
}

export function parseEpisodePlanCandidate(body, { episodes } = {}) {
  const raw = parseJsonBody(body)
  if (!isObject(raw) || !Array.isArray(raw.episodes) || raw.episodes.length < 1 || raw.episodes.length > 12)
    return { ok:false, raw:typeof body === 'string' ? body : '' }
  const candidates = raw.episodes.map(candidateEpisode)
  if (candidates.some(item => !item)) return { ok:false, raw:typeof body === 'string' ? body : '' }
  const seen = new Set()
  if (candidates.some(item => seen.has(item.episode) || (seen.add(item.episode), false)))
    return { ok:false, raw:typeof body === 'string' ? body : '' }
  if (episodes && candidates.some(item => !episodes.includes(item.episode)))
    return { ok:false, raw:typeof body === 'string' ? body : '' }
  return { ok:true, raw:typeof body === 'string' ? body : '', episodes:candidates }
}

export function parseSceneCandidate(body, { episode } = {}) {
  const raw = parseJsonBody(body)
  if (!isObject(raw)) return { ok:false, raw:typeof body === 'string' ? body : '' }
  if (raw.episode !== undefined && (!positive(raw.episode) || (episode && raw.episode !== episode)))
    return { ok:false, raw:typeof body === 'string' ? body : '' }
  const value = raw.scene !== undefined ? raw.scene : Array.isArray(raw.scenes) ? raw.scenes[0] : raw
  const scene = candidateScene(value)
  if (!scene) return { ok:false, raw:typeof body === 'string' ? body : '' }
  return { ok:true, raw:typeof body === 'string' ? body : '', episode:raw.episode ?? episode ?? null, scene }
}

// Selection intent from the workbench: only candidate operation plus checked episode
// numbers (or an explicit scene locator that must match the original candidate).
export function episodeSelectionOf(turn, input = {}) {
  if (!turn || turn.kind !== 'episode-plan')
    return { ok:false, code:'stale_candidate', message:'当前没有可采用的集纲候选，请重新打开核对。' }
  if (input.text !== undefined)
    return { ok:false, code:'selection_invalid', message:'集纲采用只接收勾选集号或原候选场次，不能直接提交地图文本。' }
  if (turn.scene) {
    if (input.selected !== undefined)
      return { ok:false, code:'selection_invalid', message:'这版候选只补写一场，不能按勾选集采用。' }
    if (input.scene !== undefined && input.scene !== true) {
      const locator = input.scene
      if (!isObject(locator) || locator.episode !== turn.scene.episode ||
          (locator.beatId ?? null) !== (turn.scene.beatId ?? null))
        return { ok:false, code:'scene_mismatch', message:'只能采用原候选定位的这一场，不能改到别处。' }
    }
    const target = { episode:turn.scene.episode, beatId:turn.scene.beatId ?? null }
    return { ok:true, mode:'scene', target, key:'scene:' + target.episode + ':' + (target.beatId ?? 'new') }
  }
  if (input.scene !== undefined)
    return { ok:false, code:'selection_invalid', message:'这版候选按集采用，不能改成单场补写。' }
  if (!Array.isArray(input.selected) || !input.selected.length)
    return { ok:false, code:'selection_empty', message:'先勾选要采用的集，再点采用。' }
  if (input.selected.some(number => !positive(number)))
    return { ok:false, code:'selection_out_of_range', message:'所选集无法核对，请重新勾选后再采用。' }
  const selected = [...new Set(input.selected.map(Number))].sort((a, b) => a - b)
  return { ok:true, mode:'episodes', selected, key:'episodes:' + selected.join(',') }
}

// Pure planning judgement and map transform shared by the application entry and its tests.
export function episodeAdoption(turn, intent, { project, season, summaryRevision, mapRevision, mapOperation, doc }) {
  if (!turn || turn.kind !== 'episode-plan' || !intent)
    return { ok:false, code:'stale_candidate', message:'当前没有可采用的集纲候选，请重新打开核对。' }
  if (intent.mode === 'scene' && intent.target?.beatId) {
    const episode = episodeEntryAt(doc, season, intent.target.episode)
    if (!episode || !beatEntries(doc, episode.id).some(beat => beat.id === intent.target.beatId))
      return { ok:false, code:'scene_deleted', message:'选中的场次已删除，请重新打开候选。' }
  }
  const status = candidateStatus(turn, { project, season, summaryRevision, mapRevision, mapOperation })
  if (!status) return { ok:false, code:'stale_candidate', message:'当前没有可采用的集纲候选，请重新打开核对。' }
  if (!status.adoptable) return { ok:false, code:status.code, message:status.reason }
  if (intent.mode === 'scene') {
    const parsed = parseSceneCandidate(turn.body, { episode:turn.scene.episode })
    if (!parsed.ok) return { ok:false, code:'invalid_candidate', message:'这版候选格式无法核对，请手动整理。' }
    if (!episodeEntryAt(doc, season, intent.target.episode))
      return { ok:false, code:'episode_missing', message:'请先保存这一集的集纲，再补写场次。' }
    try {
      const next = applySceneCandidate(doc, season, intent.target, parsed.scene, { operation:turn.operation })
      return { ok:true, doc:next }
    } catch (error) {
      return { ok:false, code:'scene_changed', message:error.message }
    }
  }
  const parsed = parseEpisodePlanCandidate(turn.body, { episodes:turn.episodes })
  if (!parsed.ok) return { ok:false, code:'invalid_candidate', message:'这版候选格式无法核对，请手动整理。' }
  const allowed = new Set(parsed.episodes.map(item => item.episode))
  if (intent.selected.some(episode => !allowed.has(episode)))
    return { ok:false, code:'selection_out_of_range', message:'所选集不在这次候选范围内，请重新勾选。' }
  try {
    const next = applyEpisodeSelection(doc, season, parsed.episodes, intent.selected, { operation:turn.operation })
    return { ok:true, doc:next }
  } catch (error) {
    return { ok:false, code:'apply_failed', message:error.message }
  }
}

// Verify a stored receipt against the original candidate and this selection without
// rebuilding anything: the saved text is parsed, and only this operation's entries are checked.
export function episodeAdoptionStored(saved, turn, intent, { project, season }) {
  if (!saved || saved.status !== 'saved' || typeof saved.text !== 'string' || !turn || !intent) return { match:false }
  if (saved.receipt?.operation && saved.receipt.operation !== turn.operation) return { match:false }
  let doc
  try { doc = parseMap(saved.text, project) } catch { return { match:false } }
  if (intent.mode === 'scene') {
    const parsed = parseSceneCandidate(turn.body, { episode:turn.scene.episode })
    if (!parsed.ok) return { match:false }
    const episode = episodeEntryAt(doc, season, intent.target.episode)
    if (!episode || episode.source?.operation === turn.operation) return { match:false }
    const touched = doc.entries.filter(entry => entry.layer === 'beat' && entry.kind === 'beat' &&
      entry.source?.operation === turn.operation)
    if (intent.target.beatId) {
      const beat = beatEntries(doc, episode.id).find(entry => entry.id === intent.target.beatId)
      if (!beat || beat.source?.operation !== turn.operation) return { match:false }
      if (touched.length !== 1 || touched[0].id !== beat.id) return { match:false }
      if (JSON.stringify(beatFields(beat)) !== JSON.stringify(parsed.scene)) return { match:false }
      return { match:true }
    }
    if (touched.length !== 1 || touched[0].parent !== episode.id) return { match:false }
    if (JSON.stringify(beatFields(touched[0])) !== JSON.stringify(parsed.scene)) return { match:false }
    return { match:true }
  }
  const parsed = parseEpisodePlanCandidate(turn.body, { episodes:turn.episodes })
  if (!parsed.ok) return { match:false }
  const selected = new Set(intent.selected)
  const byEpisode = new Map(parsed.episodes.map(item => [item.episode, item]))
  const touchedEpisodes = new Set()
  const touchedBeats = []
  for (const entry of doc.entries) {
    if (entry.source?.operation !== turn.operation) continue
    if (entry.layer === 'episode' && entry.kind === 'episode') {
      if (entry.position?.season !== season || !selected.has(entry.position?.episode)) return { match:false }
      touchedEpisodes.add(entry.position.episode)
    } else if (entry.layer === 'beat' && entry.kind === 'beat') touchedBeats.push(entry)
  }
  if (touchedEpisodes.size !== selected.size) return { match:false }
  const parents = new Set()
  for (const episode of intent.selected) {
    const entry = episodeEntryAt(doc, season, episode)
    const candidate = byEpisode.get(episode)
    if (!entry || !candidate || entry.source?.operation !== turn.operation) return { match:false }
    const fields = episodeFields(entry)
    if (!fields || fields.blank) return { match:false }
    for (const def of EPISODE_FIELDS)
      if ((fields[def.key] ?? '') !== (candidate.fields[def.key] ?? '')) return { match:false }
    const beats = beatEntries(doc, entry.id)
    if (replacesScenes(candidate)) {
      if (beats.length !== candidate.scenes.length) return { match:false }
      for (let index = 0; index < beats.length; index++) {
        const beat = beats[index]
        if (beat.source?.operation !== turn.operation) return { match:false }
        if (beat.parent !== entry.id || beat.position?.season !== season || beat.position?.episode !== episode)
          return { match:false }
        if (JSON.stringify(beatFields(beat)) !== JSON.stringify(candidate.scenes[index])) return { match:false }
      }
    } else if (beats.some(beat => beat.source?.operation === turn.operation)) {
      return { match:false }
    }
    parents.add(entry.id)
  }
  if (touchedBeats.some(beat => !parents.has(beat.parent))) return { match:false }
  return { match:true }
}

export function episodeState(entry, manuscriptSaved = false) {
  const labels = []
  if (entry) {
    const fields = episodeFields(entry)
    labels.push(fields?.blank ? '明确留白' : '已计划')
  }
  if (manuscriptSaved) labels.push('已交正文')
  return labels.length ? labels.join(' · ') : '待定'
}

export function episodePlanText(entry) {
  const fields = episodeFields(entry)
  if (!fields) return entry.body
  if (fields.blank) return '【明确留白】这一集暂不安排任务。'
  return EPISODE_FIELDS.filter(def => nonempty(fields[def.key]))
    .map(def => `【${def.label}】${fields[def.key]}`).join('\n')
}

export function mapDisplayText(value, project) {
  try {
    const doc = parseMap(value, project)
    if (!doc.entries.length) return '（尚无内容）'
    return doc.entries.map(entry => {
      if (entry.layer === 'episode' && entry.kind === 'episode')
        return `第 ${entry.position.season} 季第 ${entry.position.episode} 集\n${episodePlanText(entry)}`
      if (entry.layer === 'beat' && entry.kind === 'beat') {
        const fields = beatFields(entry)
        const body = fields ? BEAT_FIELDS.filter(def => nonempty(fields[def.key]))
          .map(def => `${def.label}：${fields[def.key]}`).join('\n') : entry.body
        return `【关键场次】第 ${entry.position.season} 季第 ${entry.position.episode} 集\n${body}`
      }
      if (entry.layer === 'arc' && entry.kind === 'arc') {
        const fields = parseArcBody(entry.body)
        const span = entry.range
          ? `（第 ${entry.range.start.season} 季第 ${entry.range.start.episode} 集至第 ${entry.range.end.season} 季第 ${entry.range.end.episode} 集）`
          : '（区间待定）'
        const body = fields ? ARC_FIELDS.filter(def => nonempty(fields[def.key]))
          .map(def => `【${def.label}】${fields[def.key]}`).join('\n') : entry.body
        return `【篇章】${arcName(fields ?? { name:'' })}${span}\n${body}`
      }
      const label = FIELD_DEFS.find(def => def.layer === entry.layer && def.kind === entry.kind)?.label ?? entry.kind
      const pos = entry.position ? `（第 ${entry.position.season} 季第 ${entry.position.episode} 集）` : ''
      return `【${label}】${pos}\n${entry.body}`
    }).join('\n\n')
  } catch { return value }
}