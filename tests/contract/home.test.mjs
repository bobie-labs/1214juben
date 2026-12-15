import { test } from 'node:test'
import assert from 'node:assert/strict'
import { selectBooks, counts, destination, pointer, resumeCards, progressTitle } from '../../apps/desktop/ui/shell/catalog.mjs'
import { startPreview } from '../../ops/preview/host.mjs'

const books = [
  { project: {id:'a',title:'末班车',market:'CN'}, entries:[pointer('a',2,'outline'),pointer('a',1,1),pointer('a',2,1)] },
  { project: {id:'b',title:'末班车',market:'NA'}, entries:[pointer('b',1,'inspiration')] },
  { project: {id:'c',title:'A岛',market:'CN'}, entries:[] },
]

test('作品首页按保存的具体稿件统计，同名两部和跨季同集都能分别打开', () => {
  assert.deepEqual(counts(books), { works:3, cn:2, na:1, ideas:1, plans:1, episodes:2 })
  assert.deepEqual(selectBooks(books,{query:'　末班 ', region:'NA'}),[books[1]])
  assert.deepEqual(selectBooks(books,{query:'ａ'}),[books[2]])
  assert.deepEqual(selectBooks(books,{section:'episodes'}),[books[0]])
  assert.deepEqual(selectBooks(books,{section:'world'}),[])
  assert.deepEqual(destination(books[0],'episodes'),pointer('a',1,1))
  assert.deepEqual(destination(books[2],'home'),pointer('c',1,'inspiration'))
  assert.deepEqual(pointer('a',2,'world'),{project:'a',document:'world'})
})

test('浏览器只取到界面资源，外站和不完整请求碰不到本机作品库', async t => {
  let calls = 0
  const { origin, close } = await startPreview({ shelf:async cmd=>{
    calls++
    assert.deepEqual(cmd,{action:'catalog'})
    return { ok:true, value:books }
  } })
  t.after(close)
  const get = path => fetch(origin + path)
  const home = await get('/')
  assert.match(home.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  assert.match(await home.text(), /漫剧工坊/)
  for (const file of ['/shell/main.mjs','/board/editor.css','/bridge/api.mjs']) {
    assert.equal((await get(file)).status,200,file)
  }
  for (const path of ['/api/shelf','/ops/preview/host.mjs','/private/gateway.env','/%2e%2e%2fAGENTS.md','/../AGENTS.md']) {
    assert.equal((await get(path)).status,404,path)
  }
  const post = (headers, body='{"action":"catalog"}') =>
    fetch(origin+'/api/shelf',{method:'POST',headers,body})
  const headers = {origin,'content-type':'application/json','x-studio-request':'desktop'}
  assert.equal((await post({...headers,origin:'https://outside.invalid'})).status,403)
  assert.equal((await post({...headers,'x-studio-request':''})).status,403)
  assert.equal((await post({...headers,'content-type':'text/plain'})).status,403)
  assert.equal((await post(headers,'{')).status,400)
  assert.equal(calls,0)
  assert.deepEqual(await (await post(headers)).json(),books)
  assert.equal(calls,1)
})

test('首页继续创作按作品 ID 和季优先显示进行中与待继续委托，同名、别季、空页和结束态不串', () => {
  const planBooks = [
    { project:{id:'a',title:'末班车',market:'CN'}, entries:[pointer('a',1,1)], updated_ms:100 },
    { project:{id:'b',title:'末班车',market:'NA'}, entries:[], updated_ms:200 },
    { project:{id:'c',title:'A岛',market:'CN'}, entries:[pointer('c',1,2),pointer('c',1,1)], updated_ms:300 },
    { project:{id:'d',title:'暗房',market:'CN'}, entries:[pointer('d',2,1)], updated_ms:400 },
    { project:{id:'e',title:'空页',market:'CN'}, entries:[], updated_ms:500 },
  ]
  const plan = (project,season,extra) => ({
    id:'p'+project+season, project, season, state:'paused', phase:'write', cursor:1, start:1, end:3,
    saved:0, skipped:0, onlyPolish:false, level:null, total:null, finishedItems:0, began:10, finished:null, ...extra,
  })
  const plans = [
    plan('x',1,{state:'running',began:90}),
    plan('a',2,{state:'paused',began:40}),
    plan('b',2,{state:'running',cursor:3,start:3,end:4,began:50}),
    plan('c',1,{state:'ended',began:10,finished:60}),
    plan('d',1,{state:'done',start:1,end:2,cursor:3,saved:2,began:30,finished:70}),
  ]
  const cards = resumeCards(planBooks,plans)
  assert.deepEqual(cards.map(card => card.plan ? [card.book.project.id,card.plan.id] : [card.book.project.id,card.entry.episode]),[
    ['b','pb2'],['a','pa2'],['d','pd1'],['c',2],
  ])
  assert.equal(cards[0].book.project.title,'末班车')
  assert.equal(cards[1].book.project.title,'末班车')
  assert.equal(cards[1].plan.season,2)
  assert.equal(cards[0].plan.cursor,3)
  assert.deepEqual(resumeCards(planBooks,[]).map(card=>[card.book.project.id,card.entry.episode]),[
    ['a',1],['c',2],['d',1],
  ])
  const filtered = resumeCards(selectBooks(planBooks,{query:'末班'}),plans)
  assert.deepEqual(filtered.map(card=>[card.book.project.id,card.plan.season]),[['b',2],['a',2]])
  assert.equal(progressTitle(plan('b',2,{state:'running',cursor:3})),'正在写第 3 集')
  assert.equal(progressTitle(plan('a',2,{state:'paused'})),'已暂停')
  assert.equal(progressTitle(plan('a',2,{state:'interrupted'})),'已中断')
  assert.equal(progressTitle(plan('d',1,{state:'done'})),'已交稿')
  assert.equal(progressTitle(plan('c',1,{state:'ended'})),'已结束')
  assert.equal(progressTitle(plan('a',2,{state:'running',phase:'sketch'})),'正在构思铺垫和落点')
})
