import { FIELD_DEFS, fieldEntry } from './story-map-core.mjs'
import { beatFields, episodeFields } from './episode-plan-core.mjs'
import { parseStageBody, stageEntries, stageRangeText } from './structure-core.mjs'
import { arcChildren, parseArcBody } from './arc-core.mjs'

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

export function episodePlanMaterial(doc, season, { scene, episodes }) {
  const selected = episodes ?? (scene ? [scene.episode] : [])
  const maxEpisode = selected.length ? Math.max(...selected) : 0
  const episodeOf = entry => doc.entries.find(item => item.id === entry.parent)
  const entries = doc.entries.filter(entry => {
    if (entry.layer === 'premise' || entry.layer === 'structure') return true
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
    if ((entry.layer === 'arc' || entry.layer === 'episode') && entry.position?.season === season)
      return entry.position.episode <= maxEpisode
    return false
  }).map(entry => {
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
