import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from './goal-book.mjs'
import { correct } from '../../apps/desktop/agent/goals/continuity.mjs'
import { finishStep } from '../../apps/desktop/agent/goals/polish.mjs'

const oldNote='妹妹一早已知道停运。'
const summary='妹妹从未听说停运。'
const conflict='妹妹一早已知道停运，伸在窗口的手僵住了。'
const fixed='妹妹从未听说停运，听见消息时怔住了。'
const fallbackWrong='妹妹头一次听说停运。'
const fallbackFixed='妹妹一早已知道停运，听见消息时并不意外。'
const edited='妹妹其实早已听说过停运。'
const accepted='{"conflict":true,"keep":true,"reason":"改后与当前设定一致。"}'
const docTarget=(project,season,document)=>season===undefined?{project,document}:{project,season,document}
const epTarget=(project,episode)=>({project,season:1,episode})

function put(b,key,target,text,number=1) {
  const page={status:'saved',text,revision:{number},receipt:{operation:randomUUID(),target}}
  b.pages.set(key,page)
  return page
}
const setDoc=(b,season,document,text,number=1)=>put(b,
  season===undefined?document:'s'+season+':'+document,
  docTarget(b.request.project,season,document),text,number)
const setEpisode=(b,episode,text,number=1)=>put(b,episode,epTarget(b.request.project,episode),text,number)
function seed(b,{summaryText=summary,noteText=oldNote}={}) {
  if (summaryText!==null) setDoc(b,1,'summary',summaryText)
  if (noteText!==null) setDoc(b,1,'inspiration',noteText)
  setDoc(b,undefined,'characters','妹妹怕黑，姐姐嘴硬。')
  setDoc(b,undefined,'world','末班车只在雨夜停运。')
  setDoc(b,1,'outline','第1集：妹妹听说停运。')
}
const payload=req=>JSON.parse(req.messages[1].content)
const hasText=(req,text)=>req.messages.some(m=>m.content.includes(text))

function checkSummary(req) {
  const data=payload(req), settings=data.设定
  assert.equal(hasText(req,oldNote),false)
  assert.match(settings.summary,/妹妹从未听说停运/)
  assert.equal(Object.hasOwn(settings,'inspiration'),false)
  assert.match(settings.characters,/妹妹怕黑，姐姐嘴硬/)
  assert.match(settings.world,/末班车只在雨夜停运/)
  assert.match(settings.outline,/第1集：妹妹听说停运/)
  return data
}
function checkNote(req) {
  const data=payload(req), settings=data.设定
  assert.ok(hasText(req,oldNote))
  assert.match(settings.inspiration,/妹妹一早已知道停运/)
  assert.equal(Object.hasOwn(settings,'summary'),false)
  return data
}
const revisionOf=(b,key)=>b.pages.get(key)?.revision ?? {number:0}
const legacyDependencies=b=>[
  ['s1:summary',docTarget(b.request.project,1,'summary')],
  ['s1:inspiration',docTarget(b.request.project,1,'inspiration')],
  ['characters',docTarget(b.request.project,undefined,'characters')],
  ['world',docTarget(b.request.project,undefined,'world')],
  ['s1:outline',docTarget(b.request.project,1,'outline')],
].map(([key,target])=>({target,revision:revisionOf(b,key)}))
async function legacyCase(t,run,{summaryText=summary,noteText=oldNote}={}) {
  const b=fixture(t,run)
  seed(b,{summaryText,noteText})
  const work=b.request.project, episode=setEpisode(b,1,conflict,1)
  const dependencies=legacyDependencies(b)
  const basis=(await b.shelf({action:'manuscripts',project:work})).value[0].operation
  return {b,work,episode,dependencies,basis}
}
const snapshotOf=(b,episode)=>({
  pages:legacyDependencies(b),
  list:[{episode:1,operation:episode.receipt.operation,selected:true}],
  count:1,
})
const sectionOf=(b,episode,after,operation,back)=>({
  inputs:[{target:epTarget(b.request.project,1),revision:episode.revision}],
  items:[{episode:1,work:'按当前设定改。'}],
  edits:[{episode:1,before:conflict,after}],
  audit:{keep:true,reason:'改后符合当前设定。'},
  changes:[{episode:1,text:after,operation,back}],
})
const repairRecord=(work,episode,dependencies,basis,edit)=>({dependencies,
  fixes:[{episode:1,original:episode.receipt.operation,source:summary,
    reason:'总结说妹妹从未听说停运。',edit}],notes:[],basis,commission:true})
