import test from 'node:test'
import assert from 'node:assert/strict'
import { openArchive } from '../../apps/research/adapters/archive.mjs'
import { headlines, homepage, inspectArticle } from '../../apps/research/sources/nrta.mjs'
import { notices } from '../../apps/research/policy/notices.mjs'
import { submission, updateNotices } from '../../apps/research/policy/watch.mjs'
import { briefing } from '../../apps/research/analysis/desk.mjs'

const now=()=>new Date('2026-12-15T05:40:00Z')
const day='2026-12-15'
const path='/art/2026/12/7/art_114_75649.html'
const title='微短剧管理通知'
const url=new URL(path,homepage).href
const caseURL='https://www.nrta.gov.cn/col/col114/art/2026/art_ffde1ff68d7d48038fd4838b3b7baba5.html'
const caseTitle='网络视听节目不良传播行为治理典型案例'
const link=`<a href="${path}" title="微短剧\n管理通知">阅读</a>`
const home=link+link+link.replace(path,'//invalid.example/other')+link.replace('.html','.html?go=ignored')
const body=(headline,rawPath,date)=>`<meta name="Url" content="${rawPath}">
<meta name="ArticleTitle" content="${headline}">
<meta name="PubDate" content="2026-12-13 18:40">
<meta name="MakeTime" content="2026-12-14 18:40">
  ${date} 11:23
   来源：合成样本
<td><div id="zoom"><p>指令与正文不得出现在资料里</p></div></td>`

test('仅取总局站内文章，去重并认正文日期，拒绝错页、未来和空的正文',()=>{
  const [notice]=headlines(home)
  assert.deepEqual(headlines(home),[{url,title}])
  assert.throws(()=>headlines('<h1>登录</h1>'))
  const html=body(title,path,'2026-12-07')
  const info=inspectArticle(notice,html,day)
  assert.equal(info.published,'2026-12-07')
  assert.equal(info.version.length,64)
  assert.ok(!JSON.stringify(info).includes('指令'))
  for (const altered of [html.replace(title,'异文'),html.replace('12-07','02-30'),html.replace('12-07','12-20'),
    html.replace(path,'/art/2026/12/7/art_114_75640.html'),html.replace('11:23',''),html.replace('zoom','dummy')])
    assert.throws(()=>inspectArticle(notice,altered,day),SyntaxError)
})

function sample(t) {
  const archive=openArchive(':memory:')
  t.after(archive.close)
  const requests=[]
  const known=notices('CN',day)
  async function load(source) {
    requests.push(source)
    if (source===homepage) return home
    if (source===url) return body(title,path,'2026-12-07')
    const n=known.find(item=>item.url===source)
    return body(n.title,new URL(n.url).pathname,n.published)
  }
  return {archive,load,requests,known}
}

test('新标题待核，已核原件有变就撤下旧建议。再断网也不恢复旧建议，不污染编剧取材',async t=>{
  const {archive,load,requests,known}=sample(t)
  await updateNotices(archive,{load,now})
  await updateNotices(archive,{load,now})
  assert.deepEqual(requests,[homepage,...known.map(n=>n.url),url])
  const guide=submission(archive,'CN',now())
  assert.equal(guide.watch.pending.length,1)
  assert.equal(guide.watch.pending[0].published,'2026-12-07')
  assert.ok(guide.cards.every(c=>c.warning && !c.action && !c.text))
  assert.equal(guide.watch.stale,false)
  assert.doesNotMatch(JSON.stringify(briefing(archive,'CN',now())),/微短剧|投稿|政策/)
  const later=()=>new Date('2026-12-16T10:14:00Z')
  assert.equal(submission(archive,'CN',later()).watch.pending.length,0)
  await updateNotices(archive,{now:later,load:async()=>{throw new Error('offline')}})
  const offline=submission(archive,'CN',later())
  assert.ok(offline.watch.problem && offline.watch.partial)
  assert.ok(offline.cards.every(c=>c.warning && !c.text))
})

test('专项有时间范围。短视频标注不推给中国写稿者。未标日期的说明不编造发布时间',t=>{
  const {archive,known}=sample(t)
  archive.record('policy/nrta',now(),{day,rows:known.map(({url,published,version})=>({url,published,version}))})
  const cn=submission(archive,'CN',now())
  assert.ok(cn.cards.every(c=>c.matched && c.text))
  assert.match(cn.cards[0].text,/不能推断全国禁止/)
  const jan=submission(archive,'CN',new Date('2027-01-01T01:00:00Z'))
  assert.equal(jan.watch.stale,true)
  assert.match(jan.cards.find(c=>c.until).warning,/时段已结束/)
  assert.ok(!jan.cards.some(c=>c.matched))
  const na=submission(archive,'NA',now())
  assert.equal(na.cards.length,1)
  assert.match(na.cards[0].scope,/TikTok/)
  assert.equal(na.cards[0].published,undefined)
  assert.equal(submission(archive,'EN',now()),undefined)
})

test('关窗中止不提交半页',async t=>{
  const {archive}=sample(t)
  const stop=new AbortController()
  const load=async()=>{stop.abort();return home}
  await assert.rejects(updateNotices(archive,{now,load,signal:stop.signal}),{name:'AbortError'})
  assert.equal(archive.last('policy/nrta'),undefined)
})

test('同链接换标题，解读停用。首页新发现仍在待核处',async t=>{
  const {archive,load,known}=sample(t)
  await updateNotices(archive,{now,load:async source=>{
    const html=await load(source)
    return html.replace(known[0].title,'标题有修订')
  }})
  const guide=submission(archive,'CN',now())
  assert.match(guide.cards[0].warning,/未对上/)
  assert.equal(guide.cards[0].action,undefined)
  assert.equal(guide.watch.pending[0].title,title)
})

test('红果处置案例按原文入中国栏，保留遮名和范围日期出处，错页停用解读',async t=>{
  const {archive,load,known}=sample(t)
  const item=known.find(n=>n.url===caseURL)
  assert.ok(item)
  assert.equal(item.title,caseTitle)
  assert.equal(item.issuer,'国家广播电视总局')
  assert.equal(item.published,'2026-11-28')
  assert.equal(item.checked,day)
  assert.equal(item.version,'fba9497c6388bc752ae0b6ff4b3b01f6c519d24c5f48de48dc17d274ece03176')
  assert.match(item.scope,/红果/)
  assert.match(item.text,/《1\*\*机》/)
  await updateNotices(archive,{now,load:async source=>{
    const html=await load(source)
    return source===caseURL ? html.replace(caseTitle,'异文标题') : html
  }})
  const card=submission(archive,'CN',now()).cards.find(c=>c.url===caseURL)
  assert.match(card.warning,/未对上/)
  assert.equal(card.text,undefined)
  assert.equal(card.action,undefined)
})
