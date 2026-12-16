import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { difference } from '../../apps/desktop/ui/board/difference.mjs'
import { prepareWriting } from '../../apps/desktop/agent/writing.mjs'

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

test('J45-AB15 前文手改或同文恢复后旧讨论不再喂给续写，未改仍承接同页问答', async t => {
  const question = '妹妹会报几号？'
  const answer = '她应该报 17 号，姐姐已经出门了，不知道。'
  const prompt = '照刚才第二条继续写。'
  const cases = [
    ['依据未动', ['票号 17。', 1], true],
    ['前文手改', ['票号 71。', 2], false],
    ['同文恢复', ['票号 17。', 3], false],
  ]
  for (const [label, [text, number], usable] of cases) {
    await t.test(label, async t => {
      const journal = openJournal(':memory:')
      t.after(journal.close)
      const project = randomUUID()
      const key = { project, season:1 }
      const sent = []
      let first = { text:'票号 17。', revision:{ number:1 } }
      const agent = studioAgent({ journal, write: async (input, emit) => {
        sent.push(input.messages)
        const body = input.messages.at(-1).content === question ? answer : '第 2 集正文。'
        emit(body)
        return { status:'written', usage:{ input:1, output:1 } }
      }, shelf: async cmd => {
        if (cmd.action === 'list') return { ok:true, value:[{ id:project, market:'CN', title:'末班车' }] }
        if (cmd.action === 'episodes') return { ok:true, value:[{ target:{ project, season:1, episode:1 }, revision:first.revision }] }
        if (cmd.action === 'save') return { ok:false, value:{ code:'stale_inputs' } }
        const page = cmd.target.episode === 1 ? first : { text:'', revision:{ number:0 } }
        return { ok:true, value:page }
      } })
      const discuss = { ...key, part:2, operation:randomUUID(), kind:'discuss', revision:0, prompt:question, after:null }
      await agent.run(discuss, () => {})
      first = { text, revision:{ number } }
      const compose = { ...key, part:2, operation:randomUUID(), kind:'compose', revision:0, prompt, after:discuss.operation }
      await agent.run(compose, () => {})
      assert.equal(sent.length, 2)
      const messages = sent[1]
      const context = JSON.parse(messages[1].content.slice(messages[1].content.indexOf('\n') + 1))
      assert.equal(context.material.find(row => row.name === 1).text, text)
      assert.equal(messages.at(-1).content, prompt)
      const replies = messages.filter(row => row.role === 'assistant')
      assert.deepEqual(replies.map(row => row.content), usable ? [answer] : [], label)
      assert.equal(messages.filter(row => row.role === 'user').some(row => row.content === question), usable, label)
      assert.ok(agent.room({ ...key, part:2 }).turns.some(turn => turn.operation === discuss.operation && turn.body === answer))
      assert.equal(agent.room({ ...key, part:2 }).turns.length, 2)
    })
  }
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
