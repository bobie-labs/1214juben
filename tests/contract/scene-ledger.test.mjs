import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from './goal-book.mjs'
import { openIndex } from '../../apps/desktop/agent/memory/index.mjs'
import { storyMemory } from '../../apps/desktop/agent/memory/service.mjs'
import { correct } from '../../apps/desktop/agent/goals/continuity.mjs'

const coin='她把缺口的铜钱缝进夹袄里。'
const alias='半枚渡资'
const note=(episode,proof,about=alias)=>({episode,recap:'她没交出铜钱。',
  facts:[{about,proof,knowledge:'铜钱还在她的夹袄里，没交出去。'}]})
function withMemory(t,run) {
  const b=fixture(t,run)
  const index=openIndex(':memory:',b.shelf)
  t.after(index.close)
  Object.assign(b.memory,storyMemory(index,b.credits.write))
  b.request.continuity=true
  return b
}

test('连写不另开请求。第 150 集从场记别称追到第 30 集原句，改稿后旧别称失效',async t=>{
  const b=withMemory(t,(_,i)=>['山道。','清晨。\n'+coin,'告别。',JSON.stringify({edits:[],notes:[
    note(29,'30-2','串集'),note(30,'【30-2】'),note(31,'31-9','杜撰'),
  ]})][i-1])
  const {request,goals,memory,pages}=b
  const {project}=request
  Object.assign(request,{start:29,end:31})
  goals.execute(request)
  await goals.wait()
  assert.equal(b.status().state,'done')
  assert.equal(b.calls.length,4)
  assert.equal(b.status().usage.paid,120)
  for(let n=1;n<150;n++) {
    if (pages.has(n)) continue
    pages.set(n,{status:'saved',text:'今日渡口放晴。',revision:{number:1},
      receipt:{operation:randomUUID(),target:{project,season:1,episode:n}}})
  }
  const query={project,query:alias}
  const {hits,organized}=await memory.lookup(query)
  assert.equal(organized,1)
  assert.equal(hits.length,1)
  assert.deepEqual([hits[0].episode,hits[0].line,hits[0].text,hits[0].exact,hits[0].via],[30,2,coin,false,alias])
  const read=()=>memory.context({project,season:1,episode:150,prompt:'接着写半枚渡资的去向',recent:''})
  const result=await read()
  assert.equal(result.memory.sources[0].text,coin)
  assert.ok(result.dependencies.some(r=>r.target.episode===30 && r.revision.number===1))
  assert.equal((await memory.context({project,season:1,episode:28,prompt:alias,recent:''})).memory.sources.length,0)
  const later=pages.get(149)
  pages.set(149,{...later,text:'她说出了半枚渡资的来历。',receipt:{...later.receipt,operation:randomUUID()}})
  assert.deepEqual((await memory.lookup(query)).hits.map(hit=>[hit.episode,hit.exact]),[[149,true],[30,false]])
  const p=pages.get(30)
  pages.set(30,{...p,text:'她当场交了过路钱。',revision:{number:2},receipt:{...p.receipt,operation:randomUUID()}})
  assert.deepEqual((await memory.lookup(query)).hits.map(hit=>hit.episode),[149])
  assert.ok(!JSON.stringify(await read()).includes('夹袄'))
})

test('同次纠偏只收仍在原版的场记，停在复核前再继续也不会重复记账',async t=>{
  const scan={notes:[note(2,'2-1','旧票'),note(3,'3-1')],edits:[
    {change:'2-1',proof:'3-1',after:'她没有交出铜钱。',reason:'第三场仍在手里。'},
  ]}
  const b=withMemory(t,(_,n)=>{
    if(n===4) b.goals.execute({...b.request,action:'stop'})
    return ['天亮。','她交出铜钱。',coin,JSON.stringify(scan),
      '{"keep":true,"conflict":true,"reason":"铜钱没离手。"}'][n-1]
  })
  b.goals.execute(b.request)
  await b.goals.wait()
  assert.equal(b.status().phase,'judge')
  b.goals.execute({...b.status(),action:'resume'})
  await b.goals.wait()
  assert.equal(b.status().state,'done')
  assert.equal(b.calls.length,5)
  assert.equal(b.pages.get(2).text,'她没有交出铜钱。')
  const found=await b.memory.lookup({project:b.request.project})
  assert.equal(found.organized,1)
  assert.equal(found.hits.find(h=>h.episode===2).note,null)
  assert.equal(found.hits.find(h=>h.episode===3).note.facts[0].quote,coin)
})

