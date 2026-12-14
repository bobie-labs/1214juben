import { esc } from '../shell/common.mjs'
import { goal } from '../bridge/assistant.mjs'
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
  const title=tiers.find(t=>t[0]===plan.level)?.[1]
  if (!title) return ''
  const name={prepare:'读取原稿',outline:'列本段清单',edit:'按清单修改',audit:'另开一次审读',
    publish:'保存并核对',restoring:'恢复本次原稿',restored:'原稿已恢复',complete:'已完成'}[plan.phase]
  return `<p class="finish-caption">${title} · ${name ?? '写完后执行'}${plan.total?' · 已核 '+plan.finishedItems+' / '+plan.total+' 集':''}</p>
    ${plan.work?.length?`<details open><summary>当前清单</summary><p>${esc(plan.work.join('\n'))}</p></details>`:''}`
}

export function aftercare(plan) {
  if (plan.state!=='done') return ''
  const changes=plan.modified
  return `${plan.retained?`<details><summary>为什么保留原稿</summary><p>${esc(plan.retained)}</p></details>`:''}
    ${changes?.length?`<section class="batch-diff">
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

export function connectChanges(area,plan,key,review,alert) {
  for (const button of area.querySelectorAll('[data-polish]')) {
    button.onclick=()=>review(button.dataset.polish)
  }
  const select=area.querySelector('.batch-diff select')
  if (!select) return
  const view=area.querySelector('[data-diff]')
  const why=area.querySelector('[data-why]')
  select.onchange=async()=>{
    const episode=Number(select.value)
    view.textContent='读取原稿…'
    why.textContent=''
    try {
      const data=await goal({...key,id:plan.id,action:'compare',episode})
      if (!view.isConnected || Number(select.value)!==episode) return
      why.textContent=data.work
      highlight(view,data.before,data.after)
    } catch(e) {
      if (!view.isConnected || Number(select.value)!==episode) return
      view.textContent=''
      alert.textContent=e.message
    }
  }
  select.onchange()
}
