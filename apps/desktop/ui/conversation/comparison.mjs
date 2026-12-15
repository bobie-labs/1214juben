import { dialog, esc } from '../shell/common.mjs'
import { amount } from '../settings/credits.mjs'
import { comparison, stream } from '../bridge/assistant.mjs'
import { audience, reportForm, reportData } from './audience.mjs'

const letters=['A','B']
const labels=['更想追 A','更想追 B','差不多','都不想追']
const choices=[0,1,'tie','skip']
const stopped={running:'尚在写作，稍后重开查看。',stopped:'已停下，保留写到的地方。',
  unfinished:'这次没能写全两版。',interrupted:'上次写作中断，先核对用量。'}
const ended=['stopped','unfinished','interrupted']
const shown=view=>Boolean(view.decision)||ended.includes(view.state)

export function details(item) {
  if (!item || item.notSent) return '没有发出请求'
  const usage=item.usage
  const tokens=usage && Number.isFinite(usage.input) && Number.isFinite(usage.output) ? usage.input+usage.output : null
  return [
    tokens==null ? '原始 Token 待核' : '原始 '+tokens.toLocaleString('zh-CN')+' Token',
    Number.isFinite(item.elapsed) ? '耗时 '+Math.ceil(item.elapsed/1000)+' 秒' : '耗时待核',
  ].join(' · ')
}

export function chargeSummary(view) {
  const versions=view.versions ?? []
  if (versions.length && versions.every(version=>version?.notSent)) return '两版都没有发出请求'
  const charge=view.charge
  if (!charge || charge.pending || !(charge.paid>0)) return '两版实际扣分待核'
  return '两版实际扣 '+amount(charge.paid)+' 积分'+(charge.paid<charge.tokens?' · 本次扣至零':'')
}

function sheets(view) {
  const reveal=shown(view)
  const versions=view.versions ?? []
  return '<div class="two-sheets">'+letters.map((name,i)=>{
    const version=versions[i]
    const revealed=view.decision ? (i===view.versionWithMethod ? esc(view.method.title):'未加试验写法') : ''
    const usage=reveal ? details(version) : ''
    return `<article><header><strong>${name}</strong>${revealed}<small>${usage}</small></header>
      <div tabindex="0" aria-label="试写 ${name}">${esc(version?.text ?? '')}</div></article>`
  }).join('')+'</div>'+(reveal?`<p class="pair-charge">${chargeSummary(view)}</p>`:'')
}

