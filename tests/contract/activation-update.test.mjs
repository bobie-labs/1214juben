import assert from 'node:assert/strict'
import { test } from 'node:test'
import { activationState } from '../../apps/desktop/ui/settings/activation-core.mjs'
import { updateMessage } from '../../apps/desktop/ui/settings/update-core.mjs'

test('桌面激活状态只接受服务端明确的 active 事实', () => {
  assert.equal(activationState({ enabled:true, activated:true }), 'active')
  assert.equal(activationState({ enabled:true, activation_state:'active' }), 'active')
  assert.equal(activationState({ enabled:true, activated:false }), 'inactive')
  assert.equal(activationState({ enabled:false, activated:true }), 'active')
  assert.equal(activationState({ activated:true }), 'active')
  assert.equal(activationState(null), 'unknown')
})

test('更新失败和回滚只展示服务端结果，不冒充成功', () => {
  assert.equal(updateMessage({ status:'rolled_back' }), '更新失败，已回滚到上一版本。')
  assert.equal(updateMessage({ status:'failed', message:'SHA256 校验失败。' }), 'SHA256 校验失败。')
  assert.equal(updateMessage({ status:'ready', message:'已完成安装。' }), '已完成安装。')
  assert.equal(updateMessage(undefined), '版本服务返回了无法识别的结果。')
})
