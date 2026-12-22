import { emptyMap, parseMap, serializeMap } from '../../planning/story-map-core.mjs'
import { prepareDraftDependencies, rememberLegacyConfirmation } from '../../planning/legacy-core.mjs'

export function mapDraft(project, page) {
  const confirmations = []
  let baseline
  let invalidBaseline
  function readBaseline(text) {
    try {
      baseline = parseMap(text, project)
      invalidBaseline = false
    } catch {
      baseline = emptyMap(project)
      invalidBaseline = true
    }
  }
  readBaseline(page.text)
  let doc = baseline
  let turn = null

  return {
    get doc() { return doc },
    get turn() { return turn },
    get invalidBaseline() { return invalidBaseline },
    get dirty() {
      return doc !== baseline && (doc.entries.length > 0 || baseline.entries.length > 0)
    },
    confirmations,
    edit(next, action) {
      doc = next
      if (action?.confirmation)
        rememberLegacyConfirmation(confirmations, action.confirmation, action.replaceEntry)
    },
    loadCandidate(next, candidate) {
      doc = next
      turn = candidate
    },
    cancelCandidate() {
      doc = baseline
      turn = null
      confirmations.length = 0
    },
    keepAgainst(current, restoredText) {
      if (restoredText !== undefined) {
        doc = parseMap(restoredText, project)
        turn = null
        confirmations.length = 0
      }
      readBaseline(current.text)
    },
    submission() {
      return {
        text:serializeMap(doc),
        ...prepareDraftDependencies({ base:turn?.dependencies, doc, confirmations }),
      }
    },
  }
}