test('一集里原句重复或署名为空时不乱报行号，不挡其余集入账',async t=>{
  const data={edits:[],notes:[note(1,'1-2'),note(2,'2-1',' '),note(3,'3-1','铜钱')]}
  const b=withMemory(t,(_,n)=>[coin+'\n'+coin,'她想起了从前。','夹袄露出铜钱。',JSON.stringify(data)][n-1])
  b.goals.execute(b.request)
  await b.goals.wait()
  const {hits,organized,work}=await b.memory.lookup({project:b.request.project})
  assert.equal(b.status().state,'done')
  assert.equal(organized,1)
  assert.equal(hits[0].note.facts[0].line,1)
  assert.deepEqual(work.map(p=>p.episode),[1,2])
})

test('正文不说破暗号，场记能以委托里的原称回查。模型臆造的别名不作索引',async t=>{
  const quote='她把邮票贴在窗框上。'
  const notes=[{episode:2,recap:'林晓趁妹妹睡着藏好邮票。',facts:[
    {about:'妹妹',knowledge:'她没有看见藏信物。',proof:'2-1'},
    {about:'缺角邮票',alias:'白月牙',knowledge:'留在窗框上。',proof:'2-2'},
    {about:'木条',alias:'天河',knowledge:'在窗框上。',proof:'2-2'},
  ]}]
  const b=withMemory(t,(_,n)=>['天色已晚。','妹妹睡着了。\n'+quote,'客人来了。',JSON.stringify({edits:[],notes})][n-1])
  b.request.prompt='邮票的暗号叫白月牙，不在正文说破。'
  b.goals.execute(b.request)
  await b.goals.wait()
  const lookup=query=>b.memory.lookup({project:b.request.project,query})
  const result=await lookup('白月牙')
  assert.equal(result.organized,1)
  assert.deepEqual(result.hits.map(h=>[h.episode,h.line,h.via,h.text]),[[2,2,'白月牙',quote]])
  assert.equal((await lookup('天河')).hits.length,0)
  assert.ok(!JSON.stringify(result.hits).includes('天河'))
  assert.ok(!b.pages.get(2).text.includes('白月牙'))
})

test('J107 场记回执把索引接在已闭合对象后时整包不写稿，重放也不追加请求',async t=>{
  const original='她把缺口的铜钱缝进夹袄里。'
  const revised='她把铜钱藏进夹袄里。'
  const malformed=JSON.stringify({核对:[],场记:[],edits:[
    {change:'1-1',proof:'委托-1',reason:'铜钱还在她身上。',after:revised},
  ]})+',"notes":[{"episode":1,"recap":"她藏好铜钱。","facts":[{"about":"铜钱","alias":"半枚渡资",'+
    '"knowledge":"铜钱在她身上。","proof":"1-1"}]}]'
  let scan
  const b=withMemory(t,(req,n)=>{
    if(n===1) return original
    if(n===2){scan=JSON.parse(req.messages[1].content);return malformed}
    throw new Error('不应再请求模型 '+n)
  })
  const request={...b.request,prompt:'铜钱还在她身上，别名叫半枚渡资。',end:1}
  b.goals.execute(request)
  await b.goals.wait()
  assert.deepEqual(scan.新写集号,[1])
  const status=await b.status()
  assert.equal(status.state,'done')
  assert.match(status.concern,/保留原稿/)
  assert.equal(status.corrections,undefined)
  assert.equal(b.pages.get(1).text,original)
  assert.equal(b.pages.get(1).revision.number,1)
  assert.equal(b.calls.length,2)
  assert.equal(status.usage.paid,60)
  const {hits,organized}=await b.memory.lookup({project:b.request.project})
  assert.equal(organized,0)
  assert.ok(!hits.some(hit=>hit.note))
  await b.goals.execute(request)
  assert.equal(b.calls.length,2)
  assert.equal((await b.status()).usage.paid,60)
})

const plaque={text:'门前铁牌刻着同仁里三个字。',recap:'门前铁牌刻着同仁里，别称听雨轩。',
  knowledge:'门前铁牌实际刻着同仁里，听雨轩只是作者给的别称。'}
const assertPlaque=hit=>{
  assert.equal(hit.note.recap,plaque.recap)
  assert.deepEqual(hit.note.facts.map(f=>[f.alias,f.quote,f.knowledge]),[['听雨轩',plaque.text,plaque.knowledge]])
}