const newEdit=(work,episode,text=fixed,operation=randomUUID())=>({
  target:epTarget(work,1),operation,base:episode.revision,replacement:{text},
})
const continuityPlan=(b,episode,phase='repair')=>({...b.request,prompt:'按总结核对。',
  written:[episode.receipt.operation],saved:1,phase,end:1,cursor:2,last:1,state:'running'})
const polishPlan=(b,phase='publish')=>({...b.request,id:randomUUID(),start:1,end:1,
  onlyPolish:true,level:'deep',phase,section:0,groups:1,total:1,finishedItems:phase==='publish'?1:0,
  written:null,state:'running',pending:phase==='outline'?{operation:'old-paid',returned:true}:null,
  prompt:'按当前设定打磨。'})
function directEnv(b,plan,rows) {
  const store={get:(_,key)=>rows.get(key),save:(_,patch,extra)=>{
    Object.assign(plan,patch)
    if (extra) rows.set(extra.key,extra.data)
  }}
  const read=async cmd=>{
    const result=await b.shelf(cmd)
    if (!result.ok) {
      if (result.value?.code==='stale_inputs')
        throw new RangeError('创作依据已有修改。已暂停，保留原稿。')
      const error=new Error(result.value?.message ?? '作品无法读回')
      error.code=result.value?.code
      throw error
    }
    return result.value
  }
  return {plan,store,read,credits:b.credits,memory:b.memory,signal:new AbortController().signal}
}
async function goalRun(t,run,{kind='continuity',seedOptions,episode}={}) {
  let b
  b=fixture(t,(req,n)=>run?.(req,n,b))
  seed(b,seedOptions)
  if (episode!==undefined) setEpisode(b,1,episode)
  const commits=[]
  b.options.beforeRevise=cmd=>{commits.push(cmd)}
  const ask=kind==='polish'
    ? {...b.request,id:randomUUID(),start:1,end:1,onlyPolish:true,level:'deep',prompt:'按当前设定打磨。'}
    : {...b.request,prompt:'续写一集。',end:1,continuity:true}
  b.goals.execute(ask)
  await b.goals.wait()
  return {b,status:b.status(),ask,commits}
}
const assertDone=status=>assert.equal(status.state,'done',status.message??status.concern)
function expectSaved(b,status,text,{revision=2,calls,paid=90}={}) {
  assertDone(status)
  assert.equal(b.pages.get(1).text,text)
  assert.equal(b.pages.get(1).revision.number,revision)
  if (calls!==undefined) assert.equal(b.calls.length,calls)
  if (paid!==undefined) assert.equal(status.usage.paid,paid)
}
function expectUnchanged(b,status,text,{revision=1,calls=2,paid=60}={}) {
  assert.equal(status.state,'done')
  assert.equal(status.corrections,undefined)
  assert.equal(b.pages.get(1).text,text)
  assert.equal(b.pages.get(1).revision.number,revision)
  assert.equal(b.calls.length,calls)
  assert.equal(status.usage.paid,paid)
}
function expectPaused(b,status,text,calls) {
  assert.equal(status.state,'paused')
  assert.ok(status.message)
  assert.equal(b.calls.length,calls)
  assert.equal(b.pages.get(1).text,text)
  assert.equal(b.pages.get(1).revision.number,1)
}
const expectOriginal=(b,revision=1)=>{
  assert.equal(b.pages.get(1).text,conflict)
  assert.equal(b.pages.get(1).revision.number,revision)
}

