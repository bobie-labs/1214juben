import assert from 'node:assert/strict'
import { test } from 'node:test'
import { activationProjection, activationState } from '../../apps/desktop/ui/settings/activation-core.mjs'
import { manifestProjection, updateMessage, updateProjection } from '../../apps/desktop/ui/settings/update-core.mjs'

test('桌面激活状态只接受服务端明确的 active 事实', () => {
  assert.equal(activationState({ enabled:true, activated:true }), 'active')
  assert.equal(activationState({ enabled:true, activation_state:'active' }), 'active')
  assert.equal(activationState({ enabled:true, activated:false }), 'inactive')
  assert.equal(activationState({ enabled:false, activated:true }), 'active')
  assert.equal(activationState({ activated:true }), 'active')
  assert.equal(activationState(null), 'unknown')
  assert.deepEqual(activationProjection({ activation_state:'unactivated' }), {
    state:'inactive', blocked:true, message:'尚未激活，请输入服务端发放的兑换码。',
  })
  assert.deepEqual(activationProjection(undefined), {
    state:'unknown', blocked:true, message:'暂时读不到服务端激活状态，请稍后重试。',
  })
})

test('更新失败和回滚只展示服务端结果，不冒充成功', () => {
  assert.equal(updateMessage({ status:'rolled_back' }), '更新失败，已回滚到上一版本。')
  assert.equal(updateMessage({ status:'failed', message:'SHA256 校验失败。' }), 'SHA256 校验失败。')
  assert.equal(updateMessage({ status:'ready', message:'已完成安装。' }), '已完成安装。')
  assert.equal(updateMessage(undefined), '版本服务返回了无法识别的结果。')
  assert.deepEqual(updateProjection({ status:'rolled_back' }), {
    state:'rolled_back', message:'更新失败，已回滚到上一版本。',
  })
  assert.deepEqual(updateProjection({ status:'failed', message:'安装包 SHA256 不匹配。' }), {
    state:'failed', message:'安装包 SHA256 不匹配。',
  })
  assert.deepEqual(manifestProjection({ latest:{version:'1.2.3', change_scope:'修复保存', artifact_sha256:'abc'} }), {
    version:'1.2.3', changes:'修复保存', digest:'abc', downloadable:true, release:'1.2.3',
  })
  assert.equal(manifestProjection({ latest:{version:'1.2.3'} }).downloadable, false)
})
