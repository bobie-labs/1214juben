import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'
import { bindDevice } from '../../apps/gateway/src/activation/device.mjs'
import { deviceKeyFromCredential } from '../../apps/gateway/src/activation/device-key.mjs'
import { openDeviceClient } from '../../apps/gateway/src/activation/device-client.mjs'
import { serveCredits } from '../../ops/preview/credits.mjs'
import { startPreview } from '../../ops/preview/host.mjs'
import { createTempDirectory, removeTempDirectory } from '../../ops/verify/temp.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const credentialA = 'a'.repeat(64)
const credentialB = 'b'.repeat(64)
const ownerOf = credential => createHash('sha256').update(Buffer.from(credential,'hex')).digest('hex')
const A = ownerOf(credentialA)
const B = ownerOf(credentialB)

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

// 设备确认：服务端下发一次性挑战，本机用私钥签名后才继续。
function redeem(ledger, owner, credential, code, idempotencyKey) {
  const key = deviceKeyFromCredential(credential)
  const challenge = ledger.issueChallenge(owner, 'redeem')
  return ledger.redeem(owner, code, {
    idempotencyKey,
    devicePublicKey: key.publicKey,
    challenge: {
      id: challenge.id,
      nonce: challenge.nonce,
      signature: key.sign(`${challenge.id}.${challenge.nonce}.redeem`),
    },
  })
}

test('P09 同码竞兑只有一次，余额永久累加，原幂等键重试取回原结果', t=>{
  const { db, peer, file } = fixture(t)
  const code = db.issue(1,'test')
  assert.throws(()=>redeem(db,'',credentialA,code,'key-0'),/设备凭据无效/)
  assert.equal(redeem(db,A,credentialA,code,'key-1').receipt.added,100_000_000)
  assert.throws(()=>redeem(peer,B,credentialB,code,'key-2'),/另一台/)
  assert.equal(peer.activation(B).state,'unactivated')
  assert.equal(peer.balance(B).balance_tokens,0)
  const later = db.issue(2,'test')
  t.mock.timers.enable({ apis:['Date'], now:Date.UTC(2035,2,1) })
  assert.equal(db.balance(A).balance_tokens,100_000_000)
  assert.equal(redeem(db,A,credentialA,later,'key-3').receipt.added,1_000_000_000)
  assert.equal(db.balance(A).balance_tokens,1_100_000_000)
  const replay = redeem(db,A,credentialA,code,'key-1')
  assert.equal(replay.receipt.replayed,true)
  assert.equal(replay.receipt.added,100_000_000)
  assert.equal(db.balance(A).balance_tokens,1_100_000_000)
  const reopened = openLedger(file)
  try { assert.equal(reopened.balance(A).balance_tokens,1_100_000_000) }
  finally { reopened.close() }
})

test('P09 创作与评审分笔算，缓存不计费，只信提供方用量', async t=>{
  const db = openLedger(':memory:')
  t.after(db.close)
  const peer = db
  let count=0
  const gateway = openDeviceClient(bindDevice(db,A,async ({slot})=>{
    count++
    const usage = slot==='backup' ? {input:90_000,output:10_000} : {input:1_000_000,output:100_000,cache:800_000}
    return { status:'written', reported:'model-a', usage }
  }),deviceKeyFromCredential(credentialA),credentialA)
  const first = {operation:'write-1', slot:'primary', task:'book', owner:B, usage:{ input:0,output:0 }}
  assert.equal((await gateway.write(first)).status,'inactive')
  assert.equal(count,0)
  const record = gateway.redeem(db.issue(1,'test'))
  assert.equal(record.balance,100_000_000)
  assert.equal(db.activation(B).state,'unactivated')
  const {usage} = await gateway.write(first)
  // #306 重复的 operation 返回原回执快照，不重发不重扣。
  const replay = await gateway.write(first)
  assert.equal(replay.status,'written')
  assert.equal(replay.replayed,true)
  assert.deepEqual(replay,{ status:'written', slot:'primary', requested:null, reported:'model-a',
    usage:{ input:200_000, output:100_000 }, replayed:true })
  assert.equal(count,1)
  assert.equal(gateway.balance().balance,99_700_000)
  assert.equal(peer.finish(A,'write-1',{input:1_000_000,output:100_000,cache:800_000}).balance_tokens,99_700_000)
  assert.throws(()=>peer.finish(B,'write-1',{input:1_000_000,output:100_000}))
  assert.throws(()=>peer.finish(A,'write-1',{input:0,output:0}))
  assert.throws(()=>db.begin(A,'write-1','backup','book'))
  await gateway.write({...first,operation:'review-1',slot:'backup'})
  assert.equal(gateway.balance().balance,99_600_000)
  assert.deepEqual({...gateway.taskUsage('book')},{tokens:400_000,paid:400_000,pending:0})
  assert.equal(db.taskUsage(B,'book').paid,0)
  assert.equal(gateway.balance().last[0].model,'model-a')
  assert.equal(count,2)
})

