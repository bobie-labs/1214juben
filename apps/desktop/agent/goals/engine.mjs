import { planStore, requirePlan } from './store.mjs'
import { finishStep } from './polish.mjs'
import { compareVersion } from './sets.mjs'
import { requireLevel } from './editing.mjs'
import { correct, correctionDiff, checking } from './continuity.mjs'
import { step } from './step.mjs'
import { sketch } from './arc.mjs'

function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid<=0 || pid===process.pid) return false
  try { process.kill(pid,0); return true }
  catch (e) { return e.code!=='ESRCH' }
}

const identifier = s => typeof s==='string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(s)
const number = n => Number.isSafeInteger(n) && n>0 && n<=4294967295
export function openGoals({file,journal,agent,shelf,credits,memory}) {
  const store = planStore(file)
  let live
  let closed = false
  async function read(request) {
    const r = await shelf(request)
    if (!r.ok && r.value?.code==='stale_inputs')
      throw new RangeError('创作依据已有修改。已暂停，保留原稿。')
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
          const advance=plan.phase==='sketch' ? sketch : checking(plan) ? correct :
            plan.phase && plan.phase!=='write' ? finishStep : step
          await advance({plan,store,journal,agent,read,credits,signal,stream,memory})
        }
      } catch (error) {
        if (!signal.aborted) store.save(plan,{state:'paused',message:error instanceof RangeError ?
          plan.phase==='sketch' ? '构思时依据已有变化。请先核对手稿。' :
          plan.level && !checking(plan) && plan.phase!=='write' ? '创作依据已有变化。请结束本次委托，再按新稿打磨。' :
            '稿件或对话有变化，已暂停，请检查本集。' :
          '已暂停，请检查本机连接和最近用量。继续时会先核对保存结果。'})
      } finally {
        if (signal.aborted && !['done','ended'].includes(plan.state))
          store.save(plan,{state:'paused',message:'已经停下。重新开始前会先核对已保存的集数。'})
        live=undefined
      }
    })()
  }
  function progress() {
    return store.summaries().map(({ pid, ...plan }) => ({
      ...plan,
      state: ['running','stopping'].includes(plan.state) && live?.plan.id!==plan.id && !alive(pid)
        ? 'interrupted' : plan.state,
    }))
  }
  function execute(input) {
    const { project,season,start,end,prompt,id,action,level } = input ?? {}
    if (action==='progress') {
      requirePlan(!closed,'这次未连接连续写作。')
      return progress()
    }
    requirePlan(!closed && identifier(project) && number(season),'需要有效的作品和季。')
    let plan = store.current(input)
    const onlyPolish = input.onlyPolish===true
    const continuity=input.continuity===true && !onlyPolish
    const planAhead=input.planAhead===true && !onlyPolish && start<end
    if (action==='correction') {
      requirePlan(plan && id===plan.id,'请重新查看当前委托。')
      return correctionDiff(plan,read,input.index)
    }
    if (action==='compare') {
      requirePlan(plan?.state==='done' && id===plan.id && plan.modified?.includes(input.episode),'请重新查看本次改稿。')
      return compareVersion(plan,store,read,input.episode)
    }
    if (plan && ['running','stopping'].includes(plan.state) && live?.plan.id!==plan.id && !alive(plan.pid))
      store.save(plan,{state:'paused',message:'上次运行中断，续写前会核对稿件和用量。'})
    if (action==='start' && (!plan || plan.id!==id)) {
      requirePlan(!live,'还有一份计划正在执行。')
      if (input.from!==undefined) requirePlan(onlyPolish && input.from===plan?.id && plan.state==='done' &&
        plan.start===start && plan.end===end && input.fromVersion===plan.version,'请重新查看最新委托。')
      requirePlan(identifier(id) && number(start) && number(end) && start<=end &&
        typeof prompt==='string' && prompt.trim() && prompt.length<=8000,'请填清起止集数和写作要求。')
      if (level!=null || onlyPolish) requireLevel(level)
      plan = store.create({project,season,start,end,prompt,requestId:id,level,onlyPolish,continuity,planAhead})
      launch(plan)
    } else if (action==='start') {
      requirePlan(plan.start===start && plan.end===end && plan.prompt===prompt && plan.level===level &&
        !!plan.onlyPolish===onlyPolish && !!plan.continuity===continuity && !!plan.planAhead===planAhead,
        '这份委托已登记，要求变更请先核对原计划。')
    } else if (action!=='status') {
      requirePlan(plan && plan.id===id,'请先查看最新委托。')
      if (action==='restore') {
        requirePlan(!live && plan.state==='done' && plan.modified?.length && plan.phase==='complete' &&
          plan.version===input.version,'请先查看最新版本。')
        store.save(plan,{state:'running',phase:'restoring',pid:process.pid,message:null})
        launch(plan)
      } else if (action==='stop') {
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
    const { pid, pending, written, corrections, ...view } = plan
    const text=plan.id===live?.plan.id ? live.text:''
    const usage=credits?.taskUsage?.(plan.id)
    const shape=tally=>({...view, corrections:corrections?.map(({episode})=>({episode})), usage:tally, text})
    return usage && typeof usage.then==='function' ? usage.then(shape) : shape(usage)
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
