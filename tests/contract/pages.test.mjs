import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { difference } from '../../apps/desktop/ui/board/difference.mjs'

function writingDesk(t, { project = randomUUID(), season = 1, pages = new Map(), memory, reply } = {}) {
  const journal = openJournal(':memory:')
  t.after(journal.close)
  const calls = [], reads = []
  const key = { project, season }
  const agent = studioAgent({ journal, memory, write: async (input, emit) => {
    calls.push(input)
    const text = await reply?.(input, calls.length) ?? '正文。'
    emit(text)
    return { status:'written', usage:{ input:1, output:1 } }
  }, shelf: async cmd => {
    if (cmd.action === 'list') return { ok:true, value:[{ id:project, market:'CN', title:'末班车' }] }
    if (cmd.action === 'episodes') return { ok:true, value:[...pages.values()].map(({ target, revision }) => ({ target, revision })) }
    if (cmd.action === 'save') return { ok:false, value:{ code:'stale_inputs' } }
    assert.equal(cmd.action, 'read')
    reads.push(cmd.target)
    return { ok:true, value:pages.get(JSON.stringify(cmd.target)) ?? { text:'', revision:{ number:0 } } }
  } })
  return { key, agent, journal, calls, reads }
}

function pageOf(pages, project, season, episode, text, number = 1) {
  const target = { project, season, episode }
  pages.set(JSON.stringify(target), { target, text, revision:{ number } })
  return target
}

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
      const follow = { ...key, part:2, operation:randomUUID(), kind:'discuss', revision:0, prompt:'那接着写要注意什么？', after:compose.operation }
      await agent.run(follow, () => {})
      assert.equal(sent.length, 3)
      assert.deepEqual(sent[2].filter(row => row.role === 'assistant').map(row => row.content), usable ? [answer] : [], label + ' 追问')
      assert.equal(agent.room({ ...key, part:2 }).turns.length, 3)
      assert.ok(agent.room({ ...key, part:2 }).turns.some(turn => turn.operation === discuss.operation && turn.body === answer))
    })
  }
})

test('J45-AB15 续写只承接同页最近三轮讨论，检索词或额外材料变化不使有效依据失效', async t => {
  const project = randomUUID()
  const pages = new Map()
  pageOf(pages, project, 1, 1, '票号 17。')
  pageOf(pages, project, 1, 40, '更早的原文。', 2)
  const asks = ['问一', '问二', '问三', '问四']
  const { key, agent, journal, calls } = writingDesk(t, {
    project, pages,
    memory: { context: async input => input.prompt === '照刚才第四条续写。'
      ? { memory:{ sources:[{ season:1, episode:40, revision:2, text:'更早的原文。' }] },
          dependencies:[{ target:{ project, season:1, episode:40 }, revision:{ number:2 } }] }
      : { dependencies:[] } },
    reply: input => {
      const prompt = input.messages.at(-1).content
      return prompt.startsWith('问') ? '答' + prompt.slice(1) : '正文。'
    },
  })
  let after = null
  for (const prompt of asks) {
    const operation = randomUUID()
    await agent.run({ ...key, part:2, operation, kind:'discuss', revision:0, prompt, after }, () => {})
    after = operation
  }
  await agent.run({ ...key, part:2, operation:randomUUID(), kind:'compose', revision:0, prompt:'照刚才第四条续写。', after }, () => {})
  assert.equal(calls.length, 5)
  const messages = calls[4].messages
  assert.deepEqual(messages.filter(row => row.role === 'assistant').map(row => row.content), ['答二', '答三', '答四'])
  const users = messages.filter(row => row.role === 'user').map(row => row.content)
  assert.ok(['问二', '问三', '问四'].every(question => users.includes(question)))
  assert.equal(users.includes('问一'), false)
  assert.equal(messages.at(-1).content, '照刚才第四条续写。')
  const context = JSON.parse(messages[1].content.slice(messages[1].content.indexOf('\n') + 1))
  assert.equal(context.material.find(row => row.name === 1).text, '票号 17。')
  assert.equal(context.memory.sources[0].text, '更早的原文。')
  const turn = journal.page(key, 2).at(-1)
  assert.ok(turn.dependencies.some(dep => dep.target?.episode === 40 && dep.revision.number === 2))
  assert.equal(turn.dependencies.some(dep => dep.target?.episode === 30), false)
  assert.equal(agent.room({ ...key, part:2 }).turns.length, 5)
})

test('J45-AB15 讨论引用的远集手改后退出，未选用讨论的依赖不进本次保存', async t => {
  const project = randomUUID()
  const pages = new Map()
  pageOf(pages, project, 1, 1, '票号 17。')
  pageOf(pages, project, 1, 30, '暗号 DAX941。')
  let first = true
  const { key, agent, journal, calls, reads } = writingDesk(t, {
    project, pages,
    memory: { context: async () => {
      if (!first) return { dependencies:[] }
      first = false
      return { dependencies:[{ target:{ project, season:1, episode:30 }, revision:{ number:1 } }] }
    } },
    reply: input => input.messages.at(-1).content === '暗号是什么？' ? '暗号是 DAX941。' : '正文。',
  })
  const discuss = { ...key, part:2, operation:randomUUID(), kind:'discuss', revision:0, prompt:'暗号是什么？', after:null }
  await agent.run(discuss, () => {})
  assert.ok(journal.page(key, 2).at(-1).dependencies.some(dep => dep.target?.episode === 30 && dep.revision.number === 1))
  pageOf(pages, project, 1, 30, '暗号改成了 ZZZ000。', 2)
  await agent.run({ ...key, part:2, operation:randomUUID(), kind:'compose', revision:0, prompt:'照刚才的回答续写。', after:discuss.operation }, () => {})
  assert.equal(calls.length, 2)
  assert.equal(calls[1].messages.some(row => row.role === 'assistant' && row.content === '暗号是 DAX941。'), false)
  const turn = journal.page(key, 2).at(-1)
  assert.equal(turn.dependencies.some(dep => dep.target?.episode === 30), false)
  assert.equal(reads.filter(target => target.episode === 30).length, 1)
  assert.equal(agent.room({ ...key, part:2 }).turns.length, 2)
})

