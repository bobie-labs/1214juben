import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './goal-book.mjs'

test('G100 #201 正式入口：连续100集可在停止点按版本恢复且不覆盖已保存正文', async t => {
  const ready = Promise.withResolvers()
  const release = Promise.withResolvers()
  const { goals, request, pages, calls } = fixture(t, async (_, count) => {
    if (count === 40) {
      ready.resolve()
      await release.promise
    }
  })
  const run = { ...request, end:100, prompt:'沿同一部剧连续写完第1至100集。' }
  const status = () => goals.execute({ ...run, action:'status' })

  goals.execute(run)
  await ready.promise
  goals.execute({ ...run, action:'stop' })
  release.resolve()
  await goals.wait()

  const paused = status()
  assert.equal(paused.state, 'paused')
  assert.equal(paused.cursor, 40)
  assert.equal(pages.size, 39)

  goals.execute({ ...paused, action:'resume' })
  await goals.wait()

  const done = status()
  assert.equal(done.state, 'done')
  assert.equal(done.start, 1)
  assert.equal(done.end, 100)
  assert.equal(done.saved, 100)
  assert.equal(pages.size, 100)
  assert.equal(new Set([...pages.values()].map(page => page.revision.number)).size, 1)
  assert.equal(new Set([...pages.values()].map(page => page.revision.number)).has(1), true)
  assert.ok(calls.length > 100)
})
