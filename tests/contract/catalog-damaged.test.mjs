import { test } from 'node:test'
import assert from 'node:assert/strict'
import { selectBooks, counts, destination, pointer, resumeCards, damagedBooks } from '../../apps/desktop/ui/shell/catalog.mjs'

const goodCn = {
  project: { id: 'a', title: '末班车', market: 'CN' },
  entries: [pointer('a', 1, 1), pointer('a', 1, 'outline'), pointer('a', 1, 'inspiration')],
  updated_ms: 300,
}
const goodNa = {
  project: { id: 'b', title: 'A岛', market: 'NA' },
  entries: [pointer('b', 1, 'inspiration')],
  updated_ms: 200,
}
const bad = { project: { id: 'c' }, damaged: true, code: 'format' }
const books = [goodCn, bad, goodNa]

test('坏作品条目不参与搜索、计数、续写卡和打开目标，好作品照常', () => {
  assert.deepEqual(selectBooks(books, {}), [goodCn, goodNa])
  assert.deepEqual(selectBooks(books, { query: '末班' }), [goodCn])
  assert.deepEqual(selectBooks(books, { query: '不存在' }), [])
  assert.deepEqual(selectBooks(books, { region: 'NA' }), [goodNa])
  assert.deepEqual(selectBooks(books, { section: 'episodes' }), [goodCn])
  assert.deepEqual(counts(books), { works: 2, cn: 1, na: 1, ideas: 2, plans: 1, episodes: 1 })
  assert.deepEqual(damagedBooks(books), [bad])
  assert.deepEqual(destination(goodCn, 'episodes'), pointer('a', 1, 1))
  assert.throws(() => destination(bad, 'home'), /清单损坏/)
})

test('坏作品 id 的委托不产续写卡，好作品按保存位置出卡', () => {
  const plan = (project, extra = {}) => ({
    project, season: 1, state: 'paused', phase: 'write', cursor: 2, start: 1, end: 3,
    saved: 0, skipped: 0, onlyPolish: false, level: null, total: null, finishedItems: null,
    began: 10, finished: null, ...extra,
  })
  const cards = resumeCards(books, [plan('c', { state: 'running', began: 90 }), plan('a')])
  assert.deepEqual(cards.map(card => card.book.project.id), ['a', 'b'])
  assert.deepEqual(resumeCards(books).map(card => card.book.project.id), ['a', 'b'])
})