async function summaryReview(t,change) {
  return goalRun(t,(req,n,b)=>{
    if (n===1) {
      assert.ok(hasText(req,summary))
      assert.equal(hasText(req,oldNote),false)
      return conflict
    }
    checkSummary(req)
    if (n===2) return JSON.stringify({edits:[{change:'1-1',proof:'summary-1',
      reason:'总结说妹妹从未听说停运。',after:fixed}]})
    if (n===3) {
      if (change==='note') setDoc(b,1,'inspiration','妹妹其实知道内情。',2)
      if (change==='summary') setDoc(b,1,'summary',edited,2)
      return accepted
    }
    throw new Error('不应再请求模型 '+n)
  })
}
async function fallbackReview(t,appear=false) {
  return goalRun(t,(req,n,b)=>{
    assert.ok(hasText(req,oldNote))
    if (n===1) return fallbackWrong
    checkNote(req)
    if (n===2) return JSON.stringify({edits:[{change:'1-1',proof:'inspiration-1',
      reason:'手记说妹妹一早已知道停运。',after:fallbackFixed}]})
    if (n===3) {
      if (appear) setDoc(b,1,'summary',summary,1)
      return accepted
    }
    throw new Error('不应再请求模型 '+n)
  },{seedOptions:{summaryText:null}})
}
async function summaryPolish(t,change) {
  return goalRun(t,(req,n,b)=>{
    const data=payload(req)
    if (n===1) {
      checkSummary(req)
      if (change==='mid') setDoc(b,1,'summary',edited,2)
      return JSON.stringify({items:[{episode:1,work:'按当前总结改知情。'}]})
    }
    if (n===2) return JSON.stringify({edits:[{episode:1,before:conflict,after:fixed}]})
    if (n===3) {
      assert.equal(data.拟改[0].text,fixed)
      assert.equal(data.本次范围[0].text,conflict)
      if (change==='write') setDoc(b,1,'summary',edited,2)
      return JSON.stringify({keep:true,reason:'改稿符合当前总结。'})
    }
    throw new Error('不应再请求模型 '+n)
  },{kind:'polish',episode:conflict})
}
async function fallbackPolish(t,appear=false) {
  return goalRun(t,(req,n,b)=>{
    const data=payload(req)
    if (n===1) {
      checkNote(req)
      if (appear) setDoc(b,1,'summary',summary,1)
      return JSON.stringify({items:[{episode:1,work:'按手记把知情改对。'}]})
    }
    if (n===2) return JSON.stringify({edits:[{episode:1,before:fallbackWrong,after:fallbackFixed}]})
    if (n===3) {
      assert.equal(data.拟改[0].text,fallbackFixed)
      assert.equal(data.本次范围[0].text,fallbackWrong)
      return JSON.stringify({keep:true,reason:'改稿符合手记。'})
    }
    throw new Error('不应再请求模型 '+n)
  },{kind:'polish',seedOptions:{summaryText:null},episode:fallbackWrong})
}

test('J45-W15 总结生效时编剧、场记和复核只采用总结，冲突稿按总结落第2版，重放不增费',async t=>{
  const {b,status,ask,commits}=await summaryReview(t)
  expectSaved(b,status,fixed,{calls:3})
  assert.deepEqual(status.corrections,[{episode:1}])
  assert.equal(b.pages.get('s1:summary').text,summary)
  assert.equal(b.pages.get('s1:inspiration').text,oldNote)
  assert.equal(commits[0].dependencies.some(d=>d.target.document==='inspiration'),false)
  assert.ok(commits[0].dependencies.some(d=>d.target.document==='summary'&&d.revision.number===1))
  b.goals.execute(ask)
  assert.equal(b.calls.length,3)
  assert.equal(b.status().usage.paid,90)
  assert.equal(b.pages.get(1).revision.number,2)
})

test('J45-W15 总结生效时旧手记引用被拒，本来符合总结的原稿保留且不调用复核',async t=>{
  const {b,status}=await goalRun(t,(req,n)=>{
    if (n===1) {
      assert.ok(hasText(req,summary))
      assert.equal(hasText(req,oldNote),false)
      return fixed
    }
    if (n===2) {
      checkSummary(req)
      return JSON.stringify({edits:[{change:'1-1',proof:'inspiration-1',
        reason:'旧手记说妹妹早已知情。',after:'妹妹一早已知道停运，听见消息时并不意外。'}]})
    }
    throw new Error('不应再请求模型 '+n)
  })
  expectUnchanged(b,status,fixed)
})