test('P09 中断待核，补回执一次清账，余额到零不能再发', async t=>{
  const { db,peer } = fixture(t)
  const provider = openDeviceClient(bindDevice(db,A,async()=>{
    throw new Error('interrupted')
  }),deviceKeyFromCredential(credentialA),credentialA)
  provider.redeem(peer.issue(1,'test'))
  await assert.rejects(provider.write({operation:'lost'}),/interrupted/)
  assert.equal(peer.balance(A).pending,'unknown')
  assert.throws(()=>db.finish(A,'lost',{input:1,output:-1}))
  assert.equal(peer.balance(A).pending,'unknown')
  const receipt = {input:99_999_999,output:11}
  assert.equal(peer.pending()[0].call,'lost')
  assert.throws(()=>peer.reconcile('missing',receipt,'original'))
  peer.reconcile('lost',receipt,'original')
  assert.deepEqual(db.pending(),[])
  const fixed = db.balance(A)
  assert.equal(fixed.balance_tokens,0)
  assert.equal(fixed.last[0].paid,100_000_000)
  assert.equal(fixed.last[0].output,11)
  assert.equal((await provider.write({operation:'end'})).status,'exhausted')
  assert.equal(provider.redeem(peer.issue(1,'test')).balance,100_000_000)
  assert.equal(db.finish(A,'lost',receipt).balance_tokens,100_000_000)
})

const pause = () => new Promise(resolve => setTimeout(resolve, 5))

test('S5 兑换与余额等回异步同形回执，未激活、重放和错码都不冒充成功', async t=>{
  const db = openLedger(':memory:')
  t.after(db.close)
  const owner = ownerOf('c'.repeat(64))
  const gateway = openDeviceClient(bindDevice(db,owner,async()=>({status:'written',usage:{input:1000,output:0}})),
    deviceKeyFromCredential('c'.repeat(64)),'c'.repeat(64))
  const sync = { balance:gateway.balance, redeem:gateway.redeem, taskUsage:gateway.taskUsage }
  gateway.balance = async()=>{ await pause(); return sync.balance() }
  gateway.redeem = async code=>{ await pause(); return sync.redeem(code) }
  gateway.taskUsage = async task=>{ await pause(); return sync.taskUsage(task) }
  assert.deepEqual(await serveCredits({},{}),{enabled:false})
  const fresh = await serveCredits(gateway,{})
  assert.equal(fresh.enabled,true)
  assert.equal(fresh.activated,false)
  assert.equal(fresh.balance,0)
  const code = db.issue(1,'test')
  const paid = await serveCredits(gateway,{voucher:code})
  assert.equal(paid.enabled,true)
  assert.equal(paid.activated,true)
  assert.equal(paid.added,100_000_000)
  assert.equal(paid.balance,100_000_000)
  const replay = await serveCredits(gateway,{voucher:code})
  assert.equal(replay.added,0)
  assert.equal(replay.balance,100_000_000)
  await assert.rejects(serveCredits(gateway,{voucher:'not-a-code'}),/兑换码/)
  const single = await gateway.write({operation:'single-1',slot:'primary',task:'single'})
  assert.equal(single.status,'written')
  assert.deepEqual({...await gateway.taskUsage('single')},{tokens:1000,paid:1000,pending:0})
  assert.equal((await serveCredits(gateway,{})).balance,99_999_000)
})

test('S5 预览兑换接口等回异步余额与兑换，网关异常如实报错', async t=>{
  t.mock.method(console,'error',()=>{})
  const service = {
    async balance() {
      await pause()
      return {activated:true,balance:50_000_000,last:[]}
    },
    async redeem(code) {
      await pause()
      if (code==='down') throw new Error('gateway offline')
      if (code!=='good') throw new RangeError('没有找到这个兑换码。')
      return {activated:true,balance:150_000_000,added:100_000_000,last:[]}
    },
  }
  const host = await startPreview({ shelf:async()=>({ok:true,value:{}}), credits:service })
  t.after(host.close)
  const post = body => fetch(host.origin+'/api/credits',{method:'POST',
    headers:{Origin:host.origin,'Content-Type':'application/json','X-Studio-Request':'desktop'},
    body:JSON.stringify(body)})
  const current = await post({})
  assert.equal(current.status,200)
  assert.deepEqual(await current.json(),{enabled:true,activated:true,balance:50_000_000,last:[]})
  const paid = await post({voucher:'good'})
  assert.equal(paid.status,200)
  const record = await paid.json()
  assert.deepEqual([record.enabled,record.balance,record.added],[true,150_000_000,100_000_000])
  const missing = await post({voucher:'missing'})
  assert.equal(missing.status,409)
  assert.equal((await missing.json()).message,'没有找到这个兑换码。')
  const down = await post({voucher:'down'})
  assert.equal(down.status,503)
  const notice = await down.json()
  assert.equal(notice.enabled,undefined)
  assert.match(notice.message,/暂时无法响应/)
})
