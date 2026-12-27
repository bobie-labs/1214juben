export function activationState(info) {
  if (!info || typeof info !== 'object') return 'unknown'
  if (info.enabled === false) return 'unknown'
  if (typeof info.activation_state === 'string') return info.activation_state === 'active' ? 'active' : 'inactive'
  if (typeof info.activated === 'boolean') return info.activated ? 'active' : 'inactive'
  return 'unknown'
}
export function activationProjection(info) {
  const state = activationState(info)
  if (state === 'active') return { state, blocked:false, label:'已激活', message:'' }
  if (state === 'inactive') return { state, blocked:true, label:'未激活', message:'尚未激活，请输入服务端发放的兑换码。' }
  return { state:'unknown', blocked:false, label:'激活状态未知', message:'暂时读不到服务端激活状态，请稍后重试。' }
}
