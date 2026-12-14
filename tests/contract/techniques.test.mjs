import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { selectMethods } from '../../apps/research/knowledge/select.mjs'
import { methods } from '../../apps/research/knowledge/methods.mjs'

function example(t,market='CN') {
  const project=randomUUID()
  const base={project,season:2,part:2,revision:1,kind:'preview',prompt:'给我看一场戏。'}
  const journal=openJournal(':memory:')
  t.after(journal.close)
  const records=[...methods]
  const messages=[]
  const shelf=async({action,target})=>{
    assert.ok(['read','list'].includes(action))
    return {ok:true,value:action==='list'?[{id:project,title:'街角',market}]:
      {text:target.episode===2?'她画好最后一根线。':'',revision:{number:1},status:'saved'}}
  }
  const agent=studioAgent({shelf,journal,methods:args=>selectMethods(args,records),write:async(input,output)=>{
    messages.push(input.messages)
    output('橱窗里的灯亮了。')
    return {status:'written'}
  }})
  const ask=(extra={})=>agent.run({...base,operation:randomUUID(),...extra},()=>{})
  return {ask,records,messages,room:(input={})=>agent.room({...base,market,...input})}
}

test('研究只供这次试稿。读取不计费，传手法和边界，示例、用户夹带内容、来源描述不入稿',async t=>{
  const {ask,messages,room}=example(t)
  const card=room().techniques.find(m=>m.id==='K04')
  assert.ok(card.example && card.avoid && card.source)
  assert.equal(messages.length,0)
  const operation=randomUUID()
  const method={...card,technique:'假的卡片'}
  await ask({operation,method})
  const [{meta}]=room().turns
  assert.equal(meta.references[0].version,card.version)
  assert.equal(meta.references[0].title,card.title)
  assert.equal(meta.references[0].source,card.source)
  const wire=JSON.stringify(messages[0])
  assert.ok(wire.includes(card.technique) && wire.includes(card.avoid))
  assert.ok(!wire.includes(card.title))
  assert.ok(wire.includes(methods.find(m=>m.id===card.id).check))
  for (const text of [card.example,card.source,'假的卡片','聚宝仙盆','万妖图录传'])
    assert.equal(wire.includes(text),false)
  assert.equal(room({season:1}).turns.length,0)
  await ask({operation,method})
  await assert.rejects(ask({operation,method:{id:'K02',version:1}}),RangeError)
  assert.equal(messages.length,1)
  await ask({after:operation,kind:'compose'})
  assert.ok(!JSON.stringify(messages[1]).includes(card.technique))
})

test('北美逆向选择须由作者选用，试写不泄露示范，撤回后旧窗口也不能用',async t=>{
  const trial={market:'NA',task:'episode',query:'逆向选择'}
  assert.deepEqual(selectMethods(trial),[])
  assert.ok(!selectMethods({...trial,experiment:true,market:'CN'}).some(m=>m.id==='K05'))
  const {ask,room,messages,records}=example(t,'NA')
  const card=room().techniques.find(m=>m.id==='K05')
  assert.ok(card)
  assert.ok(selectMethods({...trial,experiment:true}).some(m=>m.id===card.id))
  const method={id:card.id,version:card.version}
  const operation=randomUUID()
  await ask({operation,method})
  const wire=JSON.stringify(messages[0])
  assert.ok(wire.includes(card.technique) && wire.includes(card.avoid))
  assert.ok(!wire.includes(card.example) && !wire.includes('GoodShort'))
  assert.equal(room().turns[0].meta.references[0].source,card.source)
  records.push({...records.find(m=>m.id===card.id),status:'withdrawn'})
  assert.ok(!room().techniques.some(m=>m.id===method.id))
  await assert.rejects(ask({after:operation,method}),RangeError)
  assert.equal(messages.length,1)
})

test('不信浏览器提供的市场，过时、跨区、替换、撤回和非试稿都不能带入模型',async t=>{
  const {ask,room,messages,records}=example(t,'NA')
  assert.ok(!room().techniques.some(m=>m.id==='K04'))
  const {id,version}=room().techniques.find(m=>m.id==='K03')
  const old={id,version}
  await assert.rejects(ask({market:'CN',method:{id:'K04',version:methods.find(m=>m.id==='K04').version}}),RangeError)
  await assert.rejects(ask({kind:'compose',method:old}),RangeError)
  await assert.rejects(ask({part:'characters',method:old}),RangeError)
  const next={...records.find(m=>m.id===id),version:version+1}
  records.push(next)
  await assert.rejects(ask({method:old}),RangeError)
  records.push({...next,status:'withdrawn'})
  await assert.rejects(ask({method:next}),RangeError)
  assert.equal(messages.length,0)
  assert.deepEqual(room().turns,[])
})

test('旧知情写法不能再开新稿，保存过的试稿按原版回看',async t=>{
  const {ask,room,messages,records}=example(t,'NA')
  const current=room().techniques.find(m=>m.id==='K02')
  assert.ok(current.version>=2)
  const prior={...current,version:1,technique:'旧版的观察角度',tasks:['episode'],markets:['NA'],status:'candidate'}
  records.splice(records.findIndex(m=>m.id===current.id),1,prior)
  const first=randomUUID()
  await ask({operation:first,method:prior})
  records.push(methods.find(m=>m.id===current.id))
  await assert.rejects(ask({after:first,method:prior}),RangeError)
  await ask({after:first,method:current})
  assert.equal(messages.length,2)
  const snapshot=room().turns.map(t=>t.meta.references[0])
  assert.deepEqual(snapshot.map(t=>t.technique),[prior.technique,current.technique])
  const stored=JSON.parse(messages[1][1].content.split('\n').at(-1))
  assert.equal(stored.optional[0].technique,current.technique)
  assert.ok(!JSON.stringify(messages[1]).includes(prior.technique))
})
