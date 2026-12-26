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

export function updateProjection(result) {
  if (!result || typeof result !== 'object') return { state:'unknown', message:'版本服务返回了无法识别的结果。' }
  if (result.status === 'rolled_back') return { state:'rolled_back', message:updateMessage(result) }
  if (result.status === 'failed') return { state:'failed', message:updateMessage(result) }
  return { state:'ready', message:updateMessage(result) }
}

export function manifestProjection(manifest) {
  const version = manifest?.latest ?? manifest?.version ?? manifest
  if (!version || typeof version !== 'object') {
    return { version:'未知版本', changes:'版本清单无法识别。', digest:'清单未提供安装包 SHA256。', downloadable:false, release:null }
  }
  return {
    version:versionName(version),
    changes:typeof version.change_scope === 'string' ? version.change_scope :
      typeof version.changes === 'string' ? version.changes : '改动范围由版本清单提供。',
    digest:typeof version.artifact_sha256 === 'string' ? version.artifact_sha256 : '清单未提供安装包 SHA256。',
    downloadable:typeof version.artifact_sha256 === 'string' && version.artifact_sha256.length > 0,
    release:typeof version.version === 'string' ? version.version : null,
  }
}
