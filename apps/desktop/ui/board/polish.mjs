import { esc, dialog } from '../shell/common.mjs'
import { goal } from '../bridge/assistant.mjs'
import { shelf } from '../bridge/api.mjs'
import { highlight } from './difference.mjs'

const tiers=[
  ['light','稍微打磨','精简动作和对白','4'],
  ['standard','打磨','增强冲突和情绪兑现','2'],
  ['deep','精细打磨','跨集回查铺垫和回收，可能要几小时','1'],
]

export function options() {
  return `<fieldset class="finish-level"><legend>写完以后</legend>
    <label><input type="radio" name="level" value="" checked>直接交稿</label>
    ${tiers.map(([id,title,note])=>`<label><input type="radio" name="level" value="${id}">${title}<small>${note}</small></label>`).join('')}
    </fieldset>`
}

export function stageView(plan) {
  if (['scan','judge','repair'].includes(plan.phase)) return '<p class="finish-caption">核对近期新稿和前文。已保存的内容可以继续阅读。</p>'
  const title=tiers.find(t=>t[0]===plan.level)?.[1]
  if (!title) return ''
  const name={prepare:'读取原稿',outline:'列本段清单',edit:'按清单修改',audit:'另开一次审读',
    publish:'保存并核对',restoring:'恢复本次原稿',restored:'原稿已恢复',complete:'已完成'}[plan.phase]
  return `<p class="finish-caption">${title} · ${name ?? '写完后执行'}${plan.total?' · 已核 '+plan.finishedItems+' / '+plan.total+' 集':''}</p>
    ${plan.work?.length?`<details open><summary>当前清单</summary><p>${esc(plan.work.join('\n'))}</p></details>`:''}`
}

export function aftercare(plan) {
  const recovered=plan.corrections?.length?`<details class="batch-diff" data-repair>
    <summary>查看连写中修正的穿帮</summary>
    <label>前后对照<select aria-label="查看纠偏前后">${plan.corrections.map(({episode},i)=>`<option value="${i}">第 ${episode} 集</option>`).join('')}</select></label>
    <p class="repair-version" data-version></p>
    <p data-why></p><div data-diff></div><div class="repair-original" data-original></div>
    </details>`:''
  if (plan.state!=='done') return ['paused','ended'].includes(plan.state)?recovered:''
  const changes=plan.modified
  return `${recovered}${plan.retained?`<details><summary>为什么保留原稿</summary><p>${esc(plan.retained)}</p></details>`:''}
    ${changes?.length?`<section class="batch-diff" data-finish>
    <label>查看改动 <select aria-label="比较打磨前后">${changes.map(n=>`<option value="${n}">第 ${n} 集</option>`).join('')}</select></label>
    <p data-why></p><div data-diff></div>
    ${plan.phase==='complete'?`<details><summary>恢复打磨前整组原稿</summary>
      <p>只有本次改过的集会新增恢复版。若已有新的手改，整组都不覆盖。</p>
      <button class="mini" data-action="restore">确认恢复整组</button></details>`:''}
    </section>`:''}
    <section class="next-pass"><strong>再往前走一步？</strong>
      <p>只处理第 ${plan.start} 至 ${plan.end} 集已保存的稿件，包括手改稿。先列清单，做一遍就交稿。按实际用量扣积分。</p>
      <div>${tiers.map(([id,title,note,shade])=>`<button data-polish="${id}" class="tint-${shade}">${title}<small>${note}</small></button>`).join('')}</div>
    </section>`
}

export function connectChanges(area,plan,key,review,alert,recover) {
  for (const button of area.querySelectorAll('[data-polish]')) {
    button.onclick=()=>review(button.dataset.polish)
  }
  for (const panel of area.querySelectorAll('.batch-diff')) {
    if (panel.hasAttribute('data-repair')) {
      let show
      panel.addEventListener('toggle',()=>{
        if (!panel.open) return
        if (!show) show=connectCorrection(panel,plan,key,alert,recover)
        show()
      })
    } else connectCompare(panel,plan,key,alert)
  }
}

