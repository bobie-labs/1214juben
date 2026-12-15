import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from './goal-book.mjs'
import { openIndex } from '../../apps/desktop/agent/memory/index.mjs'
import { storyMemory } from '../../apps/desktop/agent/memory/service.mjs'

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
