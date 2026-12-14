import { planStore, requirePlan } from './store.mjs'
import { step } from './step.mjs'

function alive(pid) {
  if (pid===process.pid) return false
  try { process.kill(pid,0); return true }
  catch (e) { return e.code!=='ESRCH' }
}

const identifier = s => typeof s==='string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(s)
const number = n => Number.isSafeInteger(n) && n>0 && n<=4294967295
export function openGoals({file,journal,agent,shelf,credits}) {
  const store = planStore(file)
  let live
  let closed = false
  async function read(request) {
    const r = await shelf(request)
    if (!r.ok) throw new Error('作品无法读回')
    return r.value
  }

  function launch(plan) {
    const abort = new AbortController()
    const runner = {plan,abort,text:''}
    live = runner
    const signal = abort.signal
    const stream = delta => { runner.text+=delta }
    runner.done = (async()=>{
      try {
        while (plan.state==='running' && !signal.aborted) {
          runner.text=''
          await step({plan,store,journal,agent,read,credits,signal,stream})
        }
      } catch (error) {
        if (!signal.aborted) store.save(plan,{state:'paused',message:error instanceof RangeError ?
          '稿件或对话有变化，已暂停，请检查本集。':'已暂停。请检查本机连接和最近用量，已收到的文字保留在本集。'})
      } finally {
        if (signal.aborted && !['done','ended'].includes(plan.state))
          store.save(plan,{state:'paused',message:'已经停下。重新开始前会先核对已保存的集数。'})
        live=undefined
      }
    })()
  }
  function execute(input) {
    const { project,season,start,end,prompt,id,action } = input ?? {}
    requirePlan(!closed && identifier(project) && number(season),'需要有效的作品和季。')
    let plan = store.current(input)
    if (plan && ['running','stopping'].includes(plan.state) && live?.plan.id!==plan.id && !alive(plan.pid))
      store.save(plan,{state:'paused',message:'上次运行中断，续写前会核对稿件和用量。'})
    if (action==='start' && (!plan || plan.id!==id)) {
      requirePlan(!live,'还有一份计划正在执行。')
      requirePlan(identifier(id) && number(start) && number(end) && start<=end &&
        typeof prompt==='string' && prompt.trim() && prompt.length<=8000,'请填清起止集数和写作要求。')
      plan = store.create({project,season,start,end,prompt,requestId:id})
      launch(plan)
    } else if (action==='start') {
      requirePlan(plan.start===start && plan.end===end && plan.prompt===prompt,'这份委托已登记，要求变更请先核对原计划。')
    } else if (action!=='status') {
      requirePlan(plan && plan.id===id,'请先查看最新委托。')
      if (action==='stop') {
        if (plan.state==='running') {
          requirePlan(live?.plan.id===id,'请回到启动委托的窗口停止。')
          plan = live.plan
          store.save(plan,{state:'stopping'})
          live.abort.abort()
        }
      } else {
        requirePlan(plan.state==='paused' && plan.version===input.version && !live,'请先核对最新进度。')
        if (action==='resume') {
          store.save(plan,{state:'running',pid:process.pid,message:null})
          launch(plan)
        } else if (action==='end') store.save(plan,{state:'ended',finished:Date.now()})
        else throw new RangeError('未知的委托操作。')
      }
    }
    if (!plan) return {state:'idle'}
    const { pid, pending, ...view } = plan
    return {...view, usage:credits?.taskUsage?.(plan.id), text:plan.id===live?.plan.id ? live.text:''}
  }
  return {
    execute,
    wait:()=>live?.done,
    async close() {
      if (closed) return
      closed=true
      if (live) {
        live.abort.abort()
        await live.done
      }
      store.close()
    },
  }
}
