import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'
import { bindDevice } from '../../apps/gateway/src/activation/device.mjs'
import { serveCredits } from '../../ops/preview/credits.mjs'
import { startPreview } from '../../ops/preview/host.mjs'
import { createTempDirectory, removeTempDirectory } from '../../ops/verify/temp.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const A = 'a'.repeat(64)
const B = 'b'.repeat(64)
function fixture(t) {
  const dir = createTempDirectory(root, 'wallet-')
  const file = join(dir,'test.sqlite')
  const db = openLedger(file)
  const peer = openLedger(file)
  t.after(()=>{
    peer.close()
    db.close()
    removeTempDirectory(root, dir)
  })
  return { file, db, peer }
}

test('P09 同码竞兑只有一次，余额永久累加，已兑换回执重放仍为 3500', t=>{
  const { db, peer, file } = fixture(t)
  const code = db.issue()
  assert.throws(()=>db.redeem('',code))
  assert.equal(db.redeem(A,code.toUpperCase()).added,200_000_000)
  assert.throws(()=>peer.redeem(B,code),/另一台/)
  assert.equal(peer.status(B).activated,false)
  assert.ok(peer.begin(A,'write','primary').send)
  db.finish(A,'write',{input:45_000_000,output:5_000_000})
  assert.equal(peer.status(A).balance,150_000_000)
  const later = peer.issue()
  t.mock.timers.enable({ apis:['Date'], now:Date.UTC(2035,2,1) })
  assert.equal(db.status(A).balance,150_000_000)
  assert.equal(db.redeem(A,later).balance,350_000_000)
  assert.equal(peer.redeem(A,later).added,0)
  const reopened = openLedger(file)
  try { assert.equal(reopened.redeem(A,code).balance,350_000_000) }
  finally { reopened.close() }
})

test('P09 创作与评审分笔算，缓存不打折，只信提供方用量', async t=>{
  const db = openLedger(':memory:')
  t.after(db.close)
  const peer = db
  let count=0
  const gateway = bindDevice(db,A,async ({slot})=>{
    count++
    const usage = slot==='backup' ? {input:90_000,output:10_000} : {input:1_000_000,output:100_000,cached:800_000}
    return { status:'written', reported:'model-a', usage }
  })
  const first = {operation:'write-1', slot:'primary', task:'book', owner:B, usage:{ input:0,output:0 }}
  assert.equal((await gateway.write(first)).status,'inactive')
  assert.equal(count,0)
  const record = await serveCredits(gateway,{owner:B,voucher:db.issue()})
  assert.equal(record.balance,200_000_000)
  assert.equal(db.status(B).activated,false)
  const {usage} = await gateway.write(first)
  // #306 重复的 operation 返回原回执快照，不重发不重扣。
  const replay = await gateway.write(first)
  assert.equal(replay.status,'written')
  assert.equal(replay.replayed,true)
  assert.deepEqual(replay,{ status:'written', slot:'primary', requested:null, reported:'model-a',
    usage:{ input:1_000_000, output:100_000 }, replayed:true })
  assert.equal(count,1)
  assert.equal(gateway.balance().balance,198_900_000)
  assert.equal(peer.finish(A,'write-1',usage).balance,198_900_000)
  assert.throws(()=>peer.finish(B,'write-1',usage))
  assert.throws(()=>peer.finish(A,'write-1',{input:0,output:0}))
  assert.throws(()=>db.begin(A,'write-1','backup','book'))
  await gateway.write({...first,operation:'review-1',slot:'backup'})
  assert.equal(gateway.balance().balance,198_800_000)
  assert.deepEqual({...gateway.taskUsage('book')},{tokens:1_200_000,paid:1_200_000,pending:0})
  assert.equal(db.taskUsage(B,'book').paid,0)
  assert.equal(gateway.balance().last[0].model,'model-a')
  assert.equal(count,2)
})

