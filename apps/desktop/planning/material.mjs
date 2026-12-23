import { FIELD_DEFS, fieldEntry } from './story-map-core.mjs'
import { beatFields, episodeEntryAt, episodeFields } from './episode-plan-core.mjs'
import { parseStageBody, stageEntries, stageLookup, stageRangeText } from './structure-core.mjs'
import { arcChildren, arcRangeText, boundArcAt, parseArcBody } from './arc-core.mjs'

export function structureMaterial(doc) {
  return doc.entries.filter(entry => entry.layer === 'premise' ||
    (entry.layer === 'structure' && ['endpoint', 'stage'].includes(entry.kind))).map(entry => ({
      id:entry.id, revision:entry.revision, layer:entry.layer, kind:entry.kind,
      ...(entry.position ? { position:entry.position } : {}),
      ...(entry.range ? { range:entry.range } : {}),
      body:entry.body,
    }))
}

export function arcMaterial(doc, stageId) {
  const stage = stageEntries(doc).find(entry => entry.id === stageId)
  if (!stage) throw new RangeError('选中的阶段已经改动，请重新选择阶段。')
  const values = parseStageBody(stage.body)
  const selectedStage = {
    id:stage.id, revision:stage.revision,
    ...(stage.range ? { range:stage.range } : {}),
    ...(values ?? { raw:stage.body }),
    ...(stage.range ? { rangeText:stageRangeText(stage.range) } : {}),
    ...(values ? { name:values.name } : {}),
  }
  const existingArcs = arcChildren(doc, stage.id).map(entry => {
    const fields = parseArcBody(entry.body)
    return {
      id:entry.id, revision:entry.revision,
      ...(entry.range ? { range:entry.range } : {}),
      ...(fields ?? { raw:entry.body }),
    }
  })
  const premise = FIELD_DEFS.filter(def => def.layer === 'premise').flatMap(def => {
    const body = fieldEntry(doc, def.kind)?.body
    return body?.trim() ? [{ label:def.label, text:body }] : []
  })
  const endpointEntry = fieldEntry(doc, 'endpoint')
  const endpoint = endpointEntry?.body?.trim() ? {
    body:endpointEntry.body, ...(endpointEntry.position ? { position:endpointEntry.position } : {}),
  } : null
  return { selectedStage, existingArcs, premise, endpoint }
}

function planStageMaterial(entry, { season, episodes, atEnd }) {
  const values = parseStageBody(entry.body)
  const milestones = values?.milestones.filter(item =>
    !item.at || item.at.season === season && episodes.includes(item.at.episode)) ?? []
  return {
    id:entry.id, revision:entry.revision, layer:'structure', kind:'stage',
    range:entry.range, rangeText:stageRangeText(entry.range),
    ...(values ? {
      ...(values.name.trim() ? { name:values.name } : {}),
      ...(values.goal.trim() ? { goal:values.goal } : {}),
      ...(values.turns.trim() ? { turns:values.turns } : {}),
      ...(atEnd && values.completion.trim() ? { completion:values.completion } : {}),
      ...(milestones.length ? { milestones } : {}),
    } : { raw:entry.body }),
  }
}

function planArcMaterial({ entry, fields, episodes }) {
  return {
    id:entry.id, revision:entry.revision, layer:'arc', kind:'arc',
    ...(episodes.length === 1 ? { episode:episodes[0] } : {}),
    episodes:[...episodes],
    range:entry.range, rangeText:arcRangeText(entry.range),
    ...(fields.name.trim() ? { name:fields.name } : {}),
    ...(fields.goal.trim() ? { goal:fields.goal } : {}),
  }
}

export function episodePlanMaterial(doc, season, { scene, episodes }) {
  const selected = episodes ?? (scene ? [scene.episode] : [])
  const maxEpisode = selected.length ? Math.max(...selected) : 0
  const selectedEpisodes = [...new Set(selected)].sort((a, b) => a - b)
  const episodeOf = entry => doc.entries.find(item => item.id === entry.parent)
  const applicableStages = new Map()
  for (const episode of selectedEpisodes) {
    for (const match of stageLookup(doc, season, episode).matches) {
      const found = applicableStages.get(match.entry.id)
      if (found) found.atEnd ||= match.atEnd
      else applicableStages.set(match.entry.id, { entry:match.entry, atEnd:match.atEnd })
    }
  }
  const boundArcs = new Map()
  if (!scene) {
    for (const episode of selectedEpisodes) {
      const entry = episodeEntryAt(doc, season, episode)
      const fields = entry ? episodeFields(entry) : null
      if (!fields || fields.blank) continue
      const bound = boundArcAt(doc, season, episode)
      if (!bound?.fields || !bound.range) continue
      const found = boundArcs.get(bound.entry.id)
      if (found) found.episodes.push(episode)
      else boundArcs.set(bound.entry.id, { entry:bound.entry, fields:bound.fields, episodes:[episode] })
    }
  }
  const entries = doc.entries.filter(entry => {
    if (entry.layer === 'premise') return true
    if (entry.layer === 'structure') {
      if (entry.kind === 'endpoint') return true
      return entry.kind === 'stage' && applicableStages.has(entry.id)
    }
    if (entry.layer === 'arc' && entry.kind === 'arc') return boundArcs.has(entry.id)
    if (entry.layer === 'episode' && entry.kind === 'episode') {
      if (entry.position?.season !== season) return false
      return scene ? entry.position.episode === scene.episode : entry.position.episode <= maxEpisode
    }
    if (entry.layer === 'beat' && entry.kind === 'beat') {
      if (scene) {
        const episode = episodeOf(entry)
        return entry.id === scene.beatId && episode?.position?.season === season &&
          episode.position.episode === scene.episode
      }
      const episode = episodeOf(entry)
      return episode?.position?.season === season && episode.position.episode <= maxEpisode
    }
    return false
  }).map(entry => {
    if (entry.layer === 'structure' && entry.kind === 'stage')
      return planStageMaterial(entry, { season, episodes:selectedEpisodes, atEnd:applicableStages.get(entry.id).atEnd })
    if (entry.layer === 'arc' && entry.kind === 'arc') return planArcMaterial(boundArcs.get(entry.id))
    if (entry.layer === 'episode' && entry.kind === 'episode') {
      const fields = episodeFields(entry)
      return { id:entry.id, revision:entry.revision, layer:'episode', season:entry.position.season,
        episode:entry.position.episode, ...(fields ?? { raw:entry.body }) }
    }
    if (entry.layer === 'beat' && entry.kind === 'beat') {
      const fields = beatFields(entry)
      const episode = episodeOf(entry)
      return { id:entry.id, revision:entry.revision, layer:'beat', season:episode?.position?.season,
        episode:episode?.position?.episode, ...(fields ?? { raw:entry.body }) }
    }
    return { layer:entry.layer, kind:entry.kind, position:entry.position, body:entry.body,
      revision:entry.revision, id:entry.id }
  })
  return { entries }
}
