import { FIELD_DEFS, fieldEntry, setField } from './story-map-core.mjs'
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
  if (resolved.whole.includes(quote))
    return {
      ok:false, status:'duplicate', target:resolved,
      message:'目标已经有这段旧稿原文，未重复写入，也没有替换现有内容。',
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
  const readHeadsFor = async (target, readHeads, token) => {
    if (target.type !== 'episode') return { heads:undefined }
    try {
      const heads = await readHeads()
      if (!isCurrent(token)) return { stale:true }
      return { heads }
    } catch (error) {
      if (!isCurrent(token)) return { stale:true }
      return {
        error:`未能读取本季分集目录${detailOf(error)}。暂不能转入集纲，地图没有改动；请确认作品库可读后重新预览。`,
      }
    }
  }
  const readSourceFor = async (current, readSource, token) => {
    let fresh
    try {
      fresh = await readSource({
        target:{
          project:current.snapshot.project, season:current.snapshot.season,
          document:current.snapshot.document,
        },
      })
    } catch (error) {
      if (!isCurrent(token)) return { stale:true }
      return {
        error:`未能核对旧稿原文状态${detailOf(error)}。地图没有改动；请重新打开旧稿核对后再预览。`,
      }
    }
    if (!isCurrent(token)) return { stale:true }
    let unchanged
    try {
      unchanged = sourceUnchanged(sourceSnapshot(current.snapshot, current.quote), fresh)
    } catch (error) {
      if (!isCurrent(token)) return { stale:true }
      return { error:error.message }
    }
    if (!unchanged) {
      const refreshed = legacySource(fresh, current.snapshot.project, current.snapshot.season, current.snapshot.document)
      return { changed:true, refreshed }
    }
    return { ok:true }
  }

  async function start({ source, quote, target, readHeads }) {
    if (busy) return { kind:'busy' }
    if (!Boolean(isActive())) return { kind:'stale' }
    const token = ++version
    preview = null
    const headResult = await readHeadsFor(target, readHeads, token)
    if (headResult.stale || !isCurrent(token)) return { kind:'stale' }
    if (headResult.error) return { kind:'error', message:headResult.error }
    try {
      const result = checkLegacyTransfer({ doc:getDoc(), source, quote, target, heads:headResult.heads })
      if (!isCurrent(token)) return { kind:'stale' }
      preview = { snapshot:source, quote, target, mode:null, targetState:targetStateOf(result.target), result }
      return { kind:'preview' }
    } catch (error) {
      if (!isCurrent(token)) return { kind:'stale' }
      preview = null
      return { kind:'error', message:error.message }
    }
  }

  async function chooseMode({ mode, readHeads }) {
    if (busy) return { kind:'busy' }
    const current = preview
    if (!current || !Boolean(isActive())) return { kind:'stale' }
    const token = ++version
    const headResult = await readHeadsFor(current.target, readHeads, token)
    if (headResult.stale || !isCurrent(token) || preview !== current) return { kind:'stale' }
    if (headResult.error) {
      preview = null
      return { kind:'error', message:headResult.error }
    }
    try {
      const result = checkLegacyTransfer({
        doc:getDoc(), source:current.snapshot, quote:current.quote, target:current.target,
        heads:headResult.heads, mode,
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

  async function adopt({ readSource, readHeads }) {
    if (busy) return { kind:'busy' }
    if (!Boolean(isActive())) return { kind:'stale' }
    const current = preview
    if (!current?.result?.ok) return { kind:'ignored' }
    busy = true
    const token = ++version
    try {
      // 作品库把旧稿和分集目录作为两个独立读取，没有跨文档事务快照。
      // 每次同时复核两者；等待期间任一方变化都会在下一轮或本轮被拦下。
      // 最终只写本地地图草稿，持久化仍由作者显式保存；读取边界止于最后一轮读取返回。
      const rounds = current.target.type === 'episode' ? 2 : 1
      let final = null
      for (let round = 0; round < rounds; round++) {
        const [sourceResult, headResult] = await Promise.all([
          readSourceFor(current, readSource, token),
          readHeadsFor(current.target, readHeads, token),
        ])
        if (sourceResult.stale || headResult.stale || !isCurrent(token) || preview !== current)
          return { kind:'stale' }
        if (sourceResult.error) {
          preview = null
          return { kind:'error', message:sourceResult.error }
        }
        if (sourceResult.changed) {
          preview = null
          return { kind:'source_changed', source:current.snapshot, refreshed:sourceResult.refreshed }
        }
        if (headResult.error) {
          preview = null
          return { kind:'error', message:headResult.error }
        }
        const doc = getDoc()
        let checked
        try {
          checked = checkLegacyTransfer({
            doc, source:current.snapshot, quote:current.quote, target:current.target,
            heads:headResult.heads, mode:current.mode,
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
        final = { doc, checked }
      }
      try {
        if (!isCurrent(token) || preview !== current) return { kind:'stale' }
        setDoc(applyLegacyTransfer(final.doc, final.checked))
      } catch (error) {
        if (!isCurrent(token) || preview !== current) return { kind:'stale' }
        preview = null
        return { kind:'error', message:error.message }
      }
      preview = null
      return { kind:'adopted' }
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