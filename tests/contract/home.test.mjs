import { test } from 'node:test'
import assert from 'node:assert/strict'
import { selectBooks, counts, destination, pointer } from '../../apps/desktop/ui/shell/catalog.mjs'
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