// Stay in the technique dialog. Never publish a version just because the reader preferred it.
export function compareDrafts({key,prompt,after,revision,save},method) {
  const box=dialog.querySelector('.craft')
  box.className='tryouts'
  dialog.querySelector('h2').textContent='同题两版 · 第 '+key.part+' 集'
  const $=s=>box.querySelector(s)
  const active=()=>box.isConnected && dialog.open
  const notice=text=>{if(active()) $('[role=alert]').textContent=text}
  let stop, busy=false
  dialog.addEventListener('close',()=>stop?.abort(),{once:true})
  function paint(html) {
    box.innerHTML=html+'<p role="alert"></p>'
    dialog.scrollTop=0
  }
  async function run(fn) {
    if (!active() || busy) return
    const controls=[...box.querySelectorAll('textarea,button,input')].filter(b=>!b.disabled)
    controls.forEach(b=>{b.disabled=true})
    busy=true
    notice('')
    try {await fn()}
    catch (e) {notice(e instanceof TypeError?'连接中断，请从「换个写法」重开对照。':e.message)}
    finally {
      controls.forEach(b=>{b.disabled=false})
      busy=false
    }
  }
  const load=operation=>comparison({...key,action:'status',operation})
  function feedback(view) {
    paint(reportForm())
    $('[data-cancel]').onclick=()=>display(view)
    const form=$('form')
    form.onsubmit=e=>{
      e.preventDefault()
      const report=reportData(form)
      run(async()=>{
        display(await comparison({...key,action:'observe',operation:view.operation,position:view.audience.length,report}))
        if (active()) $('.responses').scrollIntoView({block:'nearest'})
      })
    }
    $('input').focus()
  }
  function display(view) {
    if (!active()) return
    if (!view) return paint('<p>还没有本集的对照稿。回到「换个写法」选一种试试。</p>')
    const {state,operation,decision,method,stale,applied}=view
    const choose=state==='written'
    const canSave=Number.isInteger(decision?.choice) && !applied && !stale && !view.newer
    const message=choose?'先读两版，你更想接着看哪一版？':stopped[state] ?? '已记下你的选择 · '+labels[choices.indexOf(decision.choice)]
    paint(`<div class="trial-history">
        ${view.older?'<button class="mini" data-past>上一组</button>':''}
        <small>${new Date(view.created).toLocaleString('zh-CN')} · ${view.newer?'历史试写，只供回看':'最近一次试写'}</small>
        ${view.newer?'<button class="mini" data-forward>下一组</button>':''}</div>
      <div class="pair-title"><strong>${message}</strong><span>${esc(view.prompt)}</span></div>
      ${sheets(view)}
      ${choose?`<label>最抓人或最想跳过的是哪一句？（可不填）
        <textarea maxlength="600" rows="2" placeholder="留给自己，回头看花的功夫值不值。"></textarea></label>
        <div class="pair-options">${labels.map((text,i)=>'<button data-pick="'+i+'">'+text+'</button>').join('')}</div>
        <small>选完揭晓写法和用量。只记录这次选择，不会改稿。</small>`:''}
      ${decision?`<p>${esc(decision.note)}</p><small>${esc(method.source)} · 第 ${method.version} 版</small>`:''}
      ${applied?'<p>已采用，本集已保存。</p>':stale?'<p>原稿后来有改动，试写稿仅供参考。</p>':''}
      ${canSave?`<div class="choices"><small>采用后更换整页，旧稿可从历史版本恢复。</small>
        <button class="button" data-adopt>采用 ${letters[decision.choice]} 稿</button></div>`:''}
      ${decision?audience(view.audience):''}`)
    if(view.older) $('[data-past]').onclick=()=>run(async()=>display(await load(view.older)))
    if(view.newer) $('[data-forward]').onclick=()=>run(async()=>display(await load(view.newer)))
    if(decision) $('[data-note]').onclick=()=>feedback(view)
    for(const b of box.querySelectorAll('[data-pick]')) b.onclick=()=>run(async()=>{
      display(await comparison({...key,operation,action:'decide',choice:choices[Number(b.dataset.pick)],note:$('textarea').value}))
    })
    if(canSave) $('[data-adopt]').onclick=()=>run(async()=>{
      const saved=await comparison({...key,operation,action:'adopt'})
      if(active()) dialog.close()
      save(saved)
    })
  }
  async function write(text) {
    const operation=crypto.randomUUID()
    stop=new AbortController()
    paint('<p role="status">正在准备 A 稿…</p>'+sheets({versions:[]})+'<button class="mini" data-abort>停一下</button>')
    const output=box.querySelectorAll('.two-sheets article>div')
    $('[data-abort]').onclick=()=>stop.abort()
    let problem
    try {
      await stream({...key,prompt:text,kind:'compare',after,revision,operation,
        method:{id:method.id,version:method.version}},(delta,n)=>{
        if (!active()) return
        $('[role=status]').textContent='正在写 '+letters[n]+' 稿…'
        const el=output[n]
        const follow=el.scrollHeight-el.clientHeight-el.scrollTop<80
        el.append(delta)
        if(follow) el.scrollTop=el.scrollHeight
      },stop.signal)
    } catch(e) {problem=e.name==='AbortError'?'已请求停止，已发出的部分仍计用量。':e.message}
    finally {
      stop=null
      if(active()) $('[data-abort]').remove()
    }
    if(!active()) return
    const view=await load()
    if (view?.operation===operation) display(view)
    else paint('<p>没能核对这次试写。保留了原稿，请重新打开。</p>')
    if(problem) notice(problem)
  }
  if (!method) {
    paint('<p>正在读本集最近一次试写…</p>')
    run(async()=>display(await load()))
    return
  }
  paint(`<p class="pair-intro">两次都用本集原稿和你这句话。一版试试「${esc(method.title)}」，另一版不加这条写法。先不告诉你哪版用了。</p>
    <label>给两版同一个要求<textarea rows="4" maxlength="8000"></textarea></label>
    <small>按两次实际用量扣积分。关闭窗口会停止后续请求。可以回看历次试写，只有最近一组能直接采用。</small>
    <div class="choices"><button class="button" data-start>开始试写 · 两次调用</button></div>`)
  $('textarea').value=prompt
  $('[data-start]').onclick=()=>run(async()=>{
    const text=$('textarea').value.trim()
    if(!text) return notice('说一句想看的戏，两版都按这句写。')
    await write(text)
  })
}
