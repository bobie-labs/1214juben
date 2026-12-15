import { createHash } from 'node:crypto'
import { attempt } from './store.mjs'
import { balanceOf } from './section.mjs'

const blocked = {
  exhausted:'积分已用完。兑换后可以继续。',
  inactive:'请先在作品首页兑换积分。',
  locked:'上次调用仍待核对，请先看「积分与兑换」。',
  stopped:'已经停下，保留了这一集写到的地方。',
  truncated:'回复被截断，已保留片段，请核对这一集。',
}

function command(plan,prior) {
  const aim = [
    plan.prompt,
    '这是作者委托连续创作的第'+plan.season+'季第'+plan.start+'至'+plan.end+'集。',
    '本次只交付第'+plan.cursor+'集。根据总篇幅分配节奏。承接上集动作，用人物选择改变局面。不要重复介绍。',
    '交稿前自查人物的生死、知情范围、时间和道具。回忆要让观众辨认。避免套话和重复收尾。直接写可拍正文。',
  ]
  if (prior) aim.push('中断前未完成的片段，仅供重写本集时参考：'+prior.slice(-2000))
  if (plan.arc) {
    aim.push('按作者给的篇幅写，前文只供查证。承接刚发生的事，让一个新选择产生后果就收。')
    if (plan.cursor===plan.end) aim.push('这是本次委托的最后一集。逐一兑现作者留给本集的要求。该揭的答案要让观众看明白，该发生的事要在画面里做完，不要停在即将发生。')
  }
  return aim.join('\n')
}

export function afterWriting(plan) {
  if (plan.cursor<=plan.end) return {phase:'write'}
  return plan.level ? {phase:'prepare'} : {state:'done',phase:'write',finished:Date.now()}
}

export async function step({plan,store,journal,agent,read,stream,signal,credits}) {
  const {project,season,cursor:part} = plan
  const key = {project,season,part}
  const target = {project,season,episode:part}
  const pause = message => store.save(plan,{state:'paused',message})
  const next = (saved) => {
    const updated = { cursor:part+1, saved:plan.saved+Number(saved),skipped:plan.skipped+Number(!saved),
      pending:null, last:part, message:null }
    if ((plan.level || plan.continuity) && saved) updated.written=[...(plan.written ?? []),plan.pending.operation]
    const fresh=updated.saved-(plan.checked ?? 0)
    if (plan.continuity && fresh && (fresh>=3 || part===plan.end)) updated.phase='scan'
    else Object.assign(updated,afterWriting({...plan,...updated}))
    store.save(plan,updated)
  }

  const page = await read({action:'read',target})
  if (signal.aborted) return
  if (page.status==='saved') {
    next(page.receipt.operation===plan.pending?.operation)
    return
  }
  let token = plan.pending
  let turn = token && journal.find(token.operation)?.turn
  const room = agent.room(key)
  const after = room.turns.at(-1)?.operation
  if (turn && after!==turn.operation) {
    store.save(plan,{pending:null})
    return pause('这一集有了新的对话。请先看本集，再决定是否继续。')
  }
  if (turn?.state!=='written') {
    if (!room.enabled) return pause('还没连接编剧，接通后可以继续。')
    const balance = await balanceOf(credits,signal)
    if (signal.aborted) return
    if (balance) {
      if (balance.pending) return pause(blocked.locked)
      if (!balance.activated || !balance.balance) return pause(balance.activated ? blocked.exhausted : blocked.inactive)
    }
    if (!token || turn || token.after!==after) {
      token = attempt(plan,after)
      store.save(plan,{pending:token})
    }
    const prompt = command(plan,turn?.body)
    await agent.run({ ...key,operation:token.operation,kind:'compose',revision:0,after,prompt },
      event=>{if (event.type==='TEXT_MESSAGE_CONTENT') stream(event.delta)},signal,
      {id:plan.id,title:'连续写作 · 第 '+part+' 集\n'+plan.prompt,intent:plan.prompt,
        idea:plan.arc && {text:plan.arc,basis:store.get(plan.id,'arc-basis')}})
    turn = journal.find(token.operation)?.turn
  }
  if (signal.aborted) return
  if (turn?.state!=='written') return pause(blocked[turn?.state] ?? '这次没有写完。可以回看已收到的片段。')
  const digest = createHash('sha256').update(turn.body).digest('hex')
  const heads = await read({action:'episodes',project})
  if (signal.aborted) return
  if (!turn.body.trim() || heads.some(r=>r.sha256===digest)) {
    store.save(plan,{pending:null})
    return pause('这集没有新正文，已保留回复。请看过后再决定要不要重写本集。')
  }
  const result = await agent.accept({ ...key,operation:token.operation,text:turn.body })
  if (!result.ok) {
    if (result.value.code==='stale_inputs') store.save(plan,{pending:null})
    return pause(result.value.message ?? '请核实当前稿件，草稿已保留。')
  }
  next(true)
}
