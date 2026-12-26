import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from './goal-book.mjs'

const textOf = req => {
  try {
    const data=JSON.parse(req.messages?.[1]?.content ?? '')
    return data?.档位 ? data : null
  } catch { return null }
}
const epTarget=(project,episode)=>({project,season:1,episode})
function put(b,key,target,text,number=1) {
  const page={status:'saved',text,revision:{number},receipt:{operation:randomUUID(),target}}
  b.pages.set(key,page)
  return page
}
function setDoc(b,season,document,text,number=1) {
  const key=season===undefined?document:'s'+season+':'+document
  const target=season===undefined?{project:b.request.project,document}:{project:b.request.project,season,document}
  return put(b,key,target,text,number)
}
function seedLegacy(b,{summary=true}={}) {
  if (summary) setDoc(b,1,'summary','本季约定：妹妹保管欠条。')
  else setDoc(b,1,'inspiration','旧作手记：妹妹保管欠条。')
  setDoc(b,undefined,'characters','妹妹嘴硬，姐姐沉默。')
  setDoc(b,undefined,'world','旧车站只剩一盏灯。')
  setDoc(b,1,'outline','第1集：欠条在票箱里。')
  put(b,1,epTarget(b.request.project,1),'第一集原稿。')
  put(b,2,epTarget(b.request.project,2),'第二集原稿。')
}
async function confirmedOf(b) {
  const {value}=await b.shelf({action:'episodes',project:b.request.project})
  return value.map(row=>({episode:row.target.episode,operation:row.operation,sha256:row.sha256}))
}
function polishMock({originals,after,calls}) {
  return req=>{
    const data=textOf(req)
    if (!data) return '场景'
    assert.equal(data.本次范围.some(row=>originals[String(row.episode)]===undefined),false)
    const stage=req.messages[0].content.includes('独立审读人')?'audit':
      req.messages[0].content.includes('清单是建议')?'edit':'outline'
    calls.push({stage,data,request:req})
    if (stage==='outline') return JSON.stringify({items:Object.keys(originals).map(ep=>({
      episode:Number(ep),work:'按作者要求调整第 '+ep+' 集。',
    }))})
    if (stage==='edit') return JSON.stringify({edits:Object.keys(originals).map(ep=>({
      episode:Number(ep),before:originals[ep],after:after[ep],
    }))})
    return JSON.stringify({keep:true,reason:'改后保留原人物与选择。'})
  }
}

test('没有写作委托的旧作可直接确认原稿，三档选择分别进入实际请求且只做一遍',async t=>{
  const levels=[
    ['light','稍微打磨','侧重台词和动作'],
    ['standard','打磨','可以重排关键场次'],
    ['deep','精细打磨','可跨集看弧光'],
  ]
  for (const [level,label,marker] of levels) await t.test(label,async t=>{
    const calls=[]
    let b
    b=fixture(t,(req,n)=>polishMock({originals:{1:'第一集原稿。',2:'第二集原稿。'},
      after:{1:'第一集打磨。',2:'第二集打磨。'},calls})(req,n))
    seedLegacy(b,{summary:false})
    const confirmed=await confirmedOf(b)
    const id=randomUUID()
    b.goals.execute({project:b.request.project,season:1,id,action:'start',onlyPolish:true,standalone:true,
      start:1,end:2,level,prompt:'按这档处理这两集。',confirmed})
    await b.goals.wait()
    const status=b.goals.execute({project:b.request.project,season:1,action:'polishStatus'})
    assert.equal(status.state,'done',status.message)
    assert.equal(status.level,level)
    assert.equal(status.start,1)
    assert.equal(status.end,2)
    assert.deepEqual(status.modified,[1,2])
    assert.equal(status.usage.paid,90)
    assert.deepEqual(status.confirmed,confirmed)
    assert.equal(calls.length,3)
    assert.equal(calls.every(call=>call.data.档位===level),true)
    assert.equal(calls.every(call=>call.data.委托范围.起===1 && call.data.委托范围.止===2),true)
    assert.deepEqual(calls[0].data.本次范围.map(row=>row.episode),[1,2])
    assert.equal(calls.every(call=>call.data.作者要求==='按这档处理这两集。'),true)
    assert.match(calls[0].request.messages[0].content,new RegExp(marker))
    assert.equal(calls.every(call=>call.request.task===id),true)
    const again=b.goals.execute({project:b.request.project,season:1,action:'polishStatus'})
    assert.equal(again.state,'done')
    assert.equal(calls.length,3)
  })
})

test('独立发起必须确认原稿范围和版本，确认后原稿变化会停住且不请求模型',async t=>{
  let b
  b=fixture(t,()=>{throw new Error('不应请求模型')})
  seedLegacy(b)
  const confirmed=await confirmedOf(b)
  const base={project:b.request.project,season:1,action:'start',onlyPolish:true,standalone:true,
    start:1,end:2,level:'light',prompt:'按当前原稿打磨。'}
  assert.throws(()=>b.goals.execute({...base,id:randomUUID()}))
  put(b,1,epTarget(b.request.project,1),'作者刚改过第一集。',2)
  const id=randomUUID()
  b.goals.execute({...base,id,confirmed})
  await b.goals.wait()
  const status=b.goals.execute({project:b.request.project,season:1,action:'polishStatus'})
  assert.equal(status.state,'paused')
  assert.match(status.message,/确认后原稿已有变化/)
  assert.equal(b.calls.length,0)
  assert.equal(b.pages.get(1).text,'作者刚改过第一集。')
  assert.equal(b.pages.get(1).revision.number,2)
})

