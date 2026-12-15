import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DRAFT_LIMITS, decodeText, episodeNumber, excerpt, formatGaps, formatNumbers, inspectDrafts,
} from '../../apps/desktop/ui/settings/drafts.mjs'

const encode = text => new TextEncoder().encode(text)
const file = (name, content) => {
  const bytes = typeof content === 'string' ? encode(content) : Uint8Array.from(content)
  return { name, size: bytes.byteLength, arrayBuffer: async () => bytes }
}

test('S3 散稿文件名只取开头明确集号，按数值排序并保留原号与文件名', async () => {
  assert.deepEqual(episodeNumber('1.txt'), { episode: 1 })
  assert.deepEqual(episodeNumber('010.md'), { episode: 10 })
  assert.deepEqual(episodeNumber('第2集 风起.txt'), { episode: 2 })
  assert.deepEqual(episodeNumber('第 12 集 夜路.MD'), { episode: 12 })
  for (const name of ['2024年总结.txt', '第2季 风起.txt', '故事.txt', '1 风起.txt', '1.5.txt'])
    assert.equal(episodeNumber(name).error, 'name', name)
  assert.equal(episodeNumber('第0集.txt').error, 'number')
  assert.equal(episodeNumber('第4294967296集.txt').error, 'number')
  assert.equal(episodeNumber('故事.pdf').error, 'type')
  const result = await inspectDrafts([
    file('10.md', '第十集'), file('1.txt', '第一集'), file('第2集 风起.txt', '第二集'),
  ])
  assert.equal(result.ok, true)
  assert.deepEqual(result.episodes.map(row => [row.episode, row.name, row.text]), [
    [1, '1.txt', '第一集'], [2, '第2集 风起.txt', '第二集'], [10, '10.md', '第十集'],
  ])
  assert.deepEqual(result.missing, [{ from: 3, to: 9 }])
  assert.equal(formatNumbers(result.episodes.map(row => row.episode)), '1、2、10')
  assert.equal(formatGaps(result.missing), '第 3 至 9 集')
})

test('S3 导入预览去掉 UTF-8 BOM，保留换行、空白、标点和表情', async () => {
  const text = `第一行\r\n  第二行 <b>&"'😀\n\n`
  const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...encode(text)])
  const result = await inspectDrafts([{
    name: '第2集 风起.md', size: bytes.byteLength, arrayBuffer: async () => bytes,
  }])
  assert.equal(result.ok, true)
  assert.equal(result.episodes[0].text, text)
  assert.ok(!result.episodes[0].text.startsWith('\uFEFF'))
  assert.equal(decodeText(bytes), text)
  assert.equal(excerpt('😀'.repeat(5), 3), '😀😀😀…')
})

test('S3 重号、空白、非法号、无集号、非 UTF-8、空字符与超限都说明问题且不给预览', async () => {
  assert.equal((await inspectDrafts([])).ok, false)
  const duplicate = await inspectDrafts([file('1.txt', '甲'), file('第1集 旧稿.md', '乙')])
  assert.equal(duplicate.ok, false)
  assert.ok(duplicate.problems.some(message =>
    message.includes('第 1 集对应多份文件') && message.includes('1.txt') && message.includes('第1集 旧稿.md')))
  const blank = await inspectDrafts([file('1.txt', ' \r\n\t')])
  assert.equal(blank.ok, false)
  assert.match(blank.problems[0], /没有正文/)
  const bomOnly = await inspectDrafts([{
    name: '2.md', size: 3, arrayBuffer: async () => new Uint8Array([0xef, 0xbb, 0xbf]),
  }])
  assert.equal(bomOnly.ok, false)
  assert.match(bomOnly.problems[0], /没有正文/)
  const badUtf = await inspectDrafts([{
    name: '3.txt', size: 2, arrayBuffer: async () => new Uint8Array([0xff, 0xfe]),
  }])
  assert.equal(badUtf.ok, false)
  assert.match(badUtf.problems[0], /UTF-8/)
  const utf16South = new Uint8Array([0x53, 0, 0x6f, 0, 0x75, 0, 0x74, 0, 0x68, 0])
  const nul = await inspectDrafts([
    file('1.txt', '正常正文'), { name: '5.txt', size: utf16South.byteLength, arrayBuffer: async () => utf16South },
  ])
  assert.equal(nul.ok, false)
  assert.equal(nul.problems.length, 1)
  assert.ok(nul.problems[0].includes('5.txt') && /空字符/.test(nul.problems[0]) && /另存为 UTF-8/.test(nul.problems[0]))
  assert.ok(!/NUL|UTF-16/.test(nul.problems[0]))
  const names = await inspectDrafts([
    file('第0集.txt', '甲'), file('2024年总结.txt', '乙'), file('第2季 风起.md', '丙'), file('故事.pdf', '丁'),
  ])
  assert.equal(names.ok, false)
  assert.equal(names.problems.length, 4)
  assert.ok(names.problems[0].includes('第0集.txt') && /集号无效/.test(names.problems[0]))
  assert.ok(names.problems[1].includes('2024年总结.txt') && /没有明确集号/.test(names.problems[1]))
  assert.ok(names.problems[2].includes('第2季 风起.md') && /没有明确集号/.test(names.problems[2]))
  assert.ok(names.problems[3].includes('故事.pdf') && /PDF/.test(names.problems[3]))
  const limited = await inspectDrafts([
    file('1.txt', '甲'), file('2.txt', '乙'), file('3.txt', '丙'),
  ], { files: 2, units: 100, total: 1000 })
  assert.equal(limited.ok, false)
  assert.match(limited.problems[0], /最多导入 2 份/)
  const big = await inspectDrafts([file('1.txt', '甲乙'), file('2.txt', '乙')], { files: 9, units: 1, total: 1000 })
  assert.equal(big.ok, false)
  assert.equal(big.problems.length, 1)
  assert.ok(big.problems[0].includes('1.txt') && /单集 1 码元/.test(big.problems[0]) && /不会自动截断/.test(big.problems[0]))
  const total = await inspectDrafts([
    file('1.txt', '甲乙'), file('2.txt', '丙丁'), file('3.txt', '戊己'),
  ], { files: 9, units: 100, total: 5 })
  assert.equal(total.ok, false)
  assert.ok(total.problems.some(message => /合计/.test(message) && /每次导入会新建一部独立作品/.test(message)))
  assert.ok(total.problems.every(message => !message.includes('分批')))
})

