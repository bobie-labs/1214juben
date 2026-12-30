import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { inspect } from './repository.mjs'
import './boundaries.mjs'

test('G05 允许同一应用内引用，拒绝从桌面直接加载网关源码', () => {
  const local = createRequire(new URL('../../apps/desktop/ui/entry.mjs', import.meta.url))
  assert.ok(local.resolve('./board/preview.mjs'))
  assert.throws(() => local.resolve('../../gateway/src/providers/chat.mjs'), /G05/)
})

test('G05 页面与 Agent 共用规划规则，规划不依赖页面、本机服务或 Node', () => {
  const at = path => createRequire(new URL('../../apps/desktop/' + path, import.meta.url))
  const ui = at('ui/board/story-map.mjs')
  const agent = at('agent/session.mjs')
  const plan = at('planning/story-map-core.mjs')
  assert.equal(ui.resolve('../../planning/story-map-core.mjs'), agent.resolve('../planning/story-map-core.mjs'))
  assert.throws(() => agent.resolve('../ui/board/story-map.mjs'), /G05/)
  assert.throws(() => ui.resolve('../../agent/session.mjs'), /G05/)
  assert.throws(() => plan.resolve('../ui/board/story-map.mjs'), /G05/)
  assert.throws(() => plan.resolve('../agent/session.mjs'), /G05/)
  assert.throws(() => plan.resolve('node:fs'), /G05/)
})

const current = ['docs/PRD.md', 'spec/产品行为.md', 'docs/设计/架构与目录.md',
  'docs/项目协作.md', 'docs/总计划.md', 'docs/检查表.md']
const retired = '[旧入口](https://github.com/bobie-labs/agentxinjuben)'
const fixture = () => new Map([
  ['AGENTS.md', current.map(p => '[原件](' + p + ')').join('\n')],
  ['README.md', '[入口](AGENTS.md)'],
  ...current.map(p => [p, '当前原件']),
  ['docs/依据/旧交接.md', ['~~~text', retired, '~~~'].join('\n')],
])

test('G01 历史引文只作证据，连续两遍只读，换掉当前入口就失败', () => {
  const files = fixture()
  const before = new Map(files)
  assert.deepEqual(inspect(files), [])
  assert.deepEqual(inspect(files), [])
  assert.deepEqual(files, before)
  files.set('AGENTS.md', retired)
  assert.ok(inspect(files).some(x => x.includes('旧远端')))
  assert.ok(inspect(files).some(x => x.includes('docs/PRD.md')))
})

test('G01 依据中的历史编号保留，旧远端不再是可用链接', () => {
  const files = fixture()
  files.set('docs/依据/旧交接.md', '本机记录 `#31`')
  assert.deepEqual(inspect(files), [])
  files.set('docs/依据/旧交接.md', retired.replace(')', '/issues/31)'))
  assert.ok(inspect(files).some(x => x.includes('旧远端')))
})

test('G01 文件、显式锚点、路径大小写均要核对', () => {
  const files = fixture()
  files.set('README.md', '[一](docs/prd.md) [二](docs/PRD.md#u20)')
  assert.equal(inspect(files).length, 2)
  files.delete('docs/PRD.md')
  assert.ok(inspect(files).some(x => x.includes('缺少有效原件')))
})

test('G02 即使强制暂存也要识别私稿、凭据和本地目录', () => {
  const files = fixture()
  files.set('private/原话.md', '')
  files.set('apps/gateway/.env.local', '')
  files.set('docs/依据/示例.md', 'C:/Users/test/file')
  files.set('.env.example', '')
  assert.equal(inspect(files).filter(x => x.startsWith('G02')).length, 3)
})