test('J45-W15 总结生效时复核期间改手记不拦按总结修正',async t=>{
  const {b,status}=await summaryReview(t,'note')
  expectSaved(b,status,fixed,{calls:3})
  assert.deepEqual(status.corrections,[{episode:1}])
  assert.equal(b.pages.get('s1:inspiration').text,'妹妹其实知道内情。')
  assert.equal(b.pages.get('s1:inspiration').revision.number,2)
})

test('J45-W15 无总结回退手记可独立修稿，缺席总结进入依据',async t=>{
  const {b,status,commits}=await fallbackReview(t)
  expectSaved(b,status,fallbackFixed,{calls:3})
  assert.deepEqual(status.corrections,[{episode:1}])
  assert.equal(b.pages.get('s1:inspiration').text,oldNote)
  assert.equal(b.pages.has('s1:summary'),false)
  const docs=commits[0].dependencies.filter(d=>d.target.document)
  assert.equal(docs.find(d=>d.target.document==='summary')?.revision.number,0)
  assert.equal(docs.find(d=>d.target.document==='inspiration')?.revision.number,1)
})

test('J45-W15 复审途中新增或手改总结，旧提议不覆盖原稿也不追加请求',async t=>{
  await t.test('无总结时出现总结',async t=>{
    const {b,status}=await fallbackReview(t,true)
    expectUnchanged(b,status,fallbackWrong,{calls:3,paid:90})
    assert.equal(b.pages.get('s1:summary').text,summary)
    assert.equal(b.pages.get('s1:summary').revision.number,1)
  })
  await t.test('已有总结被手改',async t=>{
    const {b,status}=await summaryReview(t,'summary')
    expectUnchanged(b,status,conflict,{calls:3,paid:90})
    assert.equal(b.pages.get('s1:summary').text,edited)
    assert.equal(b.pages.get('s1:summary').revision.number,2)
  })
})

test('J45-W15 打磨三步只采用当前总结，落稿后可恢复历史，重放不增费',async t=>{
  const {b,status,ask,commits}=await summaryPolish(t)
  expectSaved(b,status,fixed,{calls:3})
  assert.equal(status.phase,'complete')
  assert.deepEqual(status.modified,[1])
  assert.equal(b.pages.get('s1:inspiration').text,oldNote)
  assert.equal(commits[0].dependencies.some(d=>d.target.document==='inspiration'),false)
  assert.ok(commits[0].dependencies.some(d=>d.target.document==='summary'&&d.revision.number===1))
  b.goals.execute(ask)
  assert.equal(b.calls.length,3)
  assert.equal(b.status().usage.paid,90)
  b.goals.execute({...b.status(),action:'restore'})
  await b.goals.wait()
  const restored=b.status()
  expectSaved(b,restored,conflict,{revision:3,calls:3})
  assert.equal(restored.phase,'restored')
  assert.equal(b.pages.get('s1:inspiration').text,oldNote)
})

test('J45-W15 无总结打磨回退手记，三步材料一致且缺席总结进入依据',async t=>{
  const {b,status,commits}=await fallbackPolish(t)
  expectSaved(b,status,fallbackFixed,{calls:3})
  assert.deepEqual(status.modified,[1])
  assert.equal(b.pages.get('s1:inspiration').text,oldNote)
  assert.equal(b.pages.has('s1:summary'),false)
  const docs=commits[0].dependencies.filter(d=>d.target.document)
  assert.equal(docs.find(d=>d.target.document==='summary')?.revision.number,0)
  assert.equal(docs.find(d=>d.target.document==='inspiration')?.revision.number,1)
})

test('J45-W15 打磨途中新增或手改总结，旧依据不能越步或覆盖',async t=>{
  await t.test('中途新增总结',async t=>{
    const {b,status}=await fallbackPolish(t,true)
    expectPaused(b,status,fallbackWrong,1)
    assert.equal(b.pages.get('s1:summary').text,summary)
    assert.equal(b.pages.get('s1:summary').revision.number,1)
  })
  await t.test('中途手改总结',async t=>{
    const {b,status}=await summaryPolish(t,'mid')
    expectPaused(b,status,conflict,1)
    assert.equal(b.pages.get('s1:summary').text,edited)
    assert.equal(b.pages.get('s1:summary').revision.number,2)
  })
  await t.test('写入前手改总结',async t=>{
    const {b,status}=await summaryPolish(t,'write')
    expectPaused(b,status,conflict,3)
    assert.equal(b.pages.get('s1:summary').text,edited)
    assert.equal(b.pages.get('s1:summary').revision.number,2)
  })
})

