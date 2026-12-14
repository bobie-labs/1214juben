import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setImmediate } from 'node:timers/promises'
import { startPreview } from '../../ops/preview/host.mjs'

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
