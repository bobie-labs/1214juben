import { esc, dialog, modal } from '../shell/common.mjs'
import { progressTitle } from '../shell/catalog.mjs'
import { goal, handoff } from '../bridge/assistant.mjs'
import { shelf } from '../bridge/api.mjs'
import { highlight } from './difference.mjs'
import { amount } from '../settings/credits.mjs'

export const tiers=[
  ['light','稍微打磨','侧重台词和动作','4'],
  ['standard','打磨','可安排关键场次','2'],
  ['deep','精细打磨','可跨集看弧光与伏笔，可能要几小时','1'],
]

export function tierButtons() {
  return `<section class="next-pass"><strong>想再磨一磨吗？</strong>
    <p>整部原稿会保留。打磨单独确认范围和三档，原稿和新版都能打开，可恢复一集或整部。按实际用量扣积分。</p>
    <div>${tiers.map(([id,title,note,shade])=>
      `<button data-polish="${id}" class="tint-${shade}">${title}<small>${note}</small></button>`).join('')}</div>
    </section>`
}

const levelName = level => tiers.find(t=>t[0]===level)?.[1] ?? level ?? ''
const versionOf = row => (row.base ?? 0) + 1
const progressBlock = plan => {
  const total=plan.total ?? plan.end-plan.start+1
  const count=plan.finishedItems ?? 0
  const usage=plan.usage
  return `<div class="goal-progress">
    <div><strong>${esc(progressTitle(plan))}</strong><span>${count} / ${total} 集</span></div>
    <progress max="${total}" value="${count}"></progress>
    <p>处理已有原稿　${usage?'已扣 '+amount(usage.paid)+' 积分'+(usage.pending?' · 本次待核':''):'用量待核'}</p>
  </div>
  <p class="finish-caption">${esc(levelName(plan.level))} · ${esc({
    prepare:'读取原稿',outline:'列本段清单',edit:'按清单修改',audit:'另开一次审读',
    publish:'保存并核对',restoring:plan.restoringEpisode!=null?'恢复这一集':'恢复整部',
    restored:'原稿已恢复',complete:'已完成',
  }[plan.phase] ?? '进行中')}${plan.total?' · 已核 '+plan.finishedItems+' / '+plan.total+' 集':''}</p>`
}
function resultView(plan) {
  const changes=plan.modified ?? []
  const restored=plan.restored ?? []
  const view=plan.last ?? changes[0] ?? plan.start
  return `${progressBlock(plan)}
    <p data-message>${esc(plan.message ?? '')}</p>
    ${plan.retained?`<details><summary>为什么保留原稿</summary><p>${esc(plan.retained)}</p></details>`:''}
    ${changes.length?`<section class="batch-diff" data-finish>
      <label>看改动 <select aria-label="比较打磨前后">${changes.map(n=>
        `<option value="${n}">第 ${n} 集${restored.includes(n)?' · 已恢复原稿':''}</option>`).join('')}</select></label>
      <p data-why></p><div data-diff></div>
      <p class="muted" data-restored-note>${restored.length?`已恢复原稿：第 ${restored.join('、')} 集。`:'打磨版是新的一版，原稿仍在历史版本里。'}</p>
      <div class="choices"><button class="mini" data-restore-one>恢复这一集</button></div>
      ${plan.phase==='complete'?`<details><summary>恢复整部原稿</summary>
        <p>只恢复本次打磨过、尚未恢复的集；每一集新增一版恢复稿。若已有新的手改，不会覆盖。</p>
        <button class="mini" data-action="restore">确认恢复整部</button></details>`:
        `<p class="muted" data-restored-all>本次打磨过的集都已恢复原稿；旧的精修版本仍可在历史版本中打开。</p>`}
    </section>`:''}
    <details><summary>第 ${plan.start} 至 ${plan.end} 集 · 查看本次委托</summary><p>${esc(plan.prompt)}</p></details>
    <div class="choices">
      <button class="mini" data-view="${view}">看第 ${view} 集</button>
      <button class="mini" data-deliver>导出本季</button>
      <button class="button" data-again>再次打磨</button>
    </div>`
}
function progressView(plan) {
  return `${progressBlock(plan)}
    <p>${esc(plan.message ?? (plan.state==='running'?'关掉此面板仍会继续。请保持电脑和本机服务运行。':
      plan.state==='stopping'?'不再写入新内容，正在等这次的用量回执。':
      plan.state==='paused'||plan.state==='interrupted'?'这份打磨已暂停，已保存的原稿和清单都还在。':
      plan.state==='ended'?'这份打磨已结束，原稿仍保留。':'') )}</p>
    ${plan.work?.length?`<details open><summary>当前清单</summary><p>${esc(plan.work.join('\n'))}</p></details>`:''}
    <details><summary>第 ${plan.start} 至 ${plan.end} 集 · 查看本次委托</summary><p>${esc(plan.prompt)}</p></details>
    <section class="excerpt" tabindex="0"></section>
    <div class="choices">
      ${plan.last?`<button class="mini" data-view="${plan.last}">看第 ${plan.last} 集</button>`:''}
      ${plan.state==='running'?'<button class="button" data-action="stop">暂停打磨</button>':''}
      ${plan.state==='paused'||plan.state==='interrupted'?`<button data-action="end">结束本次打磨</button><button class="button" data-action="resume">继续打磨</button>`:''}
      ${plan.state==='ended'?'<button class="button" data-form>重新确认原稿</button>':''}
    </div>`
}

