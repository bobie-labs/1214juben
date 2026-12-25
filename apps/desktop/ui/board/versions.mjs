import { dialog, esc, modal, targetLabel } from '../shell/common.mjs'
import { shelf } from '../bridge/api.mjs'
import { mapHistoryText, parseMap } from '../../planning/story-map-core.mjs'
import { mapDisplayText } from '../../planning/episode-plan-core.mjs'
import { analyzeImpact } from '../../planning/impact-core.mjs'

export async function versions(target, revision, apply, focus, currentText) {
  const history = await shelf('history', { target })
  if (!history.length) throw new Error('第一次保存后，这里会留下可恢复的版本。')
  const list = [...history].reverse()
  const latest = Math.max(...list.map(r => r.base + 1))
  const note = target.episode
    ? '恢复会把整集换成所选版本，并新存一个版本；当前稿仍可找回。'
    : '恢复后会多存一个版本，原稿仍可找回。'
  const newer = latest > revision.number
    ? `<p class="muted" data-newer>之后又保存了第 ${latest} 版。恢复前会按最新版本核对，不会覆盖那次修改。</p>`
    : ''
  let picked = 0
  if (focus) {
    picked = list.findIndex(r => r.operation === focus.operation && r.base + 1 === focus.revision)
    if (picked < 0) throw new Error('这一集的历史版本里没有这次修正前的原稿，请重新打开核对。')
  }
  modal('历史版本', `<form>
    <label>${esc(targetLabel(target))}<select name="version">${list.map((r, i) =>
      `<option value="${i}"${i === picked ? ' selected' : ''}>第 ${r.base+1} 版${r.base+1 === revision.number ? ' · 当前打开' : ''}${r.base+1 === latest ? ' · 最新版' : ''}${r.restored_from ? '　从第 '+r.restored_from+' 版恢复' : ''}</option>`
    ).join('')}</select></label>
    <p class="muted" data-current>当前打开的是第 ${revision.number} 版。</p>
    ${newer}
    ${target.document === 'map' ? '<p class="muted" data-restore-impact>正在核对恢复这一版会影响哪些明确引用…</p>' : ''}
    <pre class="version-text"></pre>
    <p class="muted">${note}</p>
    <p role="alert"></p>
    <button class="button" disabled>恢复这一版</button>
  </form>`)
  const form = dialog.querySelector('form')
  const select = form.elements.version
  const output = form.querySelector('pre')
  const confirm = form.querySelector('button')
  const error = form.querySelector('[role=alert]')
  const impactNode = form.querySelector('[data-restore-impact]')
  let request = 0
  async function show() {
    const id = ++request
    const entry = list[select.value]
    confirm.disabled = true
    error.textContent = ''
    output.textContent = '正在读取…'
    if (impactNode) impactNode.textContent = '正在核对恢复这一版会影响哪些明确引用…'
    try {
      const page = await shelf('lookup', { target, operation:entry.operation })
      if (request !== id || !form.isConnected) return
      output.textContent = target.document === 'map'
        ? (mapDisplayText(page.text, target.project) || mapHistoryText(page.text, target.project))
        : page.text
      if (target.document === 'map') {
        try {
          const afterDoc = parseMap(page.text, target.project)
          const [manuscripts, episodes] = await Promise.all([
            shelf('manuscripts', { project:target.project }),
            shelf('episodes', { project:target.project }),
          ])
          const report = analyzeImpact({
            project:target.project, season:target.season ?? 1,
            beforeText:typeof currentText === 'string' ? currentText : '',
            afterDoc,
            manuscripts:[...episodes, ...manuscripts].filter(one => one.project_version != null).map(one => ({
              target:one.target, operation:one.operation, revision:one.base + 1,
              references:one.references ?? [],
            })),
          })
          if (request !== id || !form.isConnected) return
          impactNode.textContent = report.counts.changed || report.counts.affected
            ? `恢复这一版会影响 ${report.counts.affected} 项依赖计划（改动 ${report.counts.changed} 项条目），涉及 ${report.counts.manuscripts} 份正式稿；有 ${report.counts.stale} 条依据版本差异待处理。旧稿和其他篇章不会自动改写。`
            : '恢复这一版没有触发已登记的明确引用或依赖计划。恢复会新存一个版本，当前稿仍可找回。'
        } catch {
          if (request !== id || !form.isConnected) return
          impactNode.textContent = '暂时没能核对这一版的明确引用影响；仍可恢复，原稿会保留。'
        }
      }
      confirm.disabled = page.revision.number === revision.number
    } catch (e) {
      if (request !== id || !form.isConnected) return
      output.textContent = ''
      error.textContent = e.message
    }
  }
  select.onchange = show
  form.onsubmit = e => {
    e.preventDefault()
    if (!confirm.disabled) {
      dialog.close()
      apply(list[select.value].base + 1)
    }
  }
  await show()
}

export function compare(current, proposal, choose) {
  modal('原稿有更新', `<p>另一处先保存了新版本。两份文字都在，请选一份继续编辑。</p>
    <h3>当前已保存</h3><pre class="version-text">${esc(current.text)}</pre>
    <h3>这次的修改</h3><pre class="version-text">${esc(proposal)}</pre>
    <p role="alert"></p>
    <div class="choices"><button class="mini" id="saved">回到已保存的版本</button>
    <button class="mini" id="mine">继续编辑我的修改</button></div>`)
  for (const id of ['saved', 'mine']) {
    dialog.querySelector('#'+id).onclick = () => {
      try {
        choose(id)
        dialog.close()
      } catch (error) {
        dialog.querySelector('[role=alert]').textContent = error.message
      }
    }
  }
}