test('写作写完一集交卷不自动发起打磨，写作和打磨账目可分开核对',async t=>{
  let mode='write'
  const polishCalls=[]
  let b
  b=fixture(t,(req,n)=>{
    if (mode==='write') return n===1?'原稿一。':'原稿二。'
    return polishMock({originals:{1:'原稿一。',2:'原稿二。'},
      after:{1:'打磨一。',2:'打磨二。'},calls:polishCalls})(req)
  })
  const project=b.request.project
  seedLegacy(b)
  // 清掉种子正文，让 #151 的连续写作从空稿写到交卷。
  b.pages.delete(1)
  b.pages.delete(2)
  b.goals.execute({...b.request,start:1,end:2,prompt:'写到第二集交卷。'})
  await b.goals.wait()
  const writingId=b.request.id
  assert.equal(b.calls.length,2)
  const written=b.goals.execute({project,season:1,action:'writingStatus'})
  assert.equal(written.state,'done')
  assert.equal(written.id,writingId)
  assert.equal(written.usage.paid,60)
  assert.deepEqual(b.goals.execute({project,season:1,action:'polishStatus'}),{state:'idle'})
  assert.equal(b.calls.length,2)
  assert.equal(b.credits.balance().balance,100_000_000-60)

  mode='polish'
  const confirmed=await confirmedOf(b)
  const polishId=randomUUID()
  b.goals.execute({project,season:1,id:polishId,action:'start',onlyPolish:true,standalone:true,
    start:1,end:2,level:'standard',prompt:'整部旧作单独打磨。',confirmed})
  await b.goals.wait()
  const polished=b.goals.execute({project,season:1,action:'polishStatus'})
  assert.equal(polished.state,'done',polished.message)
  assert.equal(polished.usage.paid,90)
  assert.equal(b.calls.length,5)
  const writingCalls=b.calls.slice(0,2), polishBills=b.calls.slice(2)
  assert.equal(writingCalls.every(call=>call.task===writingId),true)
  assert.equal(polishBills.every(call=>call.task===polishId),true)
  assert.equal(new Set(b.calls.map(call=>call.operation)).size,5)
  assert.equal(b.credits.taskUsage(writingId).paid,60)
  assert.equal(b.credits.taskUsage(polishId).paid,90)
  assert.equal(b.credits.balance().balance,100_000_000-150)
  assert.equal(b.goals.execute({project,season:1,action:'writingStatus'}).id,writingId)
  assert.equal(b.goals.execute({project,season:1,action:'polishStatus'}).id,polishId)
})

test('重开可恢复一集或整部，旧精修版本仍可读且恢复不重发模型',async t=>{
  const polishCalls=[]
  const originals={1:'第一集原稿。',2:'第二集原稿。'}
  const after={1:'第一集打磨。',2:'第二集打磨。'}
  let b
  b=fixture(t,(req,n)=>polishMock({originals,after,calls:polishCalls})(req,n))
  seedLegacy(b)
  const project=b.request.project
  const confirmed=await confirmedOf(b)
  const id=randomUUID()
  b.goals.execute({project,season:1,id,action:'start',onlyPolish:true,standalone:true,
    start:1,end:2,level:'deep',prompt:'打磨整部。',confirmed})
  await b.goals.wait()
  let plan=b.goals.execute({project,season:1,action:'polishStatus'})
  assert.equal(plan.state,'done',plan.message)
  const polishedOne=b.pages.get(1).receipt.operation
  const polishedTwo=b.pages.get(2).receipt.operation
  assert.equal(b.pages.get(1).text,after[1])
  assert.equal(b.pages.get(2).text,after[2])
  assert.equal(polishCalls.length,3)

  b.goals.execute({project,season:1,id,action:'restoreOne',version:plan.version,episode:1})
  await b.goals.wait()
  plan=b.goals.execute({project,season:1,action:'polishStatus'})
  assert.equal(plan.state,'done')
  assert.equal(plan.phase,'complete')
  assert.deepEqual(plan.restored,[1])
  assert.deepEqual(plan.modified,[1,2])
  assert.equal(b.pages.get(1).text,originals[1])
  assert.equal(b.pages.get(1).revision.number,3)
  assert.equal(b.pages.get(2).text,after[2])
  assert.equal(b.pages.get(2).revision.number,2)
  assert.equal(polishCalls.length,3)
  const oldPolish=(await b.shelf({action:'lookup',target:epTarget(project,1),operation:polishedOne})).value
  assert.equal(oldPolish.text,after[1])
  const compared=await b.goals.execute({project,season:1,id,action:'compare',episode:1})
  assert.equal(compared.before,originals[1])
  assert.equal(compared.after,after[1])
  assert.equal(polishCalls.length,3)

  b.goals.execute({project,season:1,id,action:'restore',version:plan.version})
  await b.goals.wait()
  plan=b.goals.execute({project,season:1,action:'polishStatus'})
  assert.equal(plan.state,'done')
  assert.equal(plan.phase,'restored')
  assert.deepEqual(plan.restored,[1,2])
  assert.equal(b.pages.get(1).text,originals[1])
  assert.equal(b.pages.get(1).revision.number,3)
  assert.equal(b.pages.get(2).text,originals[2])
  assert.equal(b.pages.get(2).revision.number,3)
  assert.equal(polishCalls.length,3)
  assert.equal(b.credits.taskUsage(id).paid,90)
  assert.equal((await b.shelf({action:'lookup',target:epTarget(project,2),operation:polishedTwo})).value.text,after[2])
  assert.throws(()=>b.goals.execute({project,season:1,id,action:'restoreOne',
    version:plan.version,episode:2}))
})

