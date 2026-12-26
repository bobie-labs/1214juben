import { planStore, requirePlan, identifier, number } from './store.mjs'
import { finishStep } from './polish.mjs'
import { compareVersion } from './sets.mjs'
import { requireLevel } from './editing.mjs'
import { step } from './step.mjs'

function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid<=0 || pid===process.pid) return false
  try { process.kill(pid,0); return true }
  catch (e) { return e.code!=='ESRCH' }
}

export function openGoals({file,journal,agent,shelf,credits,memory}) {
  const store = planStore(file)
  let live
  let closed = false
  async function read(request) {
    const r = await shelf(request)
    if (!r.ok && r.value?.code==='stale_inputs')
      throw new RangeError('创作依据已有修改。已暂停，保留原稿。')
    if (!r.ok) {
      const error = new Error('作品无法读回')
      error.code = r.value?.code
      throw error
    }
    return r.value
  }

  // 旧写作委托可能停在已撤去的构思、查改或预订打磨阶段。恢复时保留已写原稿与历史记录，
  // 还有集没写就接着写，已经写完就收为交稿；旧检查或打磨的待执行回执不再续派，用量仍按原操作留账。
  function settle(plan) {
    if (plan.onlyPolish || !plan.phase || plan.phase==='write') return true
    if (plan.cursor<=plan.end) {
      store.save(plan,{phase:'write',pending:null})
      return true
    }
    store.save(plan,{state:'done',phase:'write',finished:plan.finished ?? Date.now(),pending:null,message:null})
    return false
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
          const advance = plan.onlyPolish ? finishStep : step
          await advance({plan,store,journal,agent,read,shelf,credits,signal,stream,memory})
        }
      } catch (error) {
        if (!signal.aborted) store.save(plan,{state:'paused',message:error instanceof RangeError ?
          plan.onlyPolish ? '创作依据已有变化。请结束本次委托，再按新稿打磨。' :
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
    return store.summaries().map(({ id, pid, ...plan }) => ({
      ...plan,
      state: ['running','stopping'].includes(plan.state) && live?.plan.id!==id && !alive(pid)
        ? 'interrupted' : plan.state,
    }))
  }
  function present(plan) {
    if (!plan) return {state:'idle'}
    const { pid, pending, written, corrections, arc, arcNotice, concern, ...view } = plan
    const text=plan.id===live?.plan.id ? live.text:''
    const usage=credits?.taskUsage?.(plan.id)
    const shape=tally=>({...view, usage:tally, text})
    return usage && typeof usage.then==='function' ? usage.then(shape) : shape(usage)
  }
  function execute(input) {
    const { project,season,start,end,prompt,id,action,level,handoffRefs } = input ?? {}
    if (action==='progress') {
      requirePlan(!closed,'这次未连接连续写作。')
      return progress()
    }
    requirePlan(!closed && identifier(project) && number(season),'需要有效的作品和季。')
    if (action==='polishStatus' || action==='writingStatus') {
      let plan=store.latestBy(project,season,action==='polishStatus')
      if (plan && ['running','stopping'].includes(plan.state) && live?.plan.id!==plan.id && !alive(plan.pid))
        store.save(plan,{state:'paused',message:'上次运行中断，继续前会核对稿件和用量。'})
      return present(plan)
    }
    let plan = store.current(input)
    if (input?.id && ['compare','restore','restoreOne','stop','resume','end'].includes(action)) {
      const stored=store.byId(input.id)
      if (stored && stored.project===project && stored.season===season) plan=stored
    }
    const onlyPolish = input?.onlyPolish===true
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
      if (onlyPolish) requireLevel(level)
      const standalone=input?.standalone===true
      const confirmed=input?.confirmed
      if (standalone) requirePlan(onlyPolish && Array.isArray(confirmed) && confirmed.length>0 &&
        confirmed.every(row=>number(row?.episode) && identifier(row?.operation) &&
          typeof row?.sha256==='string' && /^[a-f0-9]{64}$/i.test(row.sha256)),
        '请先确认整部原稿的范围和版本。')
      plan = store.create({project,season,start,end,prompt,requestId:id,level:onlyPolish ? level : undefined,
        onlyPolish,confirmed,standalone,handoffRefs})
      launch(plan)
    } else if (action==='start') {
      requirePlan(plan.start===start && plan.end===end && plan.prompt===prompt &&
        plan.level===(onlyPolish ? level : undefined) && !!plan.onlyPolish===onlyPolish &&
        JSON.stringify(input?.confirmed ?? null)===JSON.stringify(plan.confirmed ?? null) &&
        JSON.stringify(input?.handoffRefs ?? null)===JSON.stringify(plan.handoffRefs ?? null) &&
        (input?.standalone===true)===(plan.standalone===true),
        '这份委托已登记，要求变更请先核对原计划。')
    } else if (action!=='status') {
      requirePlan(plan && plan.id===id,'请先查看最新委托。')
      if (action==='restore') {
        requirePlan(!live && plan.state==='done' && plan.modified?.length && plan.phase==='complete' &&
          plan.version===input.version,'请先查看最新版本。')
        store.save(plan,{state:'running',phase:'restoring',restoringEpisode:null,pid:process.pid,message:null})
        launch(plan)
      } else if (action==='restoreOne') {
        requirePlan(!live && plan.state==='done' && plan.modified?.includes(input.episode) &&
          !plan.restored?.includes(input.episode) && plan.phase==='complete' && plan.version===input.version,
          '请先查看最新版本。')
        store.save(plan,{state:'running',phase:'restoring',restoringEpisode:input.episode,pid:process.pid,message:null})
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
          if (settle(plan)) {
            store.save(plan,{state:'running',pid:process.pid,message:null})
            launch(plan)
          }
        } else if (action==='end') store.save(plan,{state:'ended',finished:Date.now()})
        else throw new RangeError('未知的委托操作。')
      }
    }
    return present(plan)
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
