import { openArchive } from '../../apps/research/adapters/archive.mjs'
import { refresh, observe } from '../../apps/research/analysis/observations.mjs'

const [root, flag] = process.argv.slice(2)
if (!root || (flag && flag !== '--force')) throw new Error('请指定独立的研究资料目录，可选 --force 复查当日榜单')
const archive = openArchive(root)
try {
  const attempts = await refresh(archive, { force: Boolean(flag) })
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