test('打磨中断恢复不重做已计费步骤，途中手改不覆盖作者稿',async t=>{
  await t.test('第一笔返回时停下，续做只补剩下两步',async t=>{
    const originals={1:'第一集原稿。'},after={1:'第一集打磨。'}
    const calls=[]
    let b
    const id=randomUUID()
    let stopped=false
    b=fixture(t,req=>{
      const data=textOf(req)
      if (!data) return '场景'
      const stage=req.messages[0].content.includes('独立审读人')?'audit':
        req.messages[0].content.includes('清单是建议')?'edit':'outline'
      calls.push({stage,request:req})
      if (stage==='outline') {
        if (!stopped) {
          stopped=true
          b.goals.execute({project:b.request.project,season:1,id,action:'stop'})
        }
        return JSON.stringify({items:[{episode:1,work:'收短解释。'}]})
      }
      if (stage==='edit') return JSON.stringify({edits:[{episode:1,before:originals[1],after:after[1]}]})
      return JSON.stringify({keep:true,reason:'改后成立。'})
    })
    seedLegacy(b)
    b.pages.delete(2)
    const confirmed=await confirmedOf(b)
    b.goals.execute({project:b.request.project,season:1,id,action:'start',onlyPolish:true,standalone:true,
      start:1,end:1,level:'light',prompt:'只打磨第一集。',confirmed})
    await b.goals.wait()
    let status=b.goals.execute({project:b.request.project,season:1,action:'polishStatus'})
    assert.equal(status.state,'paused')
    assert.equal(calls.length,1)
    assert.equal(status.usage.paid,30)
    assert.equal(b.pages.get(1).text,originals[1])
    b.goals.execute({project:b.request.project,season:1,id,action:'resume',version:status.version})
    await b.goals.wait()
    status=b.goals.execute({project:b.request.project,season:1,action:'polishStatus'})
    assert.equal(status.state,'done',status.message)
    assert.equal(calls.length,3)
    assert.equal(new Set(calls.map(call=>call.request.operation)).size,3)
    assert.equal(status.usage.paid,90)
    assert.equal(b.pages.get(1).text,after[1])
  })

  await t.test('途中作者手改，发布停住且保留手改',async t=>{
    const originals={1:'第一集原稿。'},after={1:'第一集打磨。'}
    const calls=[]
    let b
    b=fixture(t,req=>{
      const data=textOf(req)
      if (!data) return '场景'
      const stage=req.messages[0].content.includes('独立审读人')?'audit':
        req.messages[0].content.includes('清单是建议')?'edit':'outline'
      calls.push({stage,request:req})
      if (stage==='outline') return JSON.stringify({items:[{episode:1,work:'收短解释。'}]})
      if (stage==='edit') return JSON.stringify({edits:[{episode:1,before:originals[1],after:after[1]}]})
      if (stage==='audit') {
        put(b,1,epTarget(b.request.project,1),'作者在途中手改。',2)
        return JSON.stringify({keep:true,reason:'改后成立。'})
      }
      throw new Error('不应再请求模型')
    })
    seedLegacy(b)
    b.pages.delete(2)
    const confirmed=await confirmedOf(b)
    const id=randomUUID()
    b.goals.execute({project:b.request.project,season:1,id,action:'start',onlyPolish:true,standalone:true,
      start:1,end:1,level:'standard',prompt:'只打磨第一集。',confirmed})
    await b.goals.wait()
    const status=b.goals.execute({project:b.request.project,season:1,action:'polishStatus'})
    assert.equal(status.state,'paused')
    assert.match(status.message,/创作依据已有变化/)
    assert.equal(b.pages.get(1).text,'作者在途中手改。')
    assert.equal(b.pages.get(1).revision.number,2)
    assert.equal(calls.length,3)
    assert.equal(status.usage.paid,90)
    assert.equal(b.pages.get(1).receipt.operation===confirmed[0].operation,false)
  })
})
