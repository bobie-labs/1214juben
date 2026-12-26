import assert from 'node:assert/strict'
import { test } from 'node:test'
import { activationProjection, activationState } from '../../apps/desktop/ui/settings/activation-core.mjs'
import { balanceLabel } from '../../apps/desktop/ui/settings/balance-core.mjs'
import { updateUnavailable } from '../../apps/desktop/ui/settings/update-core.mjs'

test('桌面激活状态只接受服务端明确的 active 事实', () => {
  assert.equal(activationState({ enabled:true, activated:true }), 'active')
  assert.equal(activationState({ enabled:true, activation_state:'active' }), 'active')
  assert.equal(activationState({ enabled:true, activated:false }), 'inactive')
  assert.equal(activationState({ enabled:false, activated:true }), 'active')
  assert.equal(activationState({ activated:true }), 'active')
  assert.equal(activationState(null), 'unknown')
  assert.deepEqual(activationProjection({ activation_state:'unactivated' }), {
    state:'inactive', blocked:true, label:'未激活', message:'尚未激活，请输入服务端发放的兑换码。',
  })
  assert.deepEqual(activationProjection(undefined), {
    state:'unknown', blocked:true, label:'激活状态未知', message:'暂时读不到服务端激活状态，请稍后重试。',
  })
})

test('余额只投影服务端积分，未知不冒充零', () => {
  assert.equal(balanceLabel({ balance:200_000_000 }), '2,000 积分')
  assert.equal(balanceLabel({ balance:null }), '未知')
  assert.equal(balanceLabel({ balance_tokens:999 }), '未知')
})

test('版本服务未接入时明确提示，不调用不存在的更新接口', () => {
  assert.equal(updateUnavailable(), '版本服务尚未接入，当前版本保持不变。')
})
