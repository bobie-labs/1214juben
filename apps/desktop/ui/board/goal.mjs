import { modal, dialog, esc } from '../shell/common.mjs'
import { goal } from '../bridge/assistant.mjs'
import { options, stageView, aftercare, connectChanges } from './polish.mjs'
import { amount } from '../settings/credits.mjs'

const number = n=>n.toLocaleString('zh-CN')
const progress = plan => {
  const {state,cursor,start,end,saved,skipped,last,message,usage} = plan
  const title = state==='done'?'已交稿':state==='ended'?'已结束':state==='paused'?'已暂停':
    state==='stopping'?'正在停止…':
    plan.phase==='sketch'?'正在构思铺垫和落点':
    plan.phase==='scan'?'正在核对前文':plan.phase==='judge'?'正在复核改法':plan.phase==='repair'?'正在保存纠偏稿':
    plan.phase==='restoring'?'正在恢复':
    plan.level && plan.phase!=='write'?'正在打磨':'正在写第 '+cursor+' 集'
  const count = plan.onlyPolish ? plan.finishedItems ?? 0 : saved+skipped
  return `<div class="goal-progress">
    <div><strong>${title}</strong><span>${number(count)} / ${number(plan.onlyPolish?plan.total ?? end-start+1:end-start+1)} 集</span></div>
    <progress max="${plan.onlyPolish?plan.total ?? end-start+1:end-start+1}" value="${count}"></progress>
    <p>${plan.onlyPolish?"处理已有原稿":"新写 "+saved+" 集"}${skipped?' · 保留原稿 '+skipped+' 集':''}　${usage?'已扣 '+amount(usage.paid)+' 积分'+(usage.pending?' · 本次待核':''):'用量待核'}</p>
    </div>
    <p>${esc(message ?? (state==='running'?'关掉此面板仍会继续。请保持电脑和本机服务运行。':
      state==='stopping'?'不再写入新内容，正在等这次的用量回执。':
      state==='done'?'每一集都已从本机读回。打开看看，随时可以修改。':''))}</p>
    <details><summary>第 ${start} 至 ${end} 集 · 查看委托</summary><p>${esc(plan.prompt)}</p></details>
    ${plan.arc?`<details data-arc><summary>最初的构思 · 含后续走向</summary><p>${esc(plan.arc)}</p>
      <small>只供参考。后续以你的手改和实际写出的故事为准。</small></details>`:''}
    ${plan.arcNotice?`<p>${esc(plan.arcNotice)}</p>`:''}
    ${plan.concern?`<details><summary>最近一次保留原稿的原因</summary><p class="kept-scene">${esc(plan.concern)}</p></details>`:''}
    ${stageView(plan)}
    <section class="excerpt" tabindex="0"></section>
    <div class="choices">
      ${last?`<button class="mini" data-view="${last}">看第 ${last} 集</button>`:''}
      ${state==='done'?'<button class="mini" data-deliver>导出本季</button>':''}
      ${state==='running'?'<button class="button" data-action="stop">暂停写作</button>':''}
      ${state==='paused'?'<button data-action="end">结束委托</button><button class="button" data-action="resume">继续写</button>':''}
      ${state==='done'||state==='ended'?'<button class="button" data-next>新委托</button>':''}
    </div>
    ${aftercare(plan)}`
}

