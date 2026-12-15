import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setImmediate } from 'node:timers/promises'
import { startPreview } from '../../ops/preview/host.mjs'
import { shelfFailure } from '../../ops/preview/shelf.mjs'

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
    assert.deepEqual(received,['inspect_backup','import_copy','import_drafts'])
  } finally { await host.close() }
})

test('保存待核对仍可原地核对，新建、恢复副本和导入待核对先回首页查重', () => {
  const save = shelfFailure('save', { code: 'verify', message: '保存结果待核对' })
  assert.equal(save.code, 'verify')
  assert.equal(save.message, '还不能确认保存结果，请保留文字，再次保存会核对同一次操作。')
  for (const action of ['create', 'import_copy', 'import_drafts']) {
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