test('J45-AB15 前季末集手改或新增更大集号后旧讨论退出，未动仍承接', async t => {
  for (const [label, action, usable] of [['未动', null, true], ['手改末集', 'edit', false], ['新增更大集号', 'add', false]]) {
    await t.test(label, async t => {
      const project = randomUUID()
      const pages = new Map()
      pageOf(pages, project, 1, 200, '旧终场。')
      const answer = '旧答复先这样。'
      let first = true
      const { key, agent, journal, calls, reads } = writingDesk(t, {
        project, season:2, pages,
        memory: { context: async () => {
          if (!first) return { dependencies:[] }
          first = false
          return {
            memory: { closing:{ season:1, episode:200, revision:1, text:'旧终场。' } },
            dependencies: [{ target:{ project, season:1, episode:200 }, revision:{ number:1 }, season_end:true }],
          }
        } },
        reply: input => input.messages.at(-1).content === '末集怎么接？' ? answer : '正文。',
      })
      const discuss = { ...key, part:1, operation:randomUUID(), kind:'discuss', revision:0, prompt:'末集怎么接？', after:null }
      await agent.run(discuss, () => {})
      if (action === 'edit') pageOf(pages, project, 1, 200, '改后的终场。', 2)
      if (action === 'add') pageOf(pages, project, 1, 201, '新加终场。')
      await agent.run({ ...key, part:1, operation:randomUUID(), kind:'compose', revision:0, prompt:'接着写。', after:discuss.operation }, () => {})
      assert.equal(calls.length, 2)
      assert.equal(calls[1].messages.some(row => row.role === 'assistant' && row.content === answer), usable, label)
      const turn = journal.page(key, 1).at(-1)
      const closing = turn.dependencies.find(dep => dep.target?.season === 1 && dep.target.episode === 200)
      assert.equal(Boolean(closing?.season_end), usable, label)
      assert.equal(closing === undefined, !usable, label)
      assert.equal(reads.filter(target => target.season === 1 && target.episode === 200).length, 1, label)
      if (action === 'add') assert.equal(calls[1].messages.at(-1).content, '接着写。')
    })
  }
})

test('J45-AB15 审稿和选段另写不带入同页讨论的引用依赖', async t => {
  const project = randomUUID()
  const pages = new Map()
  pageOf(pages, project, 1, 1, '票号 17。')
  pageOf(pages, project, 1, 30, '暗号 DAX941。')
  pageOf(pages, project, 1, 2, '本集正文。')
  let contexts = 0
  const { key, agent, journal, calls, reads } = writingDesk(t, {
    project, pages,
    memory: { context: async () => {
      contexts++
      return contexts === 1
        ? { memory:{ sources:[] }, dependencies:[{ target:{ project, season:1, episode:30 }, revision:{ number:1 } }] }
        : { memory:{ sources:[] }, dependencies:[] }
    } },
    reply: input => {
      if (input.slot === 'primary') return '{"场记":[],"edits":[]}'
      const prompt = input.messages.at(-1).content
      return prompt === '暗号是什么？' ? '暗号是 DAX941。' : prompt === '只改开头' ? '补写。' : '正文。'
    },
  })
  const discuss = { ...key, part:2, operation:randomUUID(), kind:'discuss', revision:1, prompt:'暗号是什么？', after:null }
  await agent.run(discuss, () => {})
  assert.ok(journal.page(key, 2).at(-1).dependencies.some(dep => dep.target?.episode === 30))
  const review = { ...key, part:2, operation:randomUUID(), kind:'review', revision:1, prompt:'查穿帮', after:discuss.operation, reviewRoute:'primary' }
  await agent.run(review, () => {})
  const reviewed = journal.page(key, 2).at(-1)
  assert.equal(reviewed.kind, 'review')
  assert.equal(reviewed.dependencies.some(dep => dep.target?.episode === 30), false)
  assert.equal(JSON.stringify(calls.at(-1).messages).includes('暗号是什么？'), false)
  const retake = { ...key, part:2, operation:randomUUID(), kind:'retake', revision:1, prompt:'只改开头', after:review.operation, cut:{ start:0, end:2 } }
  await agent.run(retake, () => {})
  const retaken = journal.page(key, 2).at(-1)
  assert.equal(retaken.kind, 'retake')
  assert.equal(retaken.dependencies.some(dep => dep.target?.episode === 30), false)
  assert.equal(JSON.stringify(calls.at(-1).messages).includes('暗号是什么？'), false)
  assert.equal(reads.filter(target => target.episode === 30).length, 0)
  assert.equal(calls.length, 3)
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
