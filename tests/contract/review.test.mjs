import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { compareReview, inspectScene, pairsFor } from '../../apps/desktop/agent/review.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'

const current = '今天清晨。父亲走到车库，递给妹妹一张旧票。姐姐抬头。'
const source = '父亲三年前已去世。'
const fix = {before:'父亲走到车库，递给妹妹一张旧票。',after:'妹妹从父亲的旧外套里摸出一张票。',
  reason:'现在的父亲不能亲自递票。',source}
const context = {current,season:2,part:17,material:[{name:'summary',text:source}],
  memory:{sources:[{season:1,episode:30,text:'妹妹把票夹回书里。',facts:[{quote:'姐姐没有看见。'}]}]}}

test('S4 相邻镜头同时给出上集最后、本集首次和末次出场。交接已解释也只提供原文',()=>{
  const previous='田婶拿回小茶缸。田婶把小茶缸留在车上。'
  const current='小茶缸已经摆在桌上。有人指着小茶缸。'
  assert.deepEqual(pairsFor(current,previous),[{上次:'田婶把小茶缸留在车上。',现在:'小茶缸已经摆在桌上。',本集最后:'有人指着小茶缸。'}])
  const other=Array.from({length:12},(_,i)=>'证物'+i+'号。').join('')
  const [hit]=pairsFor(current+other+'他收起了小茶缸。',previous+other)
  assert.equal(hit.本集最后,'他收起了小茶缸。')
  const result=compareReview(JSON.stringify({场记:[],edits:[fix]}),context)
  assert.equal(result.edits[0].source,source)
})

test('S4 复核引用可以追到跨季原文，伪造引用、重复与重叠建议不产生可采用稿',()=>{
  const apply = (...edits)=>compareReview(JSON.stringify(edits),context)
  assert.equal(apply(fix).draft,'今天清晨。妹妹从父亲的旧外套里摸出一张票。姐姐抬头。')
  assert.equal(apply({...fix,source:'姐姐没有看见。'}).edits[0].season,1)
  assert.equal(apply().draft,current)
  assert.throws(()=>apply({...fix,source:'妹妹昨天来过。'}))
  assert.throws(()=>apply({...fix,before:'。'}))
  assert.throws(()=>apply(fix,{...fix,before:'妹妹一张旧票。'}))
  assert.throws(()=>apply({...fix,before:'没写过的台词。'}))
  assert.throws(()=>apply({...fix,after:''}))
})

test('S4 回忆场景无建议不退稿。截断、JSON 损坏或缺证据不伪装成无问题',async()=>{
  const sample = {...context,current:'四年前的清晨。父亲走到车库，递给妹妹一张旧票。'}
  const results=[]
  async function attempt(text,status='written') {
    return inspectScene(async (input,send)=>{
      assert.equal(input.slot,'backup')
      assert.match(input.messages[1].content,/四年前的清晨/)
      send(text)
      return {status,usage:{input:15,output:10}}
    },{slot:'backup'},sample,'检查父亲的出场',v=>results.push(v))
  }
  assert.deepEqual((await attempt('[]')).edits,[])
  assert.equal((await attempt('[{')).status,'unverified')
  assert.equal((await attempt('[]','truncated')).status,'truncated')
  assert.equal((await attempt('[{}]')).status,'unverified')
  assert.deepEqual(results,[])
})

test('S4 独立请求看当前稿和出处，不把讨论当证据，不自动采用，旧基准建议不能改稿',async t=>{
  const journal = openJournal(':memory:')
  t.after(journal.close)
  const key={project:randomUUID(),season:2,part:17,revision:1}
  const query = { ...key,kind:'review',reviewRoute:'backup',operation:randomUUID(),prompt:'请看现在这场。' }
  const log=[]
  const saves=[]
  const agent = studioAgent({journal,write:async (r,send)=>{
    log.push(r)
    if (r.slot==='backup') send(JSON.stringify([fix]))
    else send('去码头？')
    return {status:'written',reported:'judge',usage:{input:25,output:30}}
  },shelf:async cmd=>{
    if (cmd.action==='list') return {ok:true,value:[{id:key.project,market:'CN',title:'末班车'}]}
    if (cmd.action==='save') {saves.push(cmd);return {ok:false,value:{code:'stale_inputs'}}}
    const text = cmd.target.document==='summary' ? source : cmd.target.episode===17 ? current : ''
    return {ok:true,value:{text,revision:{number:text ? 1 : 0}}}
  }})
  query.after=randomUUID()
  await agent.run({...key,kind:'discuss',operation:query.after,prompt:'要不去码头？'},()=>{})
  const events=[]
  await agent.run(query,e=>events.push(e))
  await agent.run(query,()=>{})
  assert.equal(log.length,2)
  assert.equal(log[1].slot,'backup')
  assert.doesNotMatch(JSON.stringify(log[1].messages),/码头/)
  assert.equal(saves.length,0)
  const turn = agent.room(key).turns.at(-1)
  assert.equal(turn.meta.edits[0].reason,fix.reason)
  assert.equal(turn.meta.model,'judge')
  assert.match(turn.body,/旧外套/)
  assert.doesNotMatch(JSON.stringify(events),/before|reason/)
  await assert.rejects(agent.accept({...query,text:'换成另一份稿'}))
  assert.equal((await agent.accept({...query,text:turn.body})).value.code,'stale_inputs')
  assert.equal(saves[0].base.number,1)
})