test('J45-W15 旧双来源在途记录未写入时保留原稿且不重发',async t=>{
  await t.test('场记 judge 与 repair',async t=>{
    for (const phase of ['judge','repair']) await t.test(phase,async t=>{
      const {b,work,episode,dependencies,basis}=await legacyCase(t,()=>{
        throw new Error('不应请求模型')
      })
      const record=phase==='judge'
        ? {dependencies,edits:[{episode:1,before:conflict,after:fixed,source:summary,
            reason:'总结说妹妹从未听说停运。'}],notes:[],basis,commission:true}
        : repairRecord(work,episode,dependencies,basis,newEdit(work,episode))
      const plan=continuityPlan(b,episode,phase)
      await correct(directEnv(b,plan,new Map([['continuity/1',record]])))
      assert.equal(plan.state,'done')
      assert.equal(plan.corrections,undefined)
      expectOriginal(b)
      assert.equal(b.calls.length,0)
    })
  })
  await t.test('打磨待列清单与待落稿',async t=>{
    for (const phase of ['outline','publish']) await t.test(phase,async t=>{
      const {b,episode}=await legacyCase(t,()=>{throw new Error('不应请求模型')})
      const rows=new Map([['snapshot',snapshotOf(b,episode)]])
      const plan=polishPlan(b,phase)
      if (phase==='outline')
        rows.set('receipt/old-paid',{reply:JSON.stringify({items:[{episode:1,work:'按旧手记改。'}]})})
      else rows.set('section/0',sectionOf(b,episode,fixed,randomUUID(),randomUUID()))
      await assert.rejects(()=>finishStep(directEnv(b,plan,rows)),RangeError)
      assert.equal(plan.phase,phase)
      expectOriginal(b)
      assert.equal(b.calls.length,0)
    })
  })
  await t.test('缺失操作或回执不覆写，真实读取失败上抛',async t=>{
    const {b,work,episode,dependencies,basis}=await legacyCase(t,()=>{
      throw new Error('不应请求模型')
    })
    const brokenFix=repairRecord(work,episode,dependencies,basis,
      {...newEdit(work,episode),operation:undefined})
    const missingPlan=continuityPlan(b,episode)
    await correct(directEnv(b,missingPlan,new Map([['continuity/1',brokenFix]])))
    assert.equal(missingPlan.state,'done')
    expectOriginal(b)
    const proposal=randomUUID()
    const rows=new Map([['snapshot',snapshotOf(b,episode)],
      ['section/0',sectionOf(b,episode,fixed,proposal,randomUUID())]])
    const shelf=b.shelf
    b.shelf=async cmd=>cmd.action==='lookup'
      ? {ok:true,value:{status:'saved',revision:{number:2},text:fixed}} : shelf(cmd)
    const publishPlan=polishPlan(b)
    await assert.rejects(()=>finishStep(directEnv(b,publishPlan,rows)),RangeError)
    expectOriginal(b)
    b.shelf=async cmd=>cmd.action==='lookup'
      ? {ok:false,value:{code:'integrity',message:'读取坏了'}} : shelf(cmd)
    const failedPlan=continuityPlan(b,episode)
    await assert.rejects(()=>correct(directEnv(b,failedPlan,new Map([['continuity/1',
      repairRecord(work,episode,dependencies,basis,newEdit(work,episode))]]))),
    error=>error?.code==='integrity')
    const failedPublish=polishPlan(b)
    await assert.rejects(()=>finishStep(directEnv(b,failedPublish,rows)),
      error=>error?.code==='integrity')
    expectOriginal(b)
    assert.equal(b.calls.length,0)
  })
})

