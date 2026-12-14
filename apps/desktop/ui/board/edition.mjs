const same=(a,b)=>a.target.project===b.target.project && a.target.season===b.target.season &&
  a.target.episode===b.target.episode && a.operation===b.operation && a.sha256===b.sha256

export function selectEpisodes(heads,{project,season,episode}) {
  return heads.filter(({target:t})=>t.project===project && t.episode &&
    (!season || t.season===season) && (!episode || t.episode===episode))
    .sort((a,b)=>a.target.season-b.target.season || a.target.episode-b.target.episode)
}

export function gaps(heads) {
  const result=[]
  let season,last
  for (const {target:t} of heads) {
    if (season!==t.season) { season=t.season; last=0 }
    if (last+1<t.episode) result.push('第 '+season+' 季 · 第 '+(last+1)+
      (t.episode===last+2?'':' 至 '+(t.episode-1))+' 集')
    last=t.episode
  }
  return result
}

const stale='有新稿保存，请重新打开导出，核对版本。'
const digest=async text=>Array.from(new Uint8Array(
  await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),
  n=>n.toString(16).padStart(2,'0')).join('')

// Capture the complete selection first. Re-read it after the last batch, including new episodes.
export async function assemble(shelf,heads,scope,signal) {
  const expected=selectEpisodes(heads,scope)
  if (!expected.length) throw new RangeError('这里还没有已保存的分集。')
  const pages=[]
  const {project}=scope
  for (let i=0;i<expected.length;i+=16) {
    signal.throwIfAborted()
    const batch=expected.slice(i,i+16)
    const operations=batch.map(p=>p.operation)
    const originals=await shelf('sources',{project,operations})
    if(originals.length!==batch.length) throw new Error(stale)
    for (const [j,original] of originals.entries()) {
      const {status,receipt,revision,text}=original
      if(status!=='saved'||!same(batch[j],receipt)) throw new Error(stale)
      if(typeof text!=='string'||!text.trim()||await digest(text)!==receipt.sha256)
        throw new Error('有一集与保存记录不符，请先查看历史版本。')
      const {season,episode}=receipt.target
      pages.push({season,episode,text,version:revision.number,hash:receipt.sha256})
    }
  }
  signal.throwIfAborted()
  const current=selectEpisodes(await shelf('episodes',{project}),scope)
  if(current.length!==expected.length||current.some((entry,n)=>!same(entry,expected[n]))) throw new Error(stale)
  return pages
}

export function filename(title,label,format) {
  const safe=Array.from(title.replace(/[\\/:*?"<>|\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g,'_')).slice(0,56).join('')
  return '《'+safe+'》'+label+'.'+format
}
