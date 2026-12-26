export function activationState(info) {
  if (!info || typeof info !== 'object') return 'unknown'
  if (typeof info.activation_state === 'string') return info.activation_state === 'active' ? 'active' : 'inactive'
  if (typeof info.activated === 'boolean') return info.activated ? 'active' : 'inactive'
  return 'unknown'
}
