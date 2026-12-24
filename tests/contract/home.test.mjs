import { test } from 'node:test'
import assert from 'node:assert/strict'
import { selectBooks, counts, destination, pointer, resumeCards, progressTitle } from '../../apps/desktop/ui/shell/catalog.mjs'
import { startPreview } from '../../ops/preview/host.mjs'
import { createMemoryShelf } from './memory-shelf.mjs'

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

test('离线预览的首页只读进度返回空列表，其他委托命令被拒，手写经保存入口保存且 /api/shelf 不直写', async t => {
  const inner = createMemoryShelf()
  const shelfCalls = []
  const shelf = async cmd => {
    shelfCalls.push(cmd)
    if (cmd.action === 'catalog') return { ok:true, value:books }
    return inner(cmd)
  }
  const { origin, close } = await startPreview({ shelf })
  t.after(close)
  const headers = { origin, 'content-type':'application/json', 'x-studio-request':'desktop' }
  const post = (path, body) => fetch(origin + path, { method:'POST', headers, body:JSON.stringify(body) })
  const progress = await post('/api/goal', { action:'progress' })
  assert.equal(progress.status,200)
  assert.deepEqual(await progress.json(),[])
  assert.deepEqual(shelfCalls,[])
  for (const action of ['status','start','stop','resume','end','restore','compare','unknown']) {
    const response = await post('/api/goal', { action })
    assert.equal(response.status,409,action)
    assert.match((await response.json()).message,/暂未连接编剧/)
  }
  assert.deepEqual(shelfCalls,[])
  const write = await post('/api/write', { kind:'compose' })
  assert.equal(write.status,409)
  assert.equal((await write.json()).message,'当前可以手写，暂未连接编剧。')
  const save = { action:'save', target:{ project:'00000000-0000-4000-8000-0000000000a1', season:1, episode:1 },
    operation:'00000000-0000-4000-8000-000000000001', base:{ number:0 }, text:'离线仍可手写。' }
  const direct = await post('/api/shelf', save)
  assert.equal(direct.status, 403)
  assert.deepEqual(shelfCalls, [])
  const response = await post('/api/save', save)
  assert.equal(response.status, 200)
  const saved = await response.json()
  assert.equal(saved.text, save.text)
  assert.equal(saved.readback.state, 'confirmed')
  assert.equal(saved.revision.number, 1)
  assert.deepEqual(shelfCalls.map(cmd => cmd.action), ['read', 'save', 'read'])
})