function connectCompare(panel,plan,key,alert) {
  const select=panel.querySelector('select')
  const view=panel.querySelector('[data-diff]')
  const why=panel.querySelector('[data-why]')
  let request=0
  async function show() {
    const episode=Number(select.value)
    const turn=++request
    view.textContent='读取原稿…'
    why.textContent=''
    alert.textContent=''
    try {
      const data=await goal({...key,id:plan.id,action:'compare',episode})
      if (turn!==request || !view.isConnected || Number(select.value)!==episode) return
      why.textContent=data.work
      highlight(view,data.before,data.after)
    } catch(e) {
      if (turn!==request || !view.isConnected || Number(select.value)!==episode) return
      view.textContent=''
      alert.textContent=e.message
    }
  }
  select.onchange=show
  show()
}

function connectCorrection(panel,plan,key,alert,recover) {
  const select=panel.querySelector('select')
  const view=panel.querySelector('[data-diff]')
  const why=panel.querySelector('[data-why]')
  const version=panel.querySelector('[data-version]')
  const original=panel.querySelector('[data-original]')
  const here=()=>panel.isConnected && panel.open && dialog.open
  const loaded=new Map()
  let request=0
  function label(index,data) {
    const option=select.options[index]
    if (option) option.textContent=`第 ${data.target.episode} 集 · 第 ${data.beforeRevision} 版 → 第 ${data.afterRevision} 版`
  }
  function load(index) {
    if (loaded.has(index)) return loaded.get(index)
    const pending=goal({...key,id:plan.id,action:'correction',index}).then(data=>{
      label(index,data)
      return data
    })
    loaded.set(index,pending)
    pending.catch(()=>{ if (loaded.get(index)===pending) loaded.delete(index) })
    return pending
  }
  async function show() {
    const index=Number(select.value)
    const turn=++request
    const current=()=>turn===request && here() && Number(select.value)===index
    alert.textContent=''
    view.textContent='读取原稿…'
    why.textContent=''
    version.textContent=''
    original.replaceChildren()
    try {
      const data=await load(index)
      if (!current()) return
      const head=await shelf('read',{target:data.target})
      if (!current()) return
      const latest=head?.revision?.number
      if (!Number.isSafeInteger(latest) || latest<data.afterRevision)
        throw new Error('这一集的最新版本还无法核对，请重新打开查看。')
      const newer=latest>data.afterRevision
      version.textContent=`本次修正：第 ${data.target.season} 季 · 第 ${data.target.episode} 集 · `+
        `改前第 ${data.beforeRevision} 版 → 改后第 ${data.afterRevision} 版。`+
        (newer?`之后又有新版，当前第 ${latest} 版。`:`当前第 ${latest} 版。`)
      why.textContent=data.work
      highlight(view,data.before,data.after)
      if (recover) {
        const button=document.createElement('button')
        button.type='button'
        button.className='mini'
        button.textContent=`查看第 ${data.target.episode} 集改前原稿`
        button.onclick=()=>recover(data.target,{operation:data.beforeOperation,revision:data.beforeRevision})
        const note=document.createElement('small')
        note.textContent=`只读查看第 ${data.beforeRevision} 版，不会改稿。确认恢复才会把整集换成这一版，并新存一版；第 ${data.afterRevision} 版改稿仍可找回。`
        original.append(button,note)
      }
      const episode=data.target.episode
      for (let n=0;n<plan.corrections.length;n++)
        if (n!==index && plan.corrections[n].episode===episode && !loaded.has(n)) load(n).catch(()=>{})
    } catch(e) {
      if (!current()) return
      view.textContent=''
      why.textContent=''
      version.textContent=''
      original.replaceChildren()
      alert.textContent=e instanceof TypeError ? '没收到版本记录，请重新打开核对。' : e.message
    }
  }
  select.onchange=show
  return show
}