test('J45-U15 复核否决、缺字段或坏回执只撤下拟改集的场记，保留原稿与无关集别称',async t=>{
  const prompt='门牌叫听雨轩。散场时蓝伞一直在她手里。'
  const original='散场后，她把蓝伞放在剧院门厅。'
  const scan={edits:[{change:'1-1',proof:'委托-2',reason:'原句把伞留在门厅。',after:'散场后，她手里举着蓝伞。'}],
    notes:[
      {episode:1,recap:'她把蓝伞留在剧院门厅。',facts:[{about:'蓝伞',knowledge:'蓝伞留在剧院门厅，没有带走。',proof:'1-1'}]},
      {episode:2,recap:plaque.recap,facts:[{about:'门牌',alias:'听雨轩',knowledge:plaque.knowledge,proof:'2-1'}]},
    ]}
  const replies=[
    ['复核认为原稿成立','{"conflict":false,"keep":true,"reason":"原稿本来成立。"}'],
    ['复核只反对改法','{"conflict":true,"keep":false,"reason":"改法会重复动作。"}'],
    ['复核缺字段','{"conflict":true,"reason":"没有 keep。"}'],
    ['复核回执坏了','{"conflict":true,"keep":true'],
  ]
  for (const [label,verdict] of replies) await t.test(label,async t=>{
    const b=withMemory(t,(req,n)=>{
      if(n===1)return original
      if(n===2)return plaque.text
      if(n===3)return JSON.stringify(scan)
      if(n===4)return verdict
      throw new Error('不应再请求模型 '+n)
    })
    b.request.prompt=prompt
    b.request.end=2
    b.goals.execute(b.request)
    await b.goals.wait()
    assert.equal(b.status().state,'done')
    assert.ok(b.status().concern)
    assert.equal(b.pages.get(1).text,original)
    assert.equal(b.pages.get(1).revision.number,1)
    assert.equal(b.pages.get(2).text,plaque.text)
    const found=await b.memory.lookup({project:b.request.project})
    assert.equal(found.organized,1,label)
    assert.equal(found.hits.find(h=>h.episode===1).note,null,label)
    assert.equal(found.hits.find(h=>h.episode===1).text,original)
    assertPlaque(found.hits.find(h=>h.episode===2))
    assert.deepEqual(found.work.map(p=>p.episode),[1])
    const byAlias=await b.memory.lookup({project:b.request.project,query:'听雨轩'})
    assert.deepEqual(byAlias.hits.map(h=>[h.episode,h.via]),[[2,'听雨轩']])
    const future=await b.memory.context({project:b.request.project,season:1,episode:5,prompt:'剧院',recent:''})
    assert.equal(future.memory.sources.find(s=>s.episode===1)?.facts,undefined)
    assert.ok(!JSON.stringify(future).includes('蓝伞留在剧院门厅，没有带走'))
    assert.equal(b.calls.length,4)
    assert.equal(b.status().usage.paid,120)
    await b.goals.execute(b.request)
    assert.equal(b.calls.length,4)
    assert.equal(b.status().usage.paid,120)
  })
})

