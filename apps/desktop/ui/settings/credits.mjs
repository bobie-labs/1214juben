import { dialog, esc, modal } from '../shell/common.mjs'
import { credits } from '../bridge/assistant.mjs'

const format = new Intl.NumberFormat('zh-CN',{maximumFractionDigits:5})
export const amount = tokens => format.format(tokens/100_000)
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

export async function wallet() {
  modal('积分与兑换','<div class="wallet" aria-live="polite"><p>正在核对本机余额…</p></div>')
  const panel = dialog.querySelector('.wallet')
  async function show(code) {
    try {
      const info = await credits(code)
      if (!panel.isConnected || !dialog.open) return
      if (!info.enabled) {
        panel.innerHTML = '<p>尚未连接积分服务。保存在本机的稿件仍能阅读、修改。</p>'
        return
      }
      const added = info.added == null ? '' : info.added ? '已增加 '+amount(info.added)+' 积分' : '本机已兑换过此码，余额不重复增加'
      const state = info.pending==='running' ? '有一笔用量正在确认。' : info.pending ? '上一笔用量待核，已暂停新调用。' : ''
      const rows = info.last.map(r => `<li>
        <span>${when(r.started)} · ${r.route==='backup'?'备用':'主力'}</span>
        <strong>${r.state==='settled'?'−'+amount(r.paid)+' 分':'待核'}</strong>
        ${r.state==='settled'?`<small>输入 ${format.format(r.input)}　输出 ${format.format(r.output)} Token
          ${r.paid < r.input+r.output ? ' · 本次扣至零' : ''}</small>`:''}
      </li>`).join('')
      panel.innerHTML = `<div class="balance">
        <span>${info.activated?'本机余额':'尚未激活'}</span>
        <div><b>${amount(info.balance)}</b> 积分</div>
        <small>${added || '永久有效，可叠加'}</small>
      </div>
      <p>${state}每 10 万 Token 用 1 积分，含缓存命中。余额不足仍可手写。</p>
      <form><label>兑换码<input name="voucher" type="password" autocomplete="off" required maxlength="64" placeholder="在这台电脑上绑定并充值"></label>
        <button class="button">兑换 2,000 积分</button></form>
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
