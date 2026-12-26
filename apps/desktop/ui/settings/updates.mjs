import { dialog, esc, modal } from '../shell/common.mjs'
import { update } from '../bridge/assistant.mjs'
import { updateMessage, versionName } from './update-core.mjs'

const text = value => typeof value === 'string' ? value : ''

function manifestView(manifest) {
  const version = manifest.latest ?? manifest.version ?? manifest
  const changes = text(version.change_scope) || text(version.changes) || '改动范围由版本清单提供。'
  const digest = text(version.artifact_sha256) || '清单未提供安装包 SHA256。'
  return `<div class="update-summary"><h3>${esc(versionName(version))}</h3>
    <p>${esc(changes)}</p><p>SHA256：<code>${esc(digest)}</code></p>
    <button class="button" data-download ${version.artifact_sha256 ? '' : 'disabled'}>下载并校验</button>
    <p role="status"></p><p role="alert"></p></div>`
}

export async function updates(request = update) {
  modal('检查更新','<section class="update-panel" aria-live="polite"><p>正在读取服务端版本清单…</p></section>')
  const panel = dialog.querySelector('.update-panel')
  try {
    const manifest = await request({ action:'manifest' })
    if (!panel.isConnected || !dialog.open) return
    panel.innerHTML = manifestView(manifest)
    const button = panel.querySelector('[data-download]')
    if (!button) return
    button.onclick = async () => {
      button.disabled = true
      const status = panel.querySelector('[role=status]')
      const alert = panel.querySelector('[role=alert]')
      status.textContent = '正在下载并校验…'
      alert.textContent = ''
      try {
        const result = await request({ action:'download', version:manifest.latest?.version ?? manifest.version })
        const message = updateMessage(result)
        if (result.status === 'rolled_back' || result.status === 'failed') alert.textContent = message
        else status.textContent = message || '安装包已通过 SHA256 校验。'
      } catch (error) { alert.textContent = error.message }
      finally { button.disabled = false }
    }
  } catch (error) {
    if (panel.isConnected) panel.innerHTML = `<p role="alert">${esc(error.message)}</p>`
  }
}
