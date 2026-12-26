import { dialog, esc, modal } from '../shell/common.mjs'
import { credits } from '../bridge/assistant.mjs'
import { activationProjection, activationState } from './activation-core.mjs'
import { balanceLabel } from './balance-core.mjs'

const format = new Intl.NumberFormat('zh-CN')
const amountFormat = new Intl.NumberFormat('zh-CN',{maximumFractionDigits:5})
export const amount = tokens => tokens == null ? '未知' : amountFormat.format(tokens / 100_000)
const tokenAmount = tokens => tokens == null ? '未知' : format.format(tokens)+' Token'
const when = time => new Date(time).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})

export function notSent(t) {
  return !!t.meta?.notSent
}

export function creditNotice(t) {
  if (!notSent(t)) return
  const line = t.state === 'inactive' ? '请先绑定这台电脑。' :
    t.state === 'exhausted' ? '积分已用完，可继续手写。' : '上一次用量还在核对。'
  return line+'未发出新请求。<button class="mini" data-guide="wallet">积分与兑换</button>'
}

export async function requireActivation(read = () => credits(), redeem = code => credits(code)) {
  let current
  let initialError = ''
  try { current = await read() }
  catch (error) { initialError = error.message || '服务端激活状态读取失败。' }
  if (initialError) return {
    state:'unknown', blocked:false, label:'激活状态未知',
    message:initialError+'本机稿件仍可阅读、修改。'
  }
  const projection = activationProjection(current)
  if (!projection.blocked) return { ...current, ...projection }
  return new Promise(resolve => {
    modal('激活本机', `<section class="wallet activation" aria-live="polite">
      <p>${projection.message}</p>
      <button class="mini" type="button" data-retry>重试读取激活状态</button>
      <form><label>兑换码<input name="voucher" type="password" autocomplete="off" required maxlength="64" placeholder="输入服务端发放的兑换码"></label>
        <button class="button">激活</button></form>
      <p role="alert">${esc(initialError)}</p>
    </section>`)
    dialog.oncancel = event => event.preventDefault()
    dialog.querySelector('#dismiss').onclick = event => event.preventDefault()
    const form = dialog.querySelector('form')
    const retry = dialog.querySelector('[data-retry]')
    const alert = dialog.querySelector('[role=alert]')
    const finish = result => {
      if (activationState(result) !== 'active') {
        alert.textContent = activationProjection(result).message
        return
      }
      dialog.close()
      dialog.oncancel = null
      resolve({ ...result, ...activationProjection(result) })
    }
    retry.onclick = async () => {
      if (retry.disabled) return
      retry.disabled = true
      alert.textContent = '正在重新读取服务端激活状态…'
      try { finish(await read()) }
      catch (error) { alert.textContent = error.message || '服务端激活状态读取失败，请稍后重试。' }
      finally { retry.disabled = false }
    }
    form.onsubmit = async event => {
      event.preventDefault()
      const button = form.querySelector('button')
      if (button.disabled) return
      button.disabled = true
      alert.textContent = '正在向服务端核对激活状态…'
      try {
        const result = await redeem(form.elements.voucher.value.trim())
        if (activationState(result) !== 'active') throw new Error('服务端尚未确认这台电脑已激活。')
        dialog.close()
        dialog.oncancel = null
        resolve({ ...result, ...activationProjection(result) })
      } catch (error) {
        alert.textContent = error.message || '激活失败，请稍后重试。'
      } finally { button.disabled = false }
    }
  })
}

export async function wallet() {
  modal('积分与兑换','<div class="wallet" aria-live="polite"><p>正在核对本机余额…</p></div>')
  const panel = dialog.querySelector('.wallet')
  async function show(code) {
    try {
      const info = await credits(code)
      if (!panel.isConnected || !dialog.open) return
      if (activationProjection(info).state === 'unknown') {
        panel.innerHTML = '<p>暂时读不到服务端激活与余额状态。保存在本机的稿件仍能阅读、修改。</p>'
        return
      }
      const added = info.added == null ? '' : info.added ? '本次到账 '+amount(info.added)+' 积分' : '本机已兑换过此码，余额未重复增加'
      const state = info.pending==='running' ? '有一笔用量正在确认。' : info.pending ? '上一笔用量待核，已暂停新调用。' : ''
      const rows = (Array.isArray(info.last) ? info.last : []).map(r => `<li>
        <span>${when(r.started)} · ${r.route==='backup'?'备用':'主力'}</span>
        <strong>${r.state==='settled'?'−'+tokenAmount(r.paid):'待核'}</strong>
        ${r.state==='settled'?`<small>输入 ${tokenAmount(r.input)}　输出 ${tokenAmount(r.output)}
          ${r.paid < r.input+r.output ? ' · 本次扣至零' : ''}</small>`:''}
      </li>`).join('')
      panel.innerHTML = `<div class="balance">
        <span>${activationState(info)==='active'?'本机余额':'尚未激活'}</span>
        <div><b>${balanceLabel(info)}</b></div>
        <small>${added || '以服务端余额读回为准'}</small>
      </div>
      <p>${state}余额、档位和用量均以服务端读回为准；缓存命中按 0 计量。余额不足仍可手写。</p>
      <form><label>兑换码<input name="voucher" type="password" autocomplete="off" required maxlength="64" placeholder="在这台电脑上绑定并充值"></label>
        <button class="button">兑换服务端发放的兑换码</button></form>
      <p role="alert"></p>
      ${rows ? `<h3>最近用量</h3><ul>${rows}</ul>`:''}`
      const form = panel.querySelector('form')
      form.onsubmit = e => {
        e.preventDefault()
        const button = form.querySelector('button')
        if (button.disabled) return
        button.disabled = true
        show(form.elements.voucher.value.trim()).finally(()=>{button.disabled=false})
      }
    } catch (e) {
      if (!panel.isConnected) return
      const warn = panel.querySelector('[role="alert"]')
      if (warn) warn.textContent = e.message
      else panel.innerHTML = '<p>'+esc(e.message)+'</p>'
    }
  }
  await show()
}