test('S3 按实际 UTF-8 字节和 48,000 码元限制整批，明显超限先排除不读正文', async () => {
  assert.deepEqual(DRAFT_LIMITS, { files: 1000, units: 48_000, total: 8 * 1024 ** 2 })
  const bommed = new Uint8Array([0xef, 0xbb, 0xbf, ...encode('甲乙')])
  const actual = await inspectDrafts([{
    name: '1.txt', size: bommed.byteLength, arrayBuffer: async () => bommed,
  }], { files: 9, units: 100, total: 6 })
  assert.equal(actual.ok, true)
  assert.equal(actual.totalBytes, 6)
  assert.equal(actual.episodes[0].text, '甲乙')
  const emojiExact = await inspectDrafts([file('1.txt', '😀'.repeat(24_000))])
  assert.equal(emojiExact.ok, true)
  assert.equal(emojiExact.episodes[0].text.length, 48_000)
  const overUnits = await inspectDrafts([file('1.txt', 'a'.repeat(48_001))])
  assert.equal(overUnits.ok, false)
  assert.match(overUnits.problems[0], /48,001 码元.*单集 48,000 码元上限.*不会自动截断/)
  assert.ok(!('episodes' in overUnits))
  let reads = 0
  const unread = (name, size) => ({
    name, size, arrayBuffer: async () => { reads++; throw new Error('不应读取正文') },
  })
  const extreme = await inspectDrafts([unread('1.txt', 1024 ** 3)])
  assert.equal(extreme.ok, false)
  assert.equal(reads, 0)
  assert.match(extreme.problems[0], /超过单集 48,000 码元上限/)
  const heavy = Array.from({ length: 100 }, (_, index) => unread((index + 1) + '.md', 100_000))
  const overTotal = await inspectDrafts(heavy)
  assert.equal(overTotal.ok, false)
  assert.equal(overTotal.problems.length, 1)
  assert.equal(reads, 0)
  assert.match(overTotal.problems[0], /超过整批 8 MiB 上限/)
  assert.ok(overTotal.problems[0].includes('每次导入会新建一部独立作品'))
  assert.ok(!overTotal.problems[0].includes('分批'))
  const decodedTotal = await inspectDrafts([
    { name: '1.txt', size: 6, arrayBuffer: async () => new Uint8Array([0xef, 0xbb, 0xbf, ...encode('abc')]) },
    { name: '2.txt', size: 3, arrayBuffer: async () => encode('abc') },
  ], { files: 9, units: 100, total: 5 })
  assert.equal(decodedTotal.ok, false)
  assert.ok(decodedTotal.problems[0].includes('每次导入会新建一部独立作品'))
  const maxFileBytes = DRAFT_LIMITS.units * 3 + 3
  const justOver = await inspectDrafts([unread('2.md', maxFileBytes + 1)])
  assert.equal(justOver.ok, false)
  assert.equal(reads, 0)
  const boundary = await inspectDrafts([{
    name: '3.md', size: maxFileBytes, arrayBuffer: async () => { reads++; return encode('甲') },
  }])
  assert.equal(boundary.ok, true)
  assert.equal(reads, 1)
})

test('S3 允许只导入部分集，200 份匿名文件按数值排序并保留原号', async () => {
  const partial = await inspectDrafts([file('5.txt', '五'), file('2.md', '二')])
  assert.equal(partial.ok, true)
  assert.deepEqual(partial.episodes.map(row => row.episode), [2, 5])
  assert.deepEqual(partial.missing, [{ from: 1, to: 1 }, { from: 3, to: 4 }])
  const files = Array.from({ length: 200 }, (_, index) => {
    const number = 200 - index
    return file(String(number).padStart(3, '0') + '.md', '匿名第' + number + '集')
  })
  const many = await inspectDrafts(files)
  assert.equal(many.ok, true)
  assert.equal(many.episodes.length, 200)
  assert.deepEqual(many.episodes.map(row => row.episode), Array.from({ length: 200 }, (_, index) => index + 1))
  assert.equal(many.episodes[0].name, '001.md')
  assert.equal(many.episodes[199].episode, 200)
  assert.deepEqual(many.missing, [])
})
