const text = value => typeof value === 'string' ? value : ''

export function versionName(value) {
  return text(value?.version) || text(value?.commit_sha) || '未知版本'
}

export function updateMessage(result) {
  if (!result || typeof result !== 'object') return '版本服务返回了无法识别的结果。'
  if (result.status === 'rolled_back') return result.message || '更新失败，已回滚到上一版本。'
  if (result.status === 'failed') return result.message || '更新失败，当前版本保持不变。'
  return result.message || ''
}