export function goalPanel(key,next,idea,{open,start:onStart,blocked,exportSeason}) {
  modal('连续写作 · 第 '+key.season+' 季','<div class="goal"><section></section><p role="alert"></p></div>')
  const root = dialog.querySelector('.goal')
  const area = root.querySelector('section')
  const warn = root.querySelector('[role=alert]')
  const here = ()=>root.isConnected && dialog.open
  let timer
  let sequence = 0
  let showing
  let request
  dialog.addEventListener('close',()=>clearTimeout(timer),{once:true})
  function settings(start) {
    area.innerHTML = `<form>
      <div class="range"><label>从第几集开始<input type="number" min="1" step="1" value="${start}" required name="start"></label>
        <label>写到第几集<input type="number" min="${start}" step="1" required name="end" placeholder="例如 200"></label></div>
      <label>告诉编剧你的打算<textarea name="prompt" rows="4" maxlength="8000" required
        placeholder="比如，写到这季结束。让姐妹逐渐发现父亲留下的秘密。">${esc(idea)}</textarea></label>
      <div data-writing>
        <label class="existing"><input type="checkbox" name="planAhead">先构思铺垫和落点</label>
        <small>有两集以上待写时先构思一次。构思和后续参考都计用量，不改你的大纲。</small>
        <label class="existing"><input type="checkbox" name="continuity" checked>边写边查穿帮，允许修正本次新稿</label>
        <small>每写三集及收尾时核对、记线索，有改动再复审。手改的集不动。</small>
      </div>
      <label class="existing"><input type="checkbox" name="only">只打磨这个范围内的原稿，包括手改稿</label>
      ${options()}
      <p>已写的集数会保留。打磨只处理这次新写的集。精细打磨可能需要数小时。新稿逐集保存，按用量扣积分。可随时暂停，已发出的这一次仍会计费。</p>
      <button class="button">开始连续写作</button></form>`
    const form = area.querySelector('form')
    form.elements.start.oninput = ()=>{form.elements.end.min=form.elements.start.value}
    form.elements.only.onchange = ()=>{
      const checked=form.elements.only.checked
      form.querySelector('[data-writing]').hidden=checked
      const first=form.querySelector('input[name=level]')
      first.disabled=checked
      if (checked && first.checked) form.elements.level.value='light'
      if (!checked) first.checked=true
      form.querySelector('legend').textContent=checked?'打磨程度':'写完以后'
      form.querySelector('button').textContent=checked?'按用量开始打磨':'开始连续写作'
      form.querySelector('p').textContent=checked?
        '处理已保存的稿件，没写的集会跳过。另存新版，可整组恢复。精细打磨可能需要数小时。':
        '已写的集数会保留。打磨只处理这次新写的集。按用量扣积分，已发的调用仍计费。'
    }
    form.onsubmit = e=>{
      e.preventDefault()
      const {start,end,prompt} = form.elements
      const details = { start:start.valueAsNumber,end:end.valueAsNumber,prompt:prompt.value,continuity:form.elements.continuity.checked && !form.elements.only.checked,
        planAhead:form.elements.planAhead.checked && !form.elements.only.checked,
        level:form.elements.level.value || undefined,onlyPolish:form.elements.only.checked }
      if (!request || Object.entries(details).some(([key,value])=>value!==request[key]))
        request={ ...details,id:crypto.randomUUID() }
      run({ action:'start',...request })
    }
    form.elements.end.focus()
  }

  async function run(data) {
    const turn=++sequence
    clearTimeout(timer)
    if (!here()) return
    warn.textContent=''
    const command = data.action !== 'status'
    if (['resume','start','restore'].includes(data.action) && blocked()) {
      warn.textContent='请先保存手里的修改，等这一笔写完后再继续。'
      return
    }
    if (command) area.inert=true
    try {
      const plan = await goal({...key,...data})
      if (!here() || turn!==sequence) return
      if (data.action==='start' && !data.onlyPolish) onStart(data.prompt)
      if (plan.state==='idle') return settings(next)
      const stamp = [plan.id,plan.version,plan.usage?.pending,plan.usage?.paid].join('/')
      if (showing!==stamp || command) {
        const expanded=area.querySelector('[data-arc]')?.open
        showing=stamp
        area.innerHTML = progress(plan)
        const sketch=area.querySelector('[data-arc]')
        if (expanded && sketch) sketch.open=true
        for (const b of area.querySelectorAll('[data-action]'))
          b.onclick = ()=>run({action:b.dataset.action,id:plan.id,version:plan.version})
        connectChanges(area,plan,key,level=>{
          if (!request?.onlyPolish || request.level!==level || request.from!==plan.id) {
            request={action:'start',id:crypto.randomUUID(),from:plan.id,fromVersion:plan.version,onlyPolish:true,
              start:plan.start,end:plan.end,prompt:plan.prompt,level}
          }
          run(request)
        },warn)
        const view = area.querySelector('[data-view]')
        if (view) view.onclick = ()=>{dialog.close();open(plan.last)}
        const take=area.querySelector('[data-deliver]')
        if (take) take.onclick=()=>{
          if (blocked()) {
            warn.textContent='请先保存手里的修改，再导出正式稿。'
            return
          }
          exportSeason()
        }
        const again = area.querySelector('[data-next]')
        if (again) again.onclick = ()=>{request=null;settings(Math.max(next,plan.cursor))}
      }
      const excerpt = area.querySelector('.excerpt')
      if (excerpt.textContent!==plan.text) {
        excerpt.textContent = plan.text
        excerpt.scrollTop = excerpt.scrollHeight
      }
      if (plan.state==='running'||plan.state==='stopping') timer=setTimeout(()=>run({action:'status'}),650)
    } catch (e) {
      if (turn!==sequence) return
      warn.textContent=e instanceof TypeError ? '没收到进度，请重新打开核对，别重复委托。' : e.message
    } finally { if (command) area.inert=false }
  }
  run({action:'status'})
}
