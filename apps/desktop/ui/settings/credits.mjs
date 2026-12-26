import { dialog, esc, modal } from '../shell/common.mjs'
import { credits } from '../bridge/assistant.mjs'
import { activationProjection, activationState } from './activation-core.mjs'

const format = new Intl.NumberFormat('zh-CN',{maximumFractionDigits:5})
export const amount = tokens => format.format(tokens/100_000)
const tokens = value => value == null ? '未知' : new Intl.NumberFormat('zh-CN').format(value)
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
  let current, initialError = ''
  try { current = await read() }
  catch (error) { initialError = error.message }
  if (activationState(current) === 'active') return current
  return new Promise(resolve => {
    const render = (message = '') => {
      modal('激活本机', `<section class="wallet activation" aria-live="polite">
        <p>首次使用前，请输入服务端发放的兑换码绑定这台电脑。</p>
        <form><label>兑换码<input name="voucher" type="password" autocomplete="off" required maxlength="64" placeholder="输入兑换码"></label>
          <button class="button">激活</button></form>
        <p role="alert">${esc(message)}</p>
      </section>`)
      const form = dialog.querySelector('form')
      form.onsubmit = async event => {
        event.preventDefault()
        const button = form.querySelector('button')
        if (button.disabled) return
        button.disabled = true
        try {
          const result = await redeem(form.elements.voucher.value.trim())
          if (activationState(result) !== 'active') throw new Error('服务端尚未确认这台电脑已激活。')
          dialog.close()
          resolve(result)
        } catch (error) {
          if (dialog.open) form.querySelector('[role=alert]').textContent = error.message
        } finally { button.disabled = false }
      }
    }
    render(initialError)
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
      const addedTokens = info.added_tokens ?? info.added
      const added = addedTokens == null ? '' : addedTokens ? '本次到账 '+tokens(addedTokens)+' Token' : '本机已兑换过此码，余额未重复增加'
      const state = info.pending==='running' ? '有一笔用量正在确认。' : info.pending ? '上一笔用量待核，已暂停新调用。' : ''
      const balance = info.balance_tokens ?? info.balance
      const tier = info.grant_tokens == null ? '' : '本次档位 '+tokens(info.grant_tokens)+' Token'
      const rows = (Array.isArray(info.last) ? info.last : []).map(r => `<li>
        <span>${when(r.started)} · ${r.route==='backup'?'备用':'主力'}</span>
        <strong>${r.state==='settled'?'−'+amount(r.paid)+' 分':'待核'}</strong>
        ${r.state==='settled'?`<small>输入 ${format.format(r.input)}　输出 ${format.format(r.output)} Token
          ${r.paid < r.input+r.output ? ' · 本次扣至零' : ''}</small>`:''}
      </li>`).join('')
      panel.innerHTML = `<div class="balance">
        <span>${activationState(info)==='active'?'本机余额':'尚未激活'}</span>
        <div><b>${tokens(balance)}</b> Token</div>
        <small>${added || tier || '以服务端余额读回为准'}</small>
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
