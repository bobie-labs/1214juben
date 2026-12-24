import { attempt } from './store.mjs'
import { balanceOf } from './section.mjs'
import { parseMap } from '../../planning/story-map-core.mjs'
import { episodePlanGap, reviewRequired, seasonUsesPlan } from '../../planning/continuous-core.mjs'

const blocked = {
  exhausted:'积分已用完。兑换后可以继续。',
  inactive:'请先在作品首页兑换积分。',
  locked:'上次调用仍待核对，请先看「积分与兑换」。',
  stopped:'已经停下，保留了这一集写到的地方。',
  truncated:'回复被截断，已保留片段，请核对这一集。',
}

export function afterWriting(plan) {
  if (plan.cursor<=plan.end) return {phase:'write'}
  return {state:'done',phase:'write',finished:Date.now()}
}

export async function step({plan,store,journal,agent,read,stream,signal,credits}) {
  const {project,season,cursor:part} = plan
  const key = {project,season,part}
  const target = {project,season,episode:part}
  const mapTarget = {project,document:'map'}
  const pause = message => store.save(plan,{state:'paused',message})
  const next = (saved) => {
    const updated = { cursor:part+1, saved:plan.saved+Number(saved),skipped:plan.skipped+Number(!saved),
      pending:null, last:part, message:null }
    Object.assign(updated,afterWriting({...plan,...updated}))
    store.save(plan,updated)
  }
  async function inspectMap() {
    const mapPage = await read({action:'read',target:mapTarget})
    let doc
    try { doc = parseMap(mapPage.text, project) } catch { return {error:true} }
    if (!seasonUsesPlan(doc, season)) return {doc, governed:false}
    const heads = await read({action:'episodes',project})
    const review = reviewRequired(doc, season, heads, {start:plan.start,end:plan.end})
    if (JSON.stringify(plan.review ?? null) !== JSON.stringify(review)) store.save(plan,{review})
    return {doc, governed:true, review}
  }

  const page = await read({action:'read',target})
  if (signal.aborted) return
  if (page.status==='saved') {
    next(page.receipt.operation===plan.pending?.operation)
    return
  }
  const map = await inspectMap()
  if (signal.aborted) return
  if (map.error) {
    store.save(plan,{pending:null})
    return pause('故事地图暂时无法读取，已保留已写内容。请先核对故事地图，再继续。')
  }
  if (map.governed) {
    const gap = episodePlanGap(map.doc, season, part)
    if (gap.gap) {
      const last = plan.last ? `已写到第 ${plan.last} 集，` : ''
      const message = gap.reason==='invalid'
        ? `${last}第 ${part} 集集纲无法核对，请先到故事地图修正后再继续。`
        : `${last}第 ${part} 集缺安排：请先手写第 ${part} 集，或在故事地图补上本集集纲后继续。`
      store.save(plan,{pending:null})
      return pause(message)
    }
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
        range:{start:plan.start,end:plan.end},fragment:turn?.body})
    turn = journal.find(token.operation)?.turn
  }
  if (signal.aborted) return
  if (turn?.state!=='written') return pause(blocked[turn?.state] ?? '这次没有写完。可以回看已收到的片段。')
  const result = await agent.accept({ ...key,operation:token.operation })
  if (!result.ok) {
    if (result.value.code==='empty_candidate') {
      store.save(plan,{pending:null})
      return pause('这集没有新正文，已保留回复。请看过后再决定要不要重写本集。')
    }
    if (result.value.code==='stale_inputs') {
      const fresh = await inspectMap()
      if (!fresh.error && fresh.governed) store.save(plan,{pending:null,review:fresh.review})
      else store.save(plan,{pending:null})
      return pause('计划或稿件已有修改，已暂停并保留已写内容。请核对需重看的安排后再继续。')
    }
    return pause(result.value.message ?? '请核实当前稿件，草稿已保留。')
  }
  next(true)
}
