import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './goal-book.mjs'

const prompt = [
  '写一部三集的合成短剧《铜铃》。',
  '第1集：阿岩把借据塞进桌脚。',
  '第2集：阿岩把唯一的借据交给老周，老周当场烧掉。',
  '第3集：必须让观众看懂第1集那句玩笑。',
  '作者说明：第3集才收回玩笑，第2集烧完欠条后先留白，别提前补叙。',
].join('\n')

function promised(tail) {
  assert.match(tail, /按作者原话分辨本集该发生什么/)
  assert.match(tail, /定在本集的事要在本集做完/)
  assert.match(tail, /之后才发生、先留白或只探讨的，照原话不提前、不写实/)
  assert.match(tail, /前文近况和整段设想不能盖过作者原话/)
}

test('分集委托把作者定在本集的事当集兑现，明说延后或留白的仍不提前', async t => {
  const arc = '一条构思：阿岩第2集把借据交给老周当面烧掉，第3集收回开头那句玩笑。'
  const { goals, request, calls, pages, status } = fixture(t, async (_req, n) => n === 1 ? arc : undefined)
  goals.execute({ ...request, prompt, planAhead: true })
  await goals.wait()
  assert.equal(status().state, 'done')
  assert.equal(status().saved, 3)
  assert.equal(status().usage.tokens, 120)
  assert.equal(calls.length, 4)
  assert.equal(calls[0].direct, true)
  assert.equal(JSON.parse(calls[0].messages[1].content).作者委托, prompt)
  for (const [index, req] of calls.slice(1).entries()) {
    const tail = req.messages.at(-1).content
    assert.ok(tail.startsWith(prompt + '\n'))
    promised(tail)
    assert.equal(JSON.parse(req.messages[1].content.split('\n').at(-1)).possible, arc)
    if (index === 2) assert.match(tail, /这是本次委托的最后一集/)
    else assert.doesNotMatch(tail, /这是本次委托的最后一集/)
  }
  assert.equal(pages.size, 3)
})

test('没有构思或从中间单集续写时，本集委托同样带兑现要求且不多发请求', async t => {
  const { goals, request, calls, status } = fixture(t)
  goals.execute({ ...request, start: 6, end: 6, prompt })
  await goals.wait()
  assert.equal(status().state, 'done')
  assert.equal(status().saved, 1)
  assert.equal(calls.length, 1)
  const tail = calls[0].messages.at(-1).content
  assert.ok(tail.startsWith(prompt + '\n'))
  assert.match(tail, /本次只交付第6集/)
  promised(tail)
  assert.equal(JSON.parse(calls[0].messages[1].content.split('\n').at(-1)).possible, undefined)
})
