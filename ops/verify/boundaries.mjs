import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'
import { relative, sep } from 'node:path'

const apps = fileURLToPath(new URL('../../apps/', import.meta.url))

function owner(url) {
  if (!url?.startsWith('file:')) return
  const [app] = relative(apps, fileURLToPath(url)).split(sep)
  if (app !== '..') return app
}

registerHooks({
  resolve(specifier, context, next) {
    const result = next(specifier, context)
    const from = owner(context.parentURL)
    const to = owner(result.url)
    if (from && to && from !== to) {
      throw new Error('G05 禁止跨应用导入 ' + context.parentURL + ' -> ' + result.url)
    }
    return result
  },
})
