import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { difference } from '../../apps/desktop/ui/board/difference.mjs'

test('前季只取已采用的总结，监视本季空白条目和已有稿，隔开同号分集和没采用的想法', async t => {
  const project = randomUUID()
  const messages = []
  const commits = []
  const journal = openJournal(':memory:')
  t.after(journal.close)
  const key = {project,season:2}
  const agent = studioAgent({journal, write:async (input,onText)=>{
    messages.push(input.messages)
    onText('妹妹翻过 71 号车票。')
    return {status:'written'}
  }, shelf:async cmd=>{
    if (cmd.action === 'list') return {ok:true,value:[{id:project,market:'CN',title:'末班车'}]}
    const {target}=cmd
    assert.equal(target.project,project)
    if (target.season===1) {
      assert.equal(cmd.action,'read')
      assert.deepEqual(target,{project,season:1,document:'summary'})
      return {ok:true,value:{text:'她上季没有回家',revision:{number:2}}}
    }
    if (target.season) assert.equal(target.season,2)
    if (cmd.action === 'save') {
      commits.push(cmd)
      return {ok:false,value:{code:'stale_inputs'}}
    }
    const text = target.episode === 1 ? '手改 71' : target.document === 'summary' ? '父亲已故' : ''
    return {ok:true,value:{text,revision:{number:text ? 3:0}}}
  }})
  const req = { ...key, operation:randomUUID(), kind:'compose', part:2, revision:0, prompt:'开始第二集' }
  await assert.rejects(agent.run({...req,revision:5},()=>{}))
  await assert.rejects(agent.run({...req,part:'inspiration'},()=>{}))
  await agent.run(req,()=>{})
  assert.match(messages[0][1].content,/手改 71/)
  assert.match(messages[0][1].content,/父亲已故/)
  assert.match(messages[0][1].content,/前季灵感总结.*她上季没有回家/)
  assert.equal(agent.room({...key,part:1}).turns.length,0)
  assert.equal(agent.room(key).turns.length,0)
  const result = await agent.accept({...req,text:'妹妹翻过 71 号车票。'})
  assert.equal(result.value.code,'stale_inputs')
  assert.equal(commits[0].dependencies.length,6)
  assert.equal(commits[0].dependencies.at(-2).revision.number,3)
  assert.deepEqual(commits[0].dependencies.at(-2).target,{project,season:2,episode:1})
  assert.deepEqual(commits[0].dependencies.at(-1),{
    target:{project,season:1,document:'summary'},revision:{number:2},
  })
  assert.equal(commits[0].target.episode,2)
  assert.equal(agent.room(req).turns[0].body,'妹妹翻过 71 号车票。')
  const discuss = { ...req, after:req.operation, operation:randomUUID(), kind:'discuss' }
  await agent.run(discuss,()=>{})
  await assert.rejects(agent.accept({...discuss,text:'讨论不写稿'}))
  assert.equal(commits.length,1)
})

test('改动标记都能还原两版，不截断 emoji 或错误吃掉首尾相同的字',()=>{
  assert.deepEqual(difference('票号 17。','票号 18。'),{common:'票号 ',removed:'17',added:'18',end:'。'})
  for (const [a,b] of [['她把票递给🚋','她把票递给🚏'],['71','17'],['灯灯灯','灯'],['','青'],['青',''],['光','光']]) {
    const {common,removed,added,end} = difference(a,b)
    assert.equal(common+removed+end,a)
    assert.equal(common+added+end,b)
    assert.ok([common,removed,added,end].every(s=>s.isWellFormed()))
  }
})