test('P09 中断待核，独立连接互斥，补回执一次清账，余额到零不能再发', async t=>{
  const { db,peer } = fixture(t)
  const provider = bindDevice(db,A,async()=>{
    assert.equal(peer.begin(A,'another','primary').send,false)
    throw new Error('interrupted')
  })
  provider.redeem(peer.issue())
  await assert.rejects(provider.write({operation:'lost'}),/interrupted/)
  assert.equal(peer.status(A).pending,'unknown')
  assert.equal(peer.begin(A,'again','primary').send,false)
  assert.throws(()=>db.finish(A,'lost',{input:1,output:-1}))
  assert.equal(peer.status(A).pending,'unknown')
  const receipt = {input:199_999_999,output:11}
  assert.equal(peer.pending()[0].call,'lost')
  assert.throws(()=>peer.reconcile('missing',receipt,'original'))
  peer.reconcile('lost',receipt,'original')
  assert.deepEqual(db.pending(),[])
  const fixed = db.status(A)
  assert.equal(fixed.balance,0)
  assert.equal(fixed.last[0].paid,200_000_000)
  assert.equal(fixed.last[0].output,11)
  assert.equal((await provider.write({operation:'end'})).status,'exhausted')
  assert.equal(provider.redeem(db.issue()).balance,200_000_000)
  assert.equal(db.finish(A,'lost',receipt).balance,200_000_000)
})

const pause = () => new Promise(resolve => setTimeout(resolve, 5))

test('S5 兑换与余额等回异步同形回执，未激活、重放和错码都不冒充成功', async t=>{
  const db = openLedger(':memory:')
  t.after(db.close)
  const owner = 'c'.repeat(64)
  const gateway = bindDevice(db,owner,async()=>({status:'written',usage:{input:1000,output:0}}))
  const sync = { balance:gateway.balance, redeem:gateway.redeem, taskUsage:gateway.taskUsage }
  gateway.balance = async()=>{ await pause(); return sync.balance() }
  gateway.redeem = async code=>{ await pause(); return sync.redeem(code) }
  gateway.taskUsage = async task=>{ await pause(); return sync.taskUsage(task) }
  assert.deepEqual(await serveCredits({},{}),{enabled:false})
  const fresh = await serveCredits(gateway,{})
  assert.equal(fresh.enabled,true)
  assert.equal(fresh.activated,false)
  assert.equal(fresh.balance,0)
  const code = db.issue()
  const paid = await serveCredits(gateway,{voucher:code})
  assert.equal(paid.enabled,true)
  assert.equal(paid.activated,true)
  assert.equal(paid.added,200_000_000)
  assert.equal(paid.balance,200_000_000)
  const replay = await serveCredits(gateway,{voucher:code})
  assert.equal(replay.added,0)
  assert.equal(replay.balance,200_000_000)
  await assert.rejects(serveCredits(gateway,{voucher:'not-a-code'}),/兑换码/)
  const single = await gateway.write({operation:'single-1',slot:'primary',task:'single'})
  assert.equal(single.status,'written')
  assert.deepEqual({...await gateway.taskUsage('single')},{tokens:1000,paid:1000,pending:0})
  assert.equal((await serveCredits(gateway,{})).balance,199_999_000)
})

test('S5 预览兑换接口等回异步余额与兑换，网关异常如实报错', async t=>{
  t.mock.method(console,'error',()=>{})
  const service = {
    async balance() {
      await pause()
      return {activated:true,balance:150_000_000,last:[]}
    },
    async redeem(code) {
      await pause()
      if (code==='down') throw new Error('gateway offline')
      if (code!=='good') throw new RangeError('没有找到这个兑换码。')
      return {activated:true,balance:350_000_000,added:200_000_000,last:[]}
    },
  }
  const host = await startPreview({ shelf:async()=>({ok:true,value:{}}), credits:service })
  t.after(host.close)
  const post = body => fetch(host.origin+'/api/credits',{method:'POST',
    headers:{Origin:host.origin,'Content-Type':'application/json','X-Studio-Request':'desktop'},
    body:JSON.stringify(body)})
  const current = await post({})
  assert.equal(current.status,200)
  assert.deepEqual(await current.json(),{enabled:true,activated:true,balance:150_000_000,last:[]})
  const paid = await post({voucher:'good'})
  assert.equal(paid.status,200)
  const record = await paid.json()
  assert.deepEqual([record.enabled,record.balance,record.added],[true,350_000_000,200_000_000])
  const missing = await post({voucher:'missing'})
  assert.equal(missing.status,409)
  assert.equal((await missing.json()).message,'没有找到这个兑换码。')
  const down = await post({voucher:'down'})
  assert.equal(down.status,503)
  const notice = await down.json()
  assert.equal(notice.enabled,undefined)
  assert.match(notice.message,/暂时无法响应/)
})
