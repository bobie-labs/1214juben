import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from './goal-book.mjs'

test('连续写作只调用 provider，跳过已有正文并保存新集', async t => {
  const { goals, request, pages, calls, status } = fixture(t, async (_, n) => `第${n}集正文`)
  pages.set(2, { text: '作者手改正文', status: 'saved', revision: { number: 1 },
    receipt: { operation: randomUUID(), target: { project: request.project, season: 1, episode: 2 } } })
  goals.execute(request)
  await goals.wait()
  const view = status()
  assert.equal(view.state, 'done')
  assert.equal(view.saved, 2)
  assert.equal(view.skipped, 1)
  assert.equal(calls.length, 2)
  assert.equal(pages.get(2).text, '作者手改正文')
})

test('重复启动同一委托不会重复发送 provider 请求', async t => {
  const { goals, request, calls, status } = fixture(t)
  goals.execute(request)
  goals.execute(request)
  await goals.wait()
  const firstCount = calls.length
  goals.execute({ ...request, action: 'status' })
  assert.equal(status().state, 'done')
  assert.equal(calls.length, firstCount)
})

test('正式保存失败时暂停，恢复先核对原 operation', async t => {
  const { goals, request, calls, pages, status } = fixture(t, null, true)
  goals.execute(request)
  await goals.wait()
  const paused = status()
  assert.equal(paused.state, 'paused')
  assert.equal(pages.size, 0)
  assert.equal(calls.length, 1)
  goals.execute({ ...paused, action: 'resume' })
  await goals.wait()
  assert.equal(status().state, 'done')
  assert.equal(pages.size, 3)
  assert.ok(calls.length >= 1)
})

test('停止只保留已确认正文，晚到结果不会覆盖已保存内容', async t => {
  const ready = Promise.withResolvers()
  const delayed = Promise.withResolvers()
  const { goals, request, pages, status } = fixture(t, async (_, n) => {
    if (n === 2) { ready.resolve(); await delayed.promise }
    return `第${n}集正文`
  })
  goals.execute(request)
  await ready.promise
  goals.execute({ ...request, action: 'stop' })
  delayed.resolve()
  await goals.wait()
  const paused = status()
  assert.equal(paused.state, 'paused')
  assert.equal(pages.size, 1)
  assert.equal(pages.get(1).text, '第1集正文')
})

test('空回复暂停并保留已保存进度', async t => {
  const { goals, request, calls, pages, status } = fixture(t, (_, n) => n === 2 ? '   ' : `第${n}集正文`)
  goals.execute(request)
  await goals.wait()
  const view = status()
  assert.equal(view.state, 'paused')
  assert.match(view.message, /没有新正文/)
  assert.equal(calls.length, 2)
  assert.equal(pages.size, 1)
})

test('进度摘要不读取用量或作品库', async t => {
  const gate = Promise.withResolvers()
  const ready = Promise.withResolvers()
  const { goals, request, calls, credits } = fixture(t, async () => {
    ready.resolve()
    await gate.promise
    return '正文'
  })
  let usageReads = 0
  credits.taskUsage = () => { usageReads++; return null }
  goals.execute({ ...request, end: 1 })
  await ready.promise
  const readsBeforeProgress = usageReads
  const summary = goals.execute({ action: 'progress' })
  assert.equal(summary.length, 1)
  assert.equal(summary[0].state, 'running')
  assert.equal(summary[0].saved, 0)
  assert.equal(usageReads, readsBeforeProgress)
  assert.equal(calls.length, 1)
  gate.resolve()
  await goals.wait()
  assert.equal(goals.execute({ action: 'progress' })[0].state, 'done')
})