test('首页继续创作按作品 ID 和季显示各季进行中委托，同名、别季、旧交卷、空页和结束态不串', () => {
  const planBooks = [
    { project:{id:'a',title:'末班车',market:'CN'}, entries:[pointer('a',1,1)], updated_ms:100 },
    { project:{id:'b',title:'末班车',market:'NA'}, entries:[], updated_ms:200 },
    { project:{id:'c',title:'A岛',market:'CN'}, entries:[pointer('c',1,2),pointer('c',1,1)], updated_ms:300 },
    { project:{id:'d',title:'暗房',market:'CN'}, entries:[pointer('d',2,1)], updated_ms:400 },
    { project:{id:'e',title:'空页',market:'CN'}, entries:[], updated_ms:500 },
    { project:{id:'f',title:'旧稿',market:'CN'}, entries:[pointer('f',1,1)], updated_ms:600 },
  ]
  const plan = (project,season,extra) => ({
    project, season, state:'paused', phase:'write', cursor:1, start:1, end:3,
    saved:0, skipped:0, onlyPolish:false, level:null, total:null, finishedItems:null,
    began:10, finished:null, ...extra,
  })
  const plans = [
    plan('x',1,{state:'running',began:90}),
    plan('a',2,{state:'paused',began:40}),
    plan('b',2,{state:'running',cursor:3,start:3,end:4,began:50}),
    plan('c',1,{state:'ended',began:10,finished:60}),
    plan('d',1,{state:'done',start:1,end:2,cursor:3,saved:2,began:30,finished:500}),
    plan('f',1,{state:'done',start:1,end:2,cursor:3,saved:2,began:20,finished:100}),
  ]
  const key = card => card.plan
    ? [card.book.project.id,card.plan.season,card.plan.state]
    : [card.book.project.id,card.entry.episode]
  const cards = resumeCards(planBooks,plans)
  assert.deepEqual(cards.map(key),[
    ['b',2,'running'],['a',2,'paused'],['f',1],['d',1,'done'],['c',2],
  ])
  assert.equal(cards[0].book.project.title,'末班车')
  assert.equal(cards[1].book.project.title,'末班车')
  assert.equal(cards[1].plan.season,2)
  assert.equal(cards[0].plan.cursor,3)
  assert.deepEqual(resumeCards(planBooks,[]).map(key),[
    ['f',1],['d',1],['c',2],['a',1],
  ])
  const filtered = resumeCards(selectBooks(planBooks,{query:'末班'}),plans)
  assert.deepEqual(filtered.map(card=>[card.book.project.id,card.plan.season]),[['b',2],['a',2]])
  assert.equal(progressTitle(plan('b',2,{state:'running',cursor:3})),'正在写第 3 集')
  assert.equal(progressTitle(plan('a',2,{state:'paused'})),'已暂停')
  assert.equal(progressTitle(plan('a',2,{state:'interrupted'})),'已中断')
  assert.equal(progressTitle(plan('d',1,{state:'done'})),'已交稿')
  assert.equal(progressTitle(plan('c',1,{state:'ended'})),'已结束')
  assert.equal(progressTitle(plan('a',2,{state:'running',phase:'outline',onlyPolish:true,level:'deep'})),'正在打磨')
  assert.equal(progressTitle(plan('a',2,{state:'running',phase:'sketch'})),'正在写第 1 集')
})

test('五个新稿件不被旧交卷挤掉，同一作品的各季进行中委托先占位置', () => {
  const fresh = ['a','b','c','d','e'].map((id,i) => ({
    project:{id,title:'新稿'+id,market:'CN'},
    entries:[pointer(id,1,1)],
    updated_ms:900-i,
  }))
  const plan = (project,season,extra) => ({
    project, season, state:'done', phase:'write', cursor:2, start:1, end:1,
    saved:1, skipped:0, onlyPolish:false, level:null, total:null, finishedItems:null,
    began:10, finished:100, ...extra,
  })
  const oldDone = fresh.slice(0,4).map((book,i) =>
    plan(book.project.id,1,{began:10+i,finished:100+i}))
  const top = resumeCards(fresh,oldDone)
  assert.equal(top.length,5)
  assert.deepEqual(top.slice(0,4).map(card=>card.plan ? 'plan:'+card.book.project.id : card.book.project.id),[
    'a','b','c','d',
  ])
  assert.ok(top.every(card=>!card.plan))
  const work = { project:{id:'w',title:'长夜',market:'CN'}, entries:[pointer('w',1,1)], updated_ms:950 }
  const other = { project:{id:'z',title:'别处',market:'CN'}, entries:[pointer('z',1,1)], updated_ms:10 }
  const cards = resumeCards([work,other],[
    plan('w',1,{start:1,end:1,cursor:2,saved:1,began:10,finished:300}),
    plan('w',2,{state:'running',start:3,end:4,cursor:3,saved:0,began:200,finished:null}),
    plan('w',3,{state:'paused',start:1,end:3,cursor:2,saved:1,began:150,finished:null}),
    plan('z',1,{began:20,finished:400}),
  ])
  assert.deepEqual(cards.map(card=>card.plan
    ? [card.book.project.id,card.plan.season,card.plan.state]
    : [card.book.project.id,'saved']),[
    ['w',2,'running'],['w',3,'paused'],['z',1,'done'],
  ])
})
