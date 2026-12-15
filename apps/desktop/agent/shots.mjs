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
  const shots=new Map()
  function label(text,origin,writable) {
    let i=0
    return bySpeech(text,(span,start)=>{
      const id=String(origin)+'-'+(++i)
      const quote=span.trim()
      shots.set(id,{origin,writable,quote,at:start+span.indexOf(quote)})
      return '【'+id+'】'+span
    })
  }
  return {shots,label}
}

// Keep the closing tail at the same length for manual and continuous review.
// A partial head may start mid-sentence, so only complete shots after it are citable.
export function closingTail(text='') {
  const excerpt=Array.from(text).slice(-1800).join('')
  return {excerpt,partial:excerpt.length<text.length}
}

export function closingText(closing) {
  const text=closing?.excerpt
  if (!text) return ''
  if (!closing.partial) return text
  const {shots,label}=indexShots()
  label(text,'closing',false)
  const first=shots.get('closing-1')
  return first ? text.slice(first.at+first.quote.length).trimStart() : ''
}

export const shotId=s=>typeof s==='string' ? (s.match(/^【([^【】]+)】$/u)?.[1] ?? s) : undefined

// One shot cannot vouch for itself. Any other indexed shot, in this episode or another, can.
export const independentShots=(target,proof)=>Boolean(target && proof && target!==proof && proof.quote.length>1)

// A batch must not edit the shot another edit in the same batch relies on as proof.
export const proofsUnchanged=rows=>rows.every(({proof})=>!rows.some(row=>row.target===proof))
