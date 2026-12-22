import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'
import { relative, sep } from 'node:path'

const apps = fileURLToPath(new URL('../../apps/', import.meta.url))

function owner(url) {
  if (!url?.startsWith('file:')) return
  const [app, layer] = relative(apps, fileURLToPath(url)).split(sep)
  if (app !== '..') return { app, layer }
}

registerHooks({
  resolve(specifier, context, next) {
    const result = next(specifier, context)
    const from = owner(context.parentURL)
    const to = owner(result.url)
    if (from && to && from.app !== to.app) {
      throw new Error('G05 禁止跨应用导入 ' + context.parentURL + ' -> ' + result.url)
    }
    if (from?.app === 'desktop') {
      const forbidden =
        (from.layer === 'planning' && (to?.app !== 'desktop' || to.layer !== 'planning')) ||
        (from.layer === 'agent' && to?.layer === 'ui') ||
        (from.layer === 'ui' && to?.app === 'desktop' && !['ui', 'planning'].includes(to.layer))
      if (forbidden) throw new Error('G05 桌面分层越界 ' + context.parentURL + ' -> ' + result.url)
    }
    return result
  },
})
