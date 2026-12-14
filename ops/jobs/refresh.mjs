import { openArchive } from '../../apps/research/adapters/archive.mjs'
import { collect } from '../../apps/research/analysis/desk.mjs'
import { observe } from '../../apps/research/analysis/observations.mjs'

const [root, flag] = process.argv.slice(2)
if (!root || (flag && flag !== '--force')) throw new Error('请指定独立的研究资料目录，可选 --force 复查当日榜单')
const archive = openArchive(root)
try {
  const attempts = await collect(archive, { force: Boolean(flag) })
  const profiles = attempts.filter(entry=>entry.id.startsWith('season/'))
  const missing = profiles.filter(item=>item.result==='failed').length
  if (profiles.length) console.log('核对红果分季简介',profiles.length,'条，未核到',missing,'条')
  if (missing) {
    process.exitCode=1
    for (const item of profiles.filter(p=>p.result==='failed')) console.warn(item.id,item.cause)
  }
  for (const market of ['CN', 'NA', 'EN']) {
    for (const board of observe(archive, market)) {
      const { result } = attempts.find(a => a.id === board.id)
      console.log(market, board.name, result, board.status, board.day ?? '—', board.rows?.length ?? 0,
        board.cause ?? board.scope)
      if (!['current', 'no_chart'].includes(board.status)) process.exitCode = 1
    }
  }
} finally {
  archive.close()
}
