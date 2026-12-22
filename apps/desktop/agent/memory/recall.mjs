import { completeText, uncoveredText } from '../shots.mjs'
import { recentEpisodeStart } from './scope.mjs'

const normalize = text => text.normalize('NFKC').toLowerCase()
const ref = p => ({ season:p.season, episode:p.episode, revision:p.revision })
const before = (p, season, episode) => p.season<season || p.season===season && (!episode || p.episode<episode)

function terms(text) {
  const found = new Set()
  // Han is also Letter; keep non-Han runs from swallowing adjacent Han characters.
  for (const word of normalize(text).match(/[\p{Script=Han}]+|(?:(?!\p{Script=Han})[\p{Letter}])+|\d+/gu) ?? []) {
    if (!/^\p{Script=Han}/u.test(word) || word.length<3) found.add(word)
    else for (let n=1;n<word.length;n++) found.add(word.slice(n-1,n+1))
  }
  return [...found]
}

function profile(text) {
  const keys = terms(text)
  const pairs = new Map(), singles = new Map(), rest = []
  for (const [i,key] of keys.entries()) {
    if (!/^\p{Script=Han}/u.test(key)) rest.push([i,key])
    else if (key.length===1) singles.set(key,i)
    else pairs.set(key,i)
  }
  return { keys, pairs, singles, rest }
}

// Han pairs and single characters are scanned in one pass; other terms still check includes per term.
function scan(text, { pairs, singles, rest }, take) {
  if (pairs.size || singles.size) {
    for (const run of text.match(/[\p{Script=Han}]+/gu) ?? []) {
      if (singles.size) for (const ch of run) { const i=singles.get(ch); if (i!==undefined) take(i) }
      if (pairs.size) for (let n=1;n<run.length;n++) {
        const i=pairs.get(run.slice(n-1,n+1)); if (i!==undefined) take(i)
      }
    }
  }
  for (const [i,key] of rest) if (text.includes(key)) take(i)
}

const high = ch => ch >= '\uD800' && ch <= '\uDBFF'
const low = ch => ch >= '\uDC00' && ch <= '\uDFFF'

function excerpt(text, start, length=160) {
  let at = Math.max(0,start-40)
  if (at > 0 && low(text[at]) && high(text[at-1])) at--
  let end = Math.min(text.length,at+length)
  if (end < text.length && high(text[end-1]) && low(text[end])) end--
  return (at ? '…':'')+text.slice(at,end)+(end<text.length?'…':'')
}

// Rank searches the whole normalized page; only widen to graphemes when that offset moved.
let graphemes
function rawOffset(raw, term, index) {
  if (normalize(raw.slice(index, index+term.length)) === term) return index
  graphemes ??= new Intl.Segmenter(undefined, { granularity:'grapheme' })
  let seen = 0, offset = 0
  for (const { segment } of graphemes.segment(raw)) {
    const length = normalize(segment).length
    if (seen + length > index) return offset
    seen += length
    offset += segment.length
  }
  return offset
}

// Rare pairs in a name or object carry more weight than words repeated in every episode.
function rank(pages, query) {
  const { keys, ...shape } = profile(query)
  const counts = keys.map(()=>0)
  const candidates = []
  const phrase = normalize(query).trim()
  for (const page of pages) {
    const text = normalize(page.body)
    const aliases = (page.note?.facts ?? []).flatMap(fact=>
      [fact.about,fact.alias,fact.with,...(fact.knows ?? []).map(k=>k.who)]
        .filter(Boolean).map(name=>({fact,key:normalize(name).trim(),name})))
    const found = new Map()
    scan(text,shape,i=>{ if (!found.has(i)) found.set(i,{i}) })
    for (const via of aliases) scan(via.key,shape,i=>{ if (!found.has(i)) found.set(i,{i,via}) })
    const matches = [...found.values()].sort((a,b)=>a.i-b.i)
    const hit=!!phrase && text.includes(phrase)
    const alias=aliases.find(a=>a.key===phrase)
    if (!matches.length && !hit && !alias) continue
    for (const match of matches) counts[match.i]++
    candidates.push({page,matches,hit,alias})
  }
  const scores = counts.map(n=>Math.log((pages.length+1)/(n+1))+0.2)
  return candidates.map(({page,matches,hit,alias})=>{
    const weights = matches.map(m=>scores[m.i])
    const score = weights.reduce((a,b)=>a+b,0)
    const best = matches[weights.indexOf(Math.max(...weights))]
    const via = hit ? undefined : alias ?? best?.via
    const term = hit ? phrase : keys[best?.i]
    return {page,score,term,via,hit,alias:!!alias}
  }).sort((a,b)=>b.hit-a.hit || b.alias-a.alias || b.score-a.score ||
    b.page.season-a.page.season || b.page.episode-a.page.episode)
}

function cite(page,term,via,limit=0) {
  const raw=page.body
  if (via) {
    const quote=via.fact.quote
    if (!limit) return {...ref(page),line:via.fact.line,text:quote,via:via.name}
    return {...ref(page),line:via.fact.line,text:quotedText(raw,quote,limit),via:via.name}
  }
  const index=term ? normalize(raw).indexOf(term) : -1
  const at=index < 0 ? Math.max(0,raw.search(/\S/)) : rawOffset(raw,term,index)
  if (!limit) return {...ref(page),line:raw.slice(0,at).split('\n').length,text:excerpt(raw,at)}
  const start=Math.max(0,at-40)
  return {...ref(page),line:raw.slice(0,at).split('\n').length,
    text:completeText(raw,start,Math.min(raw.length,start+160),limit,at)}
}