test('J45-U15 复核通过后前季终场已改，过期提案不入账拟改集场记，原稿和别称仍保留',async t=>{
  const prompt='续写两集，门牌别称是听雨轩。'
  const finale='剧场熄灯后，阿青把蓝伞留在门厅。第二天清晨，门房把灯熄灭。'
  const original='第二天开场前，阿青举着蓝伞走进剧院。'
  const rewrite='剧场熄灯后，阿青把蓝伞带回了家。第二天清晨，门房把灯熄灭。'
  const scan={edits:[{change:'1-1',proof:'1-200-2',reason:'上一季终场蓝伞还在门厅。',after:'第二天开场前，阿青空着手走进剧院。'}],
    notes:[
      {episode:1,recap:'阿青把蓝伞带进剧院。',facts:[{about:'蓝伞',knowledge:'阿青把蓝伞带进剧院后台。',proof:'1-1'}]},
      {episode:2,recap:plaque.recap,facts:[{about:'门牌',alias:'听雨轩',knowledge:plaque.knowledge,proof:'2-1'}]},
    ]}
  const b=withMemory(t,(req,n)=>{
    if(n===1)return original
    if(n===2)return plaque.text
    if(n===3)return JSON.stringify(scan)
    if(n===4)return '{"conflict":true,"keep":true,"reason":"上一季终场蓝伞还在门厅。"}'
    throw new Error('不应再请求模型 '+n)
  })
  const project=b.request.project
  const target=(season,episode)=>({project,season,episode})
  b.pages.set(200,{text:finale,status:'saved',revision:{number:1},receipt:{operation:randomUUID(),target:target(1,200)}})
  b.options.beforeRevise=cmd=>{
    if(!cmd.edits.some(edit=>edit.target.season===2&&edit.target.episode===1))return
    const page=b.pages.get(200)
    b.pages.set(200,{...page,text:rewrite,revision:{number:2},receipt:{...page.receipt,operation:randomUUID()}})
  }
  const ask={...b.request,season:2,start:1,end:2,prompt,continuity:true}
  const status=()=>b.goals.execute({...ask,action:'status'})
  b.goals.execute(ask)
  await b.goals.wait()
  assert.equal((await status()).state,'done')
  assert.match((await status()).concern,/新修改/)
  assert.equal(b.pages.get(200).text,rewrite)
  assert.equal(b.pages.get('2:1').text,original)
  assert.equal(b.pages.get('2:1').revision.number,1)
  assert.equal(b.pages.get('2:2').text,plaque.text)
  const found=await b.memory.lookup({project})
  assert.equal(found.organized,1)
  assert.equal(found.hits.find(h=>h.season===2&&h.episode===1).note,null)
  assert.equal(found.hits.find(h=>h.season===2&&h.episode===1).text,original)
  assertPlaque(found.hits.find(h=>h.season===2&&h.episode===2))
  const byAlias=await b.memory.lookup({project,query:'听雨轩'})
  assert.deepEqual(byAlias.hits.map(h=>[h.season,h.episode,h.via]),[[2,2,'听雨轩']])
  const future=await b.memory.context({project,season:2,episode:5,prompt:'剧院',recent:''})
  assert.equal(future.memory.sources.find(s=>s.season===2&&s.episode===1)?.facts,undefined)
  assert.ok(!JSON.stringify(future).includes('阿青把蓝伞带进剧院后台'))
  assert.equal(b.calls.length,4)
  assert.equal((await status()).usage.paid,120)
  b.goals.execute(ask)
  assert.equal(b.calls.length,4)
  assert.equal((await status()).usage.paid,120)
})

test('J45-U15 旧在途复核和修复记录都安全结束，只留无关集场记',async t=>{
  for (const phase of ['judge','repair']) await t.test(phase,async t=>{
    const prompt='门牌叫听雨轩。'
    const original='散场后，她把蓝伞放在剧院门厅。'
    const fixed='散场后，她空着手走出门厅。'
    const b=withMemory(t,()=>{throw new Error('不应请求模型')})
    const project=b.request.project
    const op1=randomUUID(),op2=randomUUID()
    b.pages.set(1,{text:original,status:'saved',revision:{number:1},receipt:{operation:op1,target:{project,season:1,episode:1}}})
    b.pages.set(2,{text:plaque.text,status:'saved',revision:{number:1},receipt:{operation:op2,target:{project,season:1,episode:2}}})
    const notes=[
      {operation:op1,recap:'阿青把蓝伞留在剧院门厅。',facts:[{about:'蓝伞',knowledge:'蓝伞留在剧院门厅。',quote:original}]},
      {operation:op2,recap:plaque.recap,facts:[{about:'门牌',alias:'听雨轩',knowledge:plaque.knowledge,quote:plaque.text}]},
    ]
    const fix={episode:1,original:op1,source:'作者要求。',reason:'不再举伞。',
      edit:{target:{project,season:1,episode:1},operation:randomUUID(),base:{number:1},replacement:{text:fixed}}}
    const record=phase==='judge'
      ? {dependencies:[],edits:[{episode:1,before:original,after:fixed,source:'作者要求。',reason:'不再举伞。'}],notes}
      : {dependencies:[],fixes:[fix],notes}
    const plan={...b.request,prompt,written:[op1,op2],saved:2,phase,end:2,cursor:3,last:2,state:'running'}
    const rows=new Map([['continuity/2',record]])
    const store={get:(_,key)=>rows.get(key),save:(_p,patch,extra)=>{
      Object.assign(plan,patch)
      if(extra)rows.set(extra.key,extra.data)
    }}
    const env={plan,store,credits:b.credits,memory:b.memory,read:async cmd=>{
      const result=await b.shelf(cmd)
      if(!result.ok) throw new Error(result.value.message)
      return result.value
    },signal:new AbortController().signal}
    await correct(env)
    assert.equal(plan.state,'done')
    assert.match(plan.concern,/保留原稿/)
    assert.equal(b.pages.get(1).text,original)
    assert.equal(b.pages.get(1).receipt.operation,op1)
    const found=await b.memory.lookup({project})
    assert.equal(found.organized,1)
    assert.equal(found.hits.find(h=>h.episode===1).note,null)
    assertPlaque(found.hits.find(h=>h.episode===2))
    assert.equal(b.calls.length,0)
  })
})
