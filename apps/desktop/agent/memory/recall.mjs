const normalize = text => text.normalize('NFKC').toLowerCase()
const lines = text => text.split(/\r?\n/).map((v,i)=>({ text:v.trim(), line:i+1 })).filter(v=>v.text)
const ref = p => ({ season:p.season, episode:p.episode, revision:p.revision })
const before = (p, season, episode) => p.season<season || p.season===season && (!episode || p.episode<episode)

function terms(text) {
  const found = new Set()
  for (const word of normalize(text).match(/[\p{Script=Han}]+|[\p{Letter}]+|\d+/gu) ?? []) {
    if (!/^\p{Script=Han}/u.test(word) || word.length<3) found.add(word)
    else for (let n=1;n<word.length && found.size<72;n++) found.add(word.slice(n-1,n+1))
    if (found.size>=72) break
  }
  return [...found]
}

function excerpt(text, start, length=160) {
  const at = Math.max(0,start-40)
  return (at ? '…':'')+text.slice(at,at+length)+(at+length<text.length?'…':'')
}

// Rare pairs in a name or object carry more weight than words repeated in every episode.
function rank(pages, query) {
  const keys = terms(query)
  const counts = keys.map(()=>0)
  const candidates = []
  const phrase = normalize(query).trim()
  for (const page of pages) {
    const text = normalize(page.body)
    const aliases = (page.note?.facts ?? []).flatMap(fact=>
      [fact.about,fact.alias].filter(Boolean).map(name=>({fact,key:normalize(name).trim(),name})))
    const matches = keys.flatMap((k,i)=>{
      const direct = text.includes(k)
      const via = direct ? undefined : aliases.find(a=>a.key.includes(k))
      if (!direct && !via) return []
      counts[i]++
      return [{i,via}]
    })
    const hit=!!phrase && text.includes(phrase)
    const alias=aliases.find(a=>a.key===phrase)
    if (matches.length || hit || alias) candidates.push({page,matches,hit,alias})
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

function cite(page,term,via) {
  if (via) return {...ref(page),line:via.fact.line,text:via.fact.quote,via:via.name}
  const all = lines(page.body)
  const match = all.find(l=>normalize(l.text).includes(term)) ?? all[0]
  return { ...ref(page), line:match.line, text:excerpt(match.text,normalize(match.text).indexOf(term)) }
}

export function search(pages, query) {
  const q = query.trim()
  const matches = q ? rank(pages,q) : [...pages].reverse().map(page=>({page,term:''}))
  return matches.slice(0,20).map(({page,term,via})=>({
    ...cite(page,term,via), note:page.note, exact:q ? normalize(page.body).includes(normalize(q)) : true,
  }))
}

export function recall(pages, { season, episode, prompt, recent, current = '' }) {
  const older = pages.filter(p=>before(p,season,episode) && (p.season!==season || !episode || p.episode<episode-3))
  if (!older.length) return
  const used = new Map()
  function mark(p) {
    used.set(p.operation,p)
    return ref(p)
  }
  const focus = rank(older,prompt).slice(0,current ? 2 : 4)
  if (current) focus.push(...rank(older,current).slice(0,2))
  const implicit = rank(older,recent.slice(-180)).slice(0,3)
  const sources = []
  for (const {page,term,via} of [...focus,...implicit]) {
    if (used.has(page.operation)) continue
    mark(page)
    sources.push({...cite(page,term,via), facts:page.note?.facts})
  }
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
      ...mark(p), ...(p.note ? { recap:p.note.recap } : { excerpt:excerpt(p.body,p===end ? p.body.length-50 : 0,96) }),
    }))
    return {season:start.season,from:start.episode,to:end.episode,sample}
  })
  return { memory:{overview,sources,omitted:arcs.length-spread.length}, used:[...used.values()] }
}