function connectDiff(area,plan,key,alert,here) {
  const panel=area.querySelector('.batch-diff')
  if (!panel) return
  const select=panel.querySelector('select')
  const view=panel.querySelector('[data-diff]')
  const why=panel.querySelector('[data-why]')
  const one=panel.querySelector('[data-restore-one]')
  const note=panel.querySelector('[data-restored-note]')
  const restored=plan.restored ?? []
  let request=0
  const updateRestore = () => {
    if (!one) return
    const n=Number(select.value)
    const done=restored.includes(n)
    one.disabled=done
    one.textContent=done?'这一集已恢复原稿':'恢复这一集'
  }
  async function show() {
    const value=Number(select.value)
    const turn=++request
    const current=()=>turn===request && here() && Number(select.value)===value
    alert.textContent=''
    why.textContent=''
    view.textContent='读取原稿…'
    updateRestore()
    try {
      const data=await goal({...key,id:plan.id,action:'compare',episode:value})
      if (!current()) return
      why.textContent=data.work
      highlight(view,data.before,data.after)
    } catch(e) {
      if (!current()) return
      view.textContent=''
      why.textContent=''
      alert.textContent=e.message
    }
  }
  select.onchange=show
  if (note) note.textContent=restored.length
    ? `已恢复原稿：第 ${restored.join('、')} 集。` : '打磨版是新的一版，原稿仍在历史版本里。'
  return show
}

