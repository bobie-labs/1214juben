// One line of dialogue can contain several sentences. Keep the quoted speech intact
// so a full replacement never leaves a second copy of the tail in the manuscript.
const quotes=new Map([['“','”'],['‘','’'],['「','」'],['『','』'],['"','"']])
function bySpeech(text,mark) {
  return text.replace(/[^\r\n]+/gu,(line,offset)=>{
    const closing=[]
    let result='', first=0, ended=false
    for (let i=0;i<line.length;i++) {
      const ch=line[i]
      if (ch===closing.at(-1)) closing.pop()
      else {
        if (quotes.has(ch)) closing.push(quotes.get(ch))
        ended='。！？!?'.includes(ch)
      }
      if (closing.length || !ended || '。！？!?'.includes(line[i+1])) continue
      result+=mark(line.slice(first,i+1),offset+first)
      first=i+1
      ended=false
    }
    const rest=line.slice(first)
    return result+(rest.trim()?mark(rest,offset+first):rest)
  })
}

// Stable per request. Copying long Chinese quotes made the model confuse nearby actions.
export function indexShots() {
  const shots=new Map(),counts=new Map()
  function label(text,origin,writable) {
    let i=counts.get(origin) ?? 0
    const marked=bySpeech(text,(span,start)=>{
      const id=String(origin)+'-'+(++i)
      const quote=span.trim()
      shots.set(id,{origin,writable,quote,at:start+span.indexOf(quote)})
      return '【'+id+'】'+span
    })
    counts.set(origin,i)
    return marked
  }
  return {shots,label}
}

function sentencesOf(text) {
  const rows=[]
  if (typeof text!=='string' || !text) return rows
  bySpeech(text,(span,start)=>{
    const quote=span.trim()
    if (quote) rows.push({at:start+span.indexOf(quote),quote})
    return span
  })
  return rows
}

export function completeText(text,start,end,limit=Infinity,hit=start) {
  let first,last,target
  for (const row of sentencesOf(text)) {
    const to=row.at+row.quote.length
    if (row.at<=hit && hit<to) target=row
    if (row.at<end && to>start) {
      if (first===undefined) first=row.at
      last=to
    }
  }
  if (first===undefined) return ''
  const span=text.slice(first,last)
  if (span.length<=limit) return span
  if (!target) return ''
  const quote=text.slice(target.at,target.at+target.quote.length)
  return quote.length<=limit ? quote : ''
}

export function uncoveredText(text,covered) {
  const taken=new Set(sentencesOf(covered).map(row=>row.quote))
  return sentencesOf(text).filter(row=>!taken.has(row.quote)).map(row=>row.quote).join('\n')
}

// Keep the closing tail at the same length for manual and continuous review.
// Split the full manuscript first, then skip the shot that crosses the tail cut.
export function closingTail(text='') {
  const excerpt=Array.from(text).slice(-1800).join('')
  const partial=excerpt.length<text.length
  if (!partial) return {excerpt,partial}
  const cut=text.length-excerpt.length
  let skip=0
  bySpeech(text,(span,start)=>{
    const quote=span.trim()
    if (!quote) return span
    const at=start+span.indexOf(quote), end=at+quote.length
    if (at<cut && cut<end) skip=end-cut
    return span
  })
  return {excerpt,partial,skip}
}

export function closingText(closing) {
  const text=closing?.excerpt
  if (!text) return ''
  if (!closing.partial) return text
  if (!Number.isSafeInteger(closing.skip) || closing.skip<0 || closing.skip>text.length) return ''
  return text.slice(closing.skip).trimStart()
}

export const shotId=s=>typeof s==='string' ? (s.match(/^【([^【】]+)】$/u)?.[1] ?? s) : undefined

// One shot cannot vouch for itself. Any other indexed shot, in this episode or another, can.
export const independentShots=(target,proof)=>Boolean(target && proof && target!==proof && proof.quote.length>1)

// A batch must not edit the shot another edit in the same batch relies on as proof.
export const proofsUnchanged=rows=>rows.every(({proof})=>!rows.some(row=>row.target===proof))
