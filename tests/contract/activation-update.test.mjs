import assert from 'node:assert/strict'
import { test } from 'node:test'
import { activationProjection, activationState } from '../../apps/desktop/ui/settings/activation-core.mjs'
import { balanceLabel } from '../../apps/desktop/ui/settings/balance-core.mjs'
import { updateUnavailable } from '../../apps/desktop/ui/settings/update-core.mjs'

test('桌面激活状态只接受服务端明确的 active 事实', () => {
  assert.equal(activationState({ enabled:true, activated:true }), 'active')
  assert.equal(activationState({ enabled:true, activation_state:'active' }), 'active')
  assert.equal(activationState({ enabled:true, activated:false }), 'inactive')
  assert.equal(activationState({ enabled:false, activated:true }), 'unknown')
  assert.equal(activationState({ activated:true }), 'active')
  assert.equal(activationState(null), 'unknown')
  assert.deepEqual(activationProjection({ activation_state:'unactivated' }), {
    state:'inactive', blocked:true, label:'未激活', message:'尚未激活，请输入服务端发放的兑换码。',
  })
  assert.deepEqual(activationProjection(undefined), {
    state:'unknown', blocked:false, label:'激活状态未知', message:'暂时读不到服务端激活状态，请稍后重试。',
  })
  assert.equal(activationProjection({ enabled:false, activated:true }).blocked, false)
})

test('余额只投影服务端积分，未知不冒充零', () => {
  assert.equal(balanceLabel({ balance:200_000_000 }), '2,000 积分')
  assert.equal(balanceLabel({ balance:null }), '未知')
  assert.equal(balanceLabel({ balance_tokens:999 }), '未知')
})

test('版本服务未接入时明确提示，不调用不存在的更新接口', () => {
  assert.equal(updateUnavailable(), '版本服务尚未接入，当前版本保持不变。')
})

test('激活窗拦截 Esc，服务不可用可重试读回并在恢复后进入', async () => {
  const nodes = new Map()
  const app = {}
  const dialog = {
    open:false,
    oncancel:null,
    set innerHTML(value) { this.body = value },
    querySelector(selector) { return nodes.get(selector) ?? null },
    showModal() { this.open = true },
    close() { this.open = false },
  }
  const dismiss = { onclick:null }
  const retry = { disabled:false, onclick:null }
  const submit = { disabled:false }
  const alert = { textContent:'', querySelector(){ return null } }
  const form = {
    elements:{ voucher:{ value:'' } },
    querySelector(selector) { return selector === 'button' ? submit : null },
    onsubmit:null,
  }
  nodes.set('#app', app)
  nodes.set('dialog', dialog)
  nodes.set('#dismiss', dismiss)
  nodes.set('[data-retry]', retry)
  nodes.set('form', form)
  nodes.set('[role=alert]', alert)
  globalThis.document = { querySelector: selector => nodes.get(selector) ?? null }
  try {
    const { requireActivation } = await import('../../apps/desktop/ui/settings/credits.mjs')
    let reads = 0
    const read = async () => {
      reads++
      if (reads === 1) return { activated:false }
      return { activated:true }
    }
    const gate = requireActivation(read)
    await Promise.resolve()
    assert.equal(dialog.open, true)
    let prevented = false
    dialog.oncancel({ preventDefault(){ prevented = true } })
    assert.equal(prevented, true, 'Esc 不得关闭激活窗')
    assert.equal(dialog.open, true)
    await retry.onclick()
    assert.equal(reads, 2, '重试动作重新读取服务端激活事实')
    assert.equal(dialog.open, false, '只有恢复为 active 才关闭激活窗')
    assert.deepEqual(await gate, {
      activated:true, state:'active', blocked:false, label:'已激活', message:''
    })
  } finally {
    delete globalThis.document
  }
})

test('服务不可用时允许本机作品离线重入并保留未知状态', async () => {
  const { requireActivation } = await import('../../apps/desktop/ui/settings/credits.mjs')
  const result = await requireActivation(async () => { throw new Error('积分服务暂时无法响应') })
  assert.deepEqual(result, {
    state:'unknown', blocked:false, label:'激活状态未知',
    message:'积分服务暂时无法响应本机稿件仍可阅读、修改。'
  })
})