function quotedText(raw,quote,limit) {
  if (typeof quote!=='string' || !quote.trim()) return ''
  const at=raw.indexOf(quote)
  if (at<0 || raw.indexOf(quote,at+1)>=0) return ''
  const text=completeText(raw,at,at+quote.length,limit,at)
  return text.includes(quote.trim()) ? text : ''
}

// Review evidence must be read back from the manuscript, not trusted from a note fragment.
const reviewLimits={chars:600}
function reviewFacts(raw,facts,covered) {
  const rows=[],seen=new Set()
  for (const fact of facts) {
    let text=quotedText(raw,fact?.quote,reviewLimits.chars)
    if (covered) text=uncoveredText(text,covered)
    if (!text || seen.has(text)) continue
    seen.add(text)
    rows.push({...fact,quote:text})
  }
  return rows
}

export function search(pages, query) {
  const q = query.trim()
  const matches = q ? rank(pages,q) : [...pages].reverse().map(page=>({page,term:''}))
  return matches.slice(0,20).map(({page,term,via})=>({
    ...cite(page,term,via), note:page.note, exact:q ? normalize(page.body).includes(normalize(q)) : true,
  }))
}

export function recall(pages, { season, episode, prompt, recent, current = '', quotesOnly = false, olderChars = 0, closing, completeQuotes = false, explicitOperations = new Set() }) {
  const firstRecent = recentEpisodeStart(episode)
  const older = pages.filter(p=>before(p,season,episode) && (p.season!==season || !episode || p.episode<firstRecent))
  if (!older.length) return
  const used = new Map()
  function mark(p) {
    used.set(p.operation,p)
    return ref(p)
  }
  const focus = rank(older,prompt).slice(0,current ? 2 : 4)
  if (current) focus.push(...rank(older,current).slice(0,2))
  const cue = closing?.text ? closing.text.slice(-180).trim() : ''
  const recentQuery = quotesOnly ? '' : recent.slice(-180)
  const query = [recentQuery,cue].filter(Boolean).join('\n')
  // The finale is already supplied as memory.closing, so it cannot take an auxiliary evidence slot.
  const pool = closing ? older.filter(p=>p.season!==closing.season || p.episode!==closing.episode) : older
  const implicit = query ? rank(pool,query).slice(0,3) : []
  const sources = []
  for (const {page,term,via} of [...focus,...implicit]) {
    if (sources.length>=7) break
    if (used.has(page.operation)) continue
    if (!completeQuotes) {
      mark(page)
      const source=cite(page,term,via,page.season<season ? olderChars : 0)
      if (explicitOperations.has(page.operation)) {
        if (page.note?.facts?.length) sources.push({ ...ref(page), facts:page.note.facts })
      } else sources.push(quotesOnly ? source : {...source, facts:page.note?.facts})
      continue
    }
    if (explicitOperations.has(page.operation)) continue
    const covered=closing?.text && page.season===closing.season && page.episode===closing.episode ? closing.text : ''
    const source=cite(page,term,via,reviewLimits.chars)
    if (covered) source.text=uncoveredText(source.text,covered)
    let facts=page.note?.facts ? reviewFacts(page.body,page.note.facts,covered) : undefined
    if (facts) {
      const seen=new Set()
      facts=facts.flatMap(fact=>{
        const quote=uncoveredText(fact.quote,source.text)
        if (!quote || seen.has(quote)) return []
        seen.add(quote)
        return [{...fact,quote}]
      })
    }
    if (!source.text && !facts?.length) continue
    mark(page)
    sources.push({...source, ...(facts?.length ? {facts} : {})})
  }
  if (quotesOnly) return { memory:{sources}, used:[...used.values()] }
  // Give the writer a coarse view of past seasons, then zoom into the latest chapters.
  const groups = new Map()
  const last = older.at(-1)
  for (const p of older) {
    const span = p.season!==last.season ? 'season' :
      p.episode <= last.episode-50 ? 'arc'+Math.floor((p.episode-1)/50) : 'scene'+Math.floor((p.episode-1)/10)
    const key = p.season+'/'+span
    if (!groups.has(key)) groups.set(key,[])
    groups.get(key).push(p)
  }
  const arcs = [...groups.values()]
  const spread = arcs.length <= 12 ? arcs : [
    ...Array.from({length:5},(_,i)=>arcs[Math.floor(i*(arcs.length-7)/5)]),
    ...arcs.slice(-7),
  ]
  const overview = spread.map(list=>{
    const start = list[0], end = list.at(-1)
    const sample = [...new Set([start,end])].map(p=>({
...mark(p), ...(p.note ? { recap:p.note.recap }
        : explicitOperations.has(p.operation) ? {}
        : { excerpt:excerpt(p.body,p===end ? p.body.length-50 : 0,96) }),
    }))
    return {season:start.season,from:start.episode,to:end.episode,sample}
  })
  return { memory:{overview,sources,omitted:arcs.length-spread.length}, used:[...used.values()] }
}
