import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { compareReview, inspectScene, pairsFor } from '../../apps/desktop/agent/review.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'

const current = '今天清晨。父亲走到车库，递给妹妹一张旧票。姐姐抬头。'
const source = '父亲三年前已去世。'
const fix = {change:'0-2',proof:'1-1',after:'妹妹从父亲的旧外套里摸出一张票。',
  reason:'现在的父亲不能亲自递票。'}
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

test('同场两句可以互相作证，同一句不能自证',()=>{
  const text='叶子没接笔。她把那支钢笔也放回合同上。'
  const scene={current:text,season:1,part:1,material:[]}
  const edit={change:'0-2',proof:'0-1',reason:'叶子没接笔，不能由她把笔放回，钢笔由递笔的人放在桌角。',after:'递笔的人把那支钢笔放在桌角。'}
  assert.equal(compareReview(JSON.stringify([edit]),scene).draft,'叶子没接笔。递笔的人把那支钢笔放在桌角。')
  assert.throws(()=>compareReview(JSON.stringify([{...edit,proof:'0-2'}]),scene))
})

test('S4 复核引用可以追到跨季原文，伪造引用、重复、重叠或改掉证据的建议不产生可采用稿',()=>{
  const apply = (...edits)=>compareReview(JSON.stringify(edits),context)
  assert.equal(apply(fix).draft,'今天清晨。妹妹从父亲的旧外套里摸出一张票。姐姐抬头。')
  assert.equal(apply({...fix,proof:'3-1'}).edits[0].season,1)
  assert.equal(apply().draft,current)
  assert.throws(()=>apply({...fix,proof:'1-9'}))
  assert.throws(()=>apply({...fix,change:'1-1'}))
  assert.throws(()=>apply(fix,{...fix,change:'【0-2】'}))
  assert.throws(()=>apply({...fix,change:'0-7'}))
  assert.throws(()=>apply({...fix,after:''}))
  assert.throws(()=>apply({...fix,proof:'0-2'}))
  assert.throws(()=>apply({...fix,after:'【0-1】姐姐离开。'}))
  assert.throws(()=>apply({source,before:'今天清晨。',reason:fix.reason,after:fix.after}))
  assert.throws(()=>apply({...fix,proof:'0-3'},{change:'0-3',proof:'1-1',reason:'删去作证原文。',after:'姐姐低下头。'}))
})

test('S4 同句前后出现两次，按场记编号只定位和修改第二处，保留行首缩进与换行',()=>{
  const line='他举起车票。'
  const lead='🎬 回忆。'+line+'\r\n他刚把唯一的车票交了。\r\n　'
  const after='他摊开空手。'
  const ref={...fix,change:'0-4',proof:'0-3',after}
  const scene={...context,current:lead+line+'  \r\n'}
  const {edits,draft}=compareReview(JSON.stringify([ref]),scene)
  assert.equal(edits[0].at,lead.length)
  assert.equal(edits[0].line,3)
  assert.equal(draft,lead+after+'  \r\n')
  assert.throws(()=>compareReview(JSON.stringify([ref,ref]),scene))
})

test('人物的感知限制可以作证。对白留完整，引用和替换都从原稿取',async()=>{
  const fact='守灯人听不到海湾对岸的说话声。'
  const issue='他说：“我听见了！她让我们回去。”'
  const line='哥哥看见返航信号，转过了舵。'
  const scene={...context,current:'他握住舵。'+issue+'浪大了。',material:[{name:'characters',text:fact}]}
  let received
  const result=await inspectScene(async(input,out)=>{
    const refs=JSON.parse(input.messages[1].content).本集及参考原文
    assert.equal(refs[0].text,'【0-1】他握住舵。【0-2】'+issue+'【0-3】浪大了。')
    assert.equal(refs[1].text,'【1-1】'+fact)
    out(JSON.stringify({edits:[{change:'【0-2】',proof:'1-1',reason:'隔海听不清',after:line}]}))
    return {status:'written'}
  },{},scene,'查穿帮',text=>{received=text})
  assert.equal(result.edits[0].part,'characters')
  assert.equal(result.edits[0].source,fact)
  assert.equal(result.edits[0].before,issue)
  assert.equal(received,'他握住舵。'+line+'浪大了。')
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
