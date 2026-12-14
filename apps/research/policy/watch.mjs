import { localDay } from '../sources/charts.mjs'
import { readPublicPage } from '../sources/public-page.mjs'
import { headlines, homepage, inspectArticle } from '../sources/nrta.mjs'
import { notices } from './notices.mjs'

const board='policy/nrta'
const chinaDay=at=>localDay('Asia/Shanghai',at)
const failure=e=>e instanceof SyntaxError ? '页面格式或标识有变化' : '暂时无法取回原文'

function latest(archive,last) {
  if (!last?.edition) return
  const page=archive.history(board,last.edition,last.edition)[0]
  if (page?.digest!==last.digest) throw new SyntaxError('公告索引与记录不一致')
  return page
}

export async function updateNotices(archive,{load=readPublicPage,now=()=>new Date(),force=false,signal}={}) {
  signal?.throwIfAborted()
  const day=chinaDay(now())
  const last=archive.last(board)
  if (!force && last?.edition===day) return
  const known=notices('CN',day)
  const previous=latest(archive,last)
  let candidates=[], problem
  try {
    const found=headlines(await load(homepage,signal))
    candidates=found.filter(item=>!known.some(n=>n.url===item.url)).slice(0,4)
  } catch (e) {
    signal?.throwIfAborted()
    problem=failure(e)
  }
  const rows=[]
  for (const {url,title} of [...known,...candidates]) {
    signal?.throwIfAborted()
    try {
      rows.push(inspectArticle({url,title},await load(url,signal),day))
    } catch (e) {
      signal?.throwIfAborted()
      // Disconnection cannot make a previously detected amendment go away.
      const old=previous?.rows.find(row=>row.url===url)
      rows.push({url,title,version:old?.version,published:old?.published,
        mismatch:e instanceof SyntaxError || old?.mismatch,error:failure(e)})
    }
  }
  signal?.throwIfAborted()
  return archive.record(board,now(),{day,rows},problem ?? null)
}

function card(n,current,day) {
  const changed=current?.version && (current.version!==n.version || current.published!==n.published)
  const expired=n.until && day>n.until
  const warning=changed?'原文已变，旧解读待复核':current?.mismatch?'原文未对上，旧解读待复核':
    expired?'专项时段已结束，后续要求待核':null
  const {issuer,subject,scope,url,checked,published,from,until}=n
  const basis={issuer,subject,scope,url,checked,published,from,until}
  if (warning) return {...basis,warning}
  return {...basis,text:n.text,action:n.action,
    matched:current?.version===n.version && !current?.error && !!n.version}
}

export function submission(archive,market,at) {
  if (market==='EN') return
  // Manual reviews are dated by the editorial desk in China.
  const day=chinaDay(at)
  const known=notices(market,day)
  if (market!=='CN') return {cards:known.map(n=>card(n,null,day))}
  const last=archive.last(board)
  const page=latest(archive,last)
  const stale=page?.edition!==day || page?.instant>at.toISOString()
  const rows=page?.rows ?? []
  const pending=rows.filter(r=>!known.some(n=>n.url===r.url))
  return {
    cards:known.map(n=>{
      const current=rows.find(r=>r.url===n.url)
      return card(n,stale && current ? {...current,error:'过期'} : current,day)
    }),
    watch:{url:homepage,checked:last?.instant,stale,problem:last?.error,
      partial:rows.some(r=>r.error),pending:stale?[]:pending.map(({url,title,published,error})=>
        ({url,title,published:error?null:published}))},
  }
}
