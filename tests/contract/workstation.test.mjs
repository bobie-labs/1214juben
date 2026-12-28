import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setImmediate } from 'node:timers/promises'
import { startPreview } from '../../ops/preview/host.mjs'
import { shelfFailure } from '../../ops/preview/shelf.mjs'

test('工作台按浏览器相对路径加载规划模块，不公开本机服务或旧入口', async t => {
  const host = await startPreview({})
  t.after(() => host.close())
  const seen = new Set()
  async function load(url) {
    if (seen.has(url.href)) return
    seen.add(url.href)
    const response = await fetch(url)
    assert.equal(response.status, 200, url.href)
    assert.match(response.headers.get('content-type'), /javascript/)
    const source = await response.text()
    for (const [, path] of source.matchAll(/from ['"](\.[^'"]+\.mjs)['"]/g)) {
      await load(new URL(path, url))
    }
  }
  await load(new URL('/board/story-map.mjs', host.origin))
  assert.ok(seen.has(host.origin + '/planning/episode-plan-core.mjs'))
  for (const path of ['/agent/session.mjs', '/planning/agent/session.mjs',
    '/board/story-map-core.mjs', '/planning/%2e%2e%2fagent%2fsession.mjs']) {
    const response = await fetch(host.origin + path)
    assert.equal(response.status, 404, path)
    await response.text()
  }
})

test('跨季备份与散稿导入可超过单次稿纸限制，普通保存仍使用较小的上限',async()=>{
  const received=[]
  const host=await startPreview({shelf:async({action})=>{
    received.push(action)
    return {ok:true,value:{}}
  }})
  const body='雨'.repeat(1_401_000)
  const post=action=>fetch(host.origin+'/api/shelf',{
    method:'POST',headers:{Origin:host.origin,'Content-Type':'application/json','X-Studio-Request':'desktop'},
    body:JSON.stringify({action,backup:body}),
  })
  try {
    assert.equal((await post('save')).status,413)
    assert.equal((await post('inspect_backup')).status,200)
    assert.equal((await post('import_copy')).status,200)
    assert.equal((await post('import_drafts')).status,200)
    assert.equal((await post('import_exact')).status,200)
    assert.deepEqual(received,['inspect_backup','import_copy','import_drafts','import_exact'])
  } finally { await host.close() }
})

test('保存待核对仍可原地核对，新建、恢复副本和导入待核对先回首页查重', () => {
  const save = shelfFailure('save', { code: 'verify', message: '保存结果待核对' })
  assert.equal(save.code, 'verify')
  assert.equal(save.message, '还不能确认保存结果，请保留文字，再次保存会核对同一次操作。')
  for (const action of ['create', 'import_copy', 'import_drafts', 'import_exact']) {
    const result = shelfFailure(action, { code: 'verify', message: '建立作品后读回正文不一致' })
    assert.equal(result.code, 'verify')
    assert.match(result.message, /新作品可能已创建/)
    assert.match(result.message, /先回首页核对/)
    assert.match(result.message, /不要重复提交/)
    assert.ok(!/没有创建|再次保存|重新提交|重新导入|自动重试/.test(result.message), result.message)
  }
  const drafts = shelfFailure('import_drafts', {
    code: 'drafts', message: '第 1 集包含 NUL 空字符，可能是 UTF-16 等非 UTF-8 文本，请另存为 UTF-8 后再导入',
  })
  assert.match(drafts.message, /NUL.*另存为 UTF-8.*没有创建新作品/)
})

test('关窗时仍要等正在写的回执记完，其他网站无法在后台触发写稿',{timeout:4000},async()=>{
  const steps=[]
  const agent={
    async run(input,send,signal) {
      steps.push('started')
      send({type:'RUN_STARTED'},1)
      await once(signal,'abort')
      await setImmediate()
      await setImmediate()
      steps.push('recorded')
    },
  }
  const host=await startPreview({agent})
  const request=origin=>fetch(host.origin+'/api/write',{
    method:'POST',headers:{Origin:origin,'Content-Type':'application/json','X-Studio-Request':'desktop'},body:'{}',
  })
  try {
    assert.equal((await request('https://example.org')).status,403)
    assert.deepEqual(steps,[])
    const response=await request(host.origin)
    assert.equal(response.status,200)
    assert.deepEqual(steps,['started'])
  } finally {
    await host.close()
    steps.push('closed')
  }
  assert.deepEqual(steps,['started','recorded','closed'])
})
