import { test } from 'node:test'
import assert from 'node:assert/strict'
import sample from '../../contracts/examples/last-bus.json' with { type: 'json' }
import { preview } from '../../apps/desktop/ui/board/preview.mjs'
import { summarize } from '../../apps/gateway/src/usage/receipts.mjs'
import { selectMethods } from '../../apps/research/knowledge/select.mjs'

test('S3 逐段显示，生成结束不能把预览当成已保存的稿', () => {
  const { events, receipts, ...view } = sample
  const first = preview(view, events[0])
  assert.equal(first.preview, '车票')
  const result = events.slice(1).reduce(preview, first)
  assert.equal(result.preview, '车票掉在地上。')
  assert.equal(result.saved, '票号 71')
  assert.equal(view.preview, '')
})

test('S3 其他作品或已退出的操作不污染当前稿纸', () => {
  const event = sample.events[0]
  const inactive = { preview: '' }
  assert.equal(preview(inactive, { kind: 'text', delta: 'unexpected' }), inactive)
  assert.equal(preview(sample, { ...event, project: 'other' }), sample)
  assert.equal(preview(sample, { ...event, operation: 'previous' }), sample)
})

test('S5 命中缓存照计一次，重复回执不加价，独立审稿单算', () => {
  const [write, review] = sample.receipts
  assert.deepEqual(summarize([write, write]), { tokens: 1100000, points: 11 })
  assert.equal(summarize([{ ...write, cached: 0 }]).points, 11)
  assert.equal(summarize([write, review]).points, 12)
  assert.equal(summarize([{ id: 'small', input: 1, output: 0 }]).points, 0.00001)
})

test('S5 缺失或矛盾的用量要核对', () => {
  const [write] = sample.receipts
  assert.throws(() => summarize([]), /待核对/)
  assert.deepEqual(summarize([{ id: 'zero', input: 0, output: 0 }]), { tokens: 0, points: 0 })
  assert.throws(() => summarize([{ ...write, input: null }]), /待核对/)
  assert.throws(() => summarize([write, { ...write, output: 1 }]), /冲突/)
})

test('P08 中国与北美独立选材，撤回和未发布的写法退出候选', () => {
  const active = { id:'a', version:1, markets:['CN'], tasks:['ideas'], status:'published' }
  const items = [active, { ...active, id:'b', markets:['NA'] },
    { ...active, id:'c', status:'withdrawn' }, { ...active, id:'d', status:'draft' }]
  assert.deepEqual(selectMethods({ market:'CN', task:'ideas' }, items), [active])
  assert.deepEqual(selectMethods({ market:'NA', task:'ideas' }, items), [items[1]])
})