export function polishPanel(key,{open,deliver,blocked,initialLevel=null}) {
  modal('打磨 · 第 '+key.season+' 季','<div class="goal polish-board"><section></section><p role="alert"></p></div>')
  const root=dialog.querySelector('.polish-board')
  const area=root.querySelector('section')
  const warn=root.querySelector('[role=alert]')
  const here=()=>root.isConnected && dialog.open
  let timer
  let sequence=0
  let showing
  let episodesCache=[]
  let preset=initialLevel
  let request
  dialog.addEventListener('close',()=>clearTimeout(timer),{once:true})

  async function readEpisodes() {
    const rows=await shelf('episodes',{project:key.project})
    return rows.filter(row=>row.target.season===key.season)
      .sort((a,b)=>a.target.episode-b.target.episode)
  }

  function showForm() {
    const heads=episodesCache
    if (!heads.length) {
      area.innerHTML=`<p>这一季还没有保存的分集原稿。写好并保存后再来打磨。</p>
        <div class="choices"><button class="mini" id="polish-close">关闭</button></div>`
      area.querySelector('#polish-close').onclick=()=>dialog.close()
      return
    }
    const min=heads[0].target.episode, max=heads.at(-1).target.episode
    const saved=new Set(heads.map(row=>row.target.episode))
    const missing=[]
    for (let n=min;n<=max;n++) if (!saved.has(n)) missing.push(n)
    const chosen=preset
    preset=null
    area.innerHTML=`<form>
      <p class="finish-caption">原稿范围：第 ${key.season} 季 · 第 ${min} 至 ${max} 集 · 已保存 ${heads.length} 集</p>
      <p class="map-hint">${missing.length?`未写：第 ${missing.join('、')} 集。只打磨已保存的集。`:'整季已保存的集都在这里。'}已有完整旧作无需重写，确认后直接打磨。</p>
      <div class="polish-read"><label>打开原稿<select name="read">${heads.map(row=>{
        const n=row.target.episode
        return `<option value="${n}">第 ${n} 集 · 第 ${versionOf(row)} 版</option>`
      }).join('')}</select></label>
        <button type="button" class="mini" id="polish-open">打开这一集</button>
        <button type="button" class="mini" id="polish-export">导出原稿</button></div>
      <fieldset class="finish-level"><legend>选择打磨程度</legend>
        ${tiers.map(([id,title,note])=>`<label><input type="radio" name="level" value="${id}"${chosen===id?' checked':''}>${title}<small>${note}</small></label>`).join('')}
      </fieldset>
      <label>这次打磨的要求<textarea name="prompt" rows="4" maxlength="8000" required
        placeholder="比如，把妹妹作证那场写得更紧；保留有意的留白。"></textarea></label>
      <label class="existing"><input type="checkbox" name="confirm">我确认以上原稿范围和版本，开始这一遍打磨</label>
      <p>只执行这一遍，另存新版；原稿和旧精修版本都能打开，可恢复一集或整部。按实际用量扣积分，提交前退出不收费。</p>
      <button class="button">开始打磨</button></form>`
    const form=area.querySelector('form')
    const read=form.querySelector('#polish-open')
    read.onclick=()=>{
      if (blocked()) { warn.textContent='请先保存手里的修改，再打开原稿。'; return }
      const n=Number(form.elements.read.value)
      dialog.close()
      open(n)
    }
    form.querySelector('#polish-export').onclick=()=>{
      if (blocked()) { warn.textContent='请先保存手里的修改，再导出原稿。'; return }
      deliver()
    }
    form.onsubmit=async e=>{
      e.preventDefault()
      const level=[...form.querySelectorAll('input[name=level]')].find(radio=>radio.checked)?.value
      const prompt=form.elements.prompt.value
      if (!level) { warn.textContent='请选择一档打磨程度。'; return }
      if (!prompt.trim()) { warn.textContent='请写清这次打磨的要求。'; return }
      if (!form.elements.confirm.checked) { warn.textContent='请先确认原稿范围和版本。'; return }
      const details={action:'start',onlyPolish:true,standalone:true,
        start:min,end:max,prompt,level,
        confirmed:heads.map(row=>({episode:row.target.episode,operation:row.operation,sha256:row.sha256}))}
      const signature=JSON.stringify(details)
      if (!request || request.signature!==signature) {
        try {
          const sessionId='polish-'+crypto.randomUUID()
          const range={start:min,end:max}
          const records=await Promise.all([
            handoff({ ...key, role:'episode-editor', authority:'episode-edit', episode:min,
              allowedEpisodeRange:range, cardRefs:[], sessionId:sessionId+'-episode',
              commission:`读取第${min}至${max}集真实正文，修正连续性与集内承接。`, decisionRef:sessionId+'-episode' }),
            handoff({ ...key, role:'arc-editor', authority:'arc-merge', allowedEpisodeRange:range,
              cardRefs:[], sessionId:sessionId+'-arc', commission:`读取第${min}至${max}集真实正文，合并跨集因果与人物弧。`, decisionRef:sessionId+'-arc' }),
            handoff({ ...key, role:'chief', authority:'chief-edit', allowedEpisodeRange:range,
              cardRefs:[], sessionId:sessionId+'-chief', commission:`读取第${min}至${max}集真实正文，统筹全剧主因果并决定接管。`, decisionRef:sessionId+'-chief' }),
          ])
          request={...details,id:crypto.randomUUID(),signature,handoffRefs:Object.fromEntries([
            ['outline',records[0]],['edit',records[1]],['audit',records[2]],
          ].map(([phase,record])=>[phase,{handoffId:record.handoffId,handoffRevision:record.handoffRevision}]))}
          run(request)
        } catch (error) {
          warn.textContent=error.message
        }
      } else run(request)
    }
  }

  function renderPlan(plan) {
    showing=[plan.id,plan.version,plan.state,plan.usage?.pending,plan.usage?.paid].join('/')
    area.innerHTML=plan.state==='done'?resultView(plan):progressView(plan)
    for (const button of area.querySelectorAll('[data-action]'))
      button.onclick=()=>run({action:button.dataset.action,id:plan.id,version:plan.version})
    const view=area.querySelector('[data-view]')
    if (view) view.onclick=()=>{dialog.close();open(Number(view.dataset.view))}
    const take=area.querySelector('[data-deliver]')
    if (take) take.onclick=()=>{
      if (blocked()) { warn.textContent='请先保存手里的修改，再导出正式稿。'; return }
      deliver()
    }
    const again=area.querySelector('[data-again]')
    if (again) again.onclick=async()=>{
      request=null
      episodesCache=await readEpisodes()
      if (here()) showForm()
    }
    const restart=area.querySelector('[data-form]')
    if (restart) restart.onclick=async()=>{
      request=null
      episodesCache=await readEpisodes()
      if (here()) showForm()
    }
    if (plan.state==='done') {
      const select=area.querySelector('.batch-diff select')
      const one=area.querySelector('[data-restore-one]')
      if (one) one.onclick=()=>run({action:'restoreOne',id:plan.id,version:plan.version,episode:Number(select.value)})
      const show=connectDiff(area,plan,key,warn,here)
      show?.()
    }
  }

  async function run(data) {
    const turn=++sequence
    clearTimeout(timer)
    if (!here()) return
    warn.textContent=''
    const command=data.action!=='polishStatus'
    if (['start','resume','restore','restoreOne'].includes(data.action) && blocked()) {
      warn.textContent='请先保存手里的修改，等这一笔写完后再继续。'
      return
    }
    if (command) area.inert=true
    try {
      const plan=await goal({...key,...data})
      if (!here() || turn!==sequence) return
      if (plan.state==='idle') {
        episodesCache=await readEpisodes()
        if (here()) showForm()
        return
      }
      const stamp=[plan.id,plan.version,plan.state,plan.usage?.pending,plan.usage?.paid].join('/')
      if (showing!==stamp || command) renderPlan(plan)
      const excerpt=area.querySelector('.excerpt')
      if (excerpt && excerpt.textContent!==plan.text) {
        excerpt.textContent=plan.text
        excerpt.scrollTop=excerpt.scrollHeight
      }
      if (['running','stopping'].includes(plan.state))
        timer=setTimeout(()=>run({action:'polishStatus'}),650)
    } catch(e) {
      if (turn!==sequence) return
      warn.textContent=e instanceof TypeError?'没收到进度，请重新打开核对，别重复委托。':e.message
    } finally { if (command) area.inert=false }
  }

  ;(async()=>{
    try {
      const [heads,plan]=await Promise.all([readEpisodes(),goal({...key,action:'polishStatus'})])
      if (!here()) return
      episodesCache=heads
      if (!plan || plan.state==='idle') showForm()
      else {
        renderPlan(plan)
        if (['running','stopping'].includes(plan.state)) timer=setTimeout(()=>run({action:'polishStatus'}),650)
      }
    } catch(e) {
      if (here()) warn.textContent=e instanceof TypeError?'没收到打磨记录，请重新打开核对。':e.message
    }
  })()
}