test('J45-W15 旧单来源记录不被误拦，可继续按总结修稿和落稿',async t=>{
  for (const phase of ['judge','repair','publish']) await t.test(phase,async t=>{
    const {b,work,episode,dependencies,basis}=await legacyCase(t,
      phase==='judge'?()=>accepted:()=>{throw new Error('不应请求模型')},{noteText:null})
    let plan,rows
    if (phase==='publish') {
      plan=polishPlan(b)
      rows=new Map([['snapshot',snapshotOf(b,episode)],
        ['section/0',sectionOf(b,episode,fixed,randomUUID(),randomUUID())]])
      await finishStep(directEnv(b,plan,rows))
    } else if (phase==='repair') {
      plan=continuityPlan(b,episode)
      rows=new Map([['continuity/1',repairRecord(work,episode,dependencies,basis,newEdit(work,episode))]])
      await correct(directEnv(b,plan,rows))
    } else {
      plan=continuityPlan(b,episode,'judge')
      rows=new Map([['continuity/1',{
        dependencies:[...dependencies,{target:epTarget(work,1),revision:episode.revision}],
        edits:[{episode:1,before:conflict,after:fixed,source:summary,
          reason:'总结说妹妹从未听说停运。'}],notes:[],basis,commission:true}]])
      const env=directEnv(b,plan,rows)
      await correct(env)
      assert.equal(plan.phase,'repair')
      assert.equal(plan.state,'running')
      expectOriginal(b)
      assert.equal(b.calls.length,1)
      await correct(env)
    }
    assert.equal(plan.state,'done')
    assert.equal(plan.corrections?.length ?? plan.modified?.length,1)
    assert.equal(b.pages.get(1).text,fixed)
    assert.equal(b.pages.get(1).revision.number,2)
    assert.equal(b.pages.has('s1:inspiration'),false)
    assert.equal(b.calls.length,phase==='judge'?1:0)
  })
})

test('J45-W15 旧双来源已实际保存仅丢回执时按操作号收尾，恢复历史仍可用',async t=>{
  await t.test('场记 repair 补齐纠偏记录',async t=>{
    const {b,work,episode,dependencies,basis}=await legacyCase(t,()=>{
      throw new Error('不应请求模型')
    })
    const edit=newEdit(work,episode)
    b.options.lost=true
    const saved=await b.shelf({action:'revise',project:work,edits:[edit],dependencies,basis})
    assert.equal(saved.ok,false)
    assert.equal(b.pages.get(1).revision.number,2)
    const plan=continuityPlan(b,episode)
    await correct(directEnv(b,plan,new Map([['continuity/1',
      repairRecord(work,episode,dependencies,basis,edit)]])))
    assert.equal(plan.state,'done')
    assert.equal(plan.corrections.length,1)
    assert.equal(plan.corrections[0].revised,edit.operation)
    assert.equal(b.pages.get(1).text,fixed)
    assert.equal(b.pages.get(1).revision.number,2)
    assert.equal(b.calls.length,0)
  })
  await t.test('打磨 publish 按原操作收尾，恢复历史仍可用',async t=>{
    const {b,work,episode}=await legacyCase(t,()=>{throw new Error('不应请求模型')})
    const proposal=randomUUID(),back=randomUUID()
    const snapshot=snapshotOf(b,episode), section=sectionOf(b,episode,fixed,proposal,back)
    b.options.lost=true
    const saved=await b.shelf({action:'revise',project:work,
      edits:[newEdit(work,episode,fixed,proposal)],dependencies:[...snapshot.pages,...section.inputs]})
    assert.equal(saved.ok,false)
    assert.equal(b.pages.get(1).revision.number,2)
    const plan=polishPlan(b), rows=new Map([['snapshot',snapshot],['section/0',section]])
    await finishStep(directEnv(b,plan,rows))
    assert.equal(plan.state,'done')
    assert.equal(plan.phase,'complete')
    assert.deepEqual(plan.modified,[1])
    assert.equal(b.pages.get(1).text,fixed)
    assert.equal(b.pages.get(1).revision.number,2)
    assert.equal(b.calls.length,0)
    plan.state='running'
    plan.phase='restoring'
    await finishStep(directEnv(b,plan,rows))
    assert.equal(plan.state,'done')
    assert.equal(plan.phase,'restored')
    expectOriginal(b,3)
    assert.equal(b.calls.length,0)
  })
})
