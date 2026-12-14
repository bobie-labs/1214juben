import { startPreview } from './host.mjs'
import { openShelf } from './shelf.mjs'

const [bin, root] = process.argv.slice(2)
if (!bin || !root) throw new Error('请指定受验作品库程序和已有的本机作品目录。')
const shelf = await openShelf(bin, root)
const preview = await startPreview({ shelf })
console.log('漫剧工坊', preview.origin)
process.once('SIGINT', preview.close)
process.once('SIGTERM', preview.close)
