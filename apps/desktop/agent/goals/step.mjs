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
    const prompt = plan.prompt
    await agent.run({ ...key,operation:token.operation,kind:'compose',revision:0,after,prompt },
      event=>{if (event.type==='TEXT_MESSAGE_CONTENT') stream(event.delta)},signal,
      {id:plan.id,title:'连续写作 · 第 '+part+' 集\n'+plan.prompt,
        idea:plan.arc && {text:plan.arc,basis:store.get(plan.id,'arc-basis')},
        range:{start:plan.start,end:plan.end},fragment:turn?.body})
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
