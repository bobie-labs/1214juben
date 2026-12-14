// One line of dialogue can contain several sentences. Keep the quoted speech intact
// so a full replacement never leaves a second copy of the tail in the manuscript.
const quotes=new Map([['“','”'],['‘','’'],['「','」'],['『','』'],['"','"']])
function bySpeech(text,mark) {
  return text.replace(/[^\r\n]+/gu,line=>{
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
      result+=mark(line.slice(first,i+1))
      first=i+1
      ended=false
    }
    const rest=line.slice(first)
    return result+(rest.trim()?mark(rest):rest)
  })
}

// Stable per request. Copying long Chinese quotes made the model confuse nearby actions.
export function indexShots() {
  const shots=new Map()
  function label(text,origin,writable) {
    let i=0
    return bySpeech(text,span=>{
      const id=String(origin)+'-'+(++i)
      shots.set(id,{origin,writable,quote:span.trim()})
      return '【'+id+'】'+span
    })
  }
  return {shots,label}
}

export const shotId=s=>typeof s==='string' ? (s.match(/^【([^【】]+)】$/u)?.[1] ?? s) : undefined
