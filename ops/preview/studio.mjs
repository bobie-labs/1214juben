import { startPreview } from './host.mjs'
import { openShelf } from './shelf.mjs'
import { openAssistant } from './assistant.mjs'
import { parsePreviewArgs } from './options.mjs'

const { bin, root, researchDir, gateway, device } = parsePreviewArgs(process.argv.slice(2))
if (!bin || !root) throw new Error('请指定受验作品库程序和已有的本机作品目录。')
const shelf = await openShelf(bin, root)
const assistant = await openAssistant(shelf, root, researchDir, undefined, gateway ? { origin: gateway, device } : undefined)
const preview = await startPreview({ shelf, agent:assistant.agent, credits:assistant.credits })
console.log('漫剧工坊', preview.origin)
let stopping
function shutdown() {
  stopping ??= preview.close().then(()=>assistant.close())
  return stopping
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
