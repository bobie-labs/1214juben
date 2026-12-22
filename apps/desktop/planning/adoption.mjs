import { candidateStatus, summaryDependency } from './candidate-core.mjs'
import { episodeAdoption, episodeAdoptionStored, episodeSelectionOf } from './episode-plan-core.mjs'
import { applyArcSelection, parseArcCandidate } from './arc-core.mjs'
import { applyStageSelection, parseStageCandidate } from './structure-core.mjs'
import { applyDirection, fieldEntry, fieldValue, parseMap, parsePremiseCandidate, setField } from './story-map-core.mjs'

const fields = ['core', 'world', 'characters', 'conflict']
const record = value => !!value && typeof value === 'object' && !Array.isArray(value)
const positive = value => Number.isSafeInteger(value) && value > 0 && value <= 4294967295
const refuse = (code, message) => ({ ok:false, code, message })

function premiseIntent(turn, { direction, edits, endpoint }) {
  const parsed = parsePremiseCandidate(turn.body)
  if (!parsed.ok) return refuse('invalid_candidate', '这版前提候选格式无法核对。')
  const original = Number.isSafeInteger(direction) && parsed.directions[direction]
  if (!original || !record(endpoint) || typeof endpoint.body !== 'string')
    return refuse('selection_invalid', '请选择原前提方向，并提交当前指定终点。')
  const at = endpoint.position
  if (at != null && (!record(at) || !positive(at.season) || !positive(at.episode)))
    return refuse('selection_invalid', '指定终点的季集位置无法核对。')
  if (edits !== undefined && (!record(edits) ||
      Object.keys(edits).some(key => !fields.includes(key) || typeof edits[key] !== 'string')))
    return refuse('selection_invalid', '只可提交前提表单中的文字修改。')
  const values = Object.fromEntries(fields.map(key => [
    key, edits?.[key] ?? (key === 'core' ? original.premise : original[key]) ?? '',
  ]))
  const editedLength = Object.values(edits ?? {}).reduce((n, value) => n + value.length, 0)
  if (editedLength > 48_000)
    return refuse('selection_invalid', '前提与终点的编辑文字过长。')
  for (const key of fields) if (!values[key].trim()) values[key] = ''
  const end = endpoint.body.trim()
    ? { body:endpoint.body, position:at == null ? null : { season:at.season, episode:at.episode } }
    : { body:'', position:null }
  return { ok:true, values, endpoint:end, editedLength, key:JSON.stringify([values, end]) }
}

export function mapSelectionOf(turn, input) {
  if (input.text !== undefined)
    return refuse('selection_invalid', '采用候选只接收勾选或表单修改，不能直接提交地图文本。')
  if (turn.state !== 'written') {
    const { code, reason } = candidateStatus(turn, {})
    return refuse(code, reason)
  }
  if (turn.kind === 'episode-plan') return episodeSelectionOf(turn, input)
  if (turn.kind === 'premise') return premiseIntent(turn, input)
  const structure = turn.kind === 'structure'
  const parsed = structure ? parseStageCandidate(turn.body) : parseArcCandidate(turn.body)
  if (!parsed.ok) return refuse('invalid_candidate', '这版候选格式无法核对，请手动整理。')
  if (!structure && (!turn.stageId || (input.stageId !== undefined && input.stageId !== turn.stageId)))
    return refuse('selection_invalid', '只能在原候选所属阶段采用篇章。')
  const options = structure ? parsed.stages : parsed.arcs
  if (!Array.isArray(input.selected) || !input.selected.length)
    return refuse('selection_empty', '先勾选要采用的条目，再点采用。')
  if (input.selected.some(index => !Number.isSafeInteger(index) || index < 0 || index >= options.length))
    return refuse('selection_out_of_range', '所选条目不在这版候选内。')
  const selected = [...new Set(input.selected)].sort((a, b) => a - b)
  return { ok:true, options, selected, key:selected.join(',') }
}

export function mapAdoption(turn, intent, basis) {
  if (turn.kind === 'episode-plan') return episodeAdoption(turn, intent, basis)
  const status = candidateStatus(turn, basis)
  if (!status.adoptable) return refuse(status.code, status.reason)
  const { doc, project, season } = basis
  const options = { operation:turn.operation, dependencies:turn.dependencies ?? [] }
  try {
    if (turn.kind === 'premise') {
      const endpointLength = intent.endpoint.body === fieldValue(doc, 'endpoint') ? 0 : intent.endpoint.body.length
      if (intent.editedLength + endpointLength > 48_000)
        return refuse('selection_invalid', '前提与终点的编辑文字过长。')
      const summary = summaryDependency(turn, project, season)
      const direction = applyDirection(doc, intent.values, {
        ...options, source:{ summary:{ season, revision:summary?.revision?.number ?? 0 } },
      })
      return { ok:true, doc:setField(direction, 'endpoint', intent.endpoint.body, { position:intent.endpoint.position }) }
    }
    return { ok:true, doc:turn.kind === 'structure'
      ? applyStageSelection(doc, intent.options, intent.selected, options)
      : applyArcSelection(doc, turn.stageId, intent.options, intent.selected, options) }
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
    return refuse('apply_failed', error.message)
  }
}

// The historic revision is authoritative, even after the author edits the current map.
export function mapAdoptionMatches(saved, turn, intent, scope) {
  if (saved.receipt?.operation !== turn.operation) return null
  if (turn.kind === 'episode-plan') return episodeAdoptionStored(saved, turn, intent, scope).match
  let doc
  try { doc = parseMap(saved.text, scope.project) } catch { return null }
  if (turn.kind === 'premise') {
    const endpoint = fieldEntry(doc, 'endpoint')
    return fields.every(key => fieldValue(doc, key) === intent.values[key]) &&
      (endpoint?.body ?? '') === intent.endpoint.body &&
      JSON.stringify(endpoint?.position ?? null) === JSON.stringify(intent.endpoint.position)
  }
  const kind = turn.kind === 'structure' ? 'stage' : 'arc'
  const touched = doc.entries.filter(entry => entry.kind === kind && entry.source?.operation === turn.operation)
  if (!touched.length || touched.some(entry => !Number.isSafeInteger(entry.source.candidateIndex))) return null
  return touched.length === intent.selected.length && touched.every((entry, index) =>
    entry.source.candidateIndex === intent.selected[index] && (kind === 'stage' || entry.parent === turn.stageId))
}
