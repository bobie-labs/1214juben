// Turn the author's selected files into a read-only season preview before anything is written.
export const DRAFT_LIMITS = Object.freeze({
  files: 1000,
  units: 48_000,
  total: 8 * 1024 ** 2,
})

const MIB = 1024 ** 2
const encoder = new TextEncoder()
const size = bytes => (bytes / MIB).toLocaleString('zh-CN', { maximumFractionDigits: 2 })
const count = value => Number(value).toLocaleString('zh-CN')
const suffix = name => /\.(?:txt|md)$/i.test(name) ? name.slice(name.lastIndexOf('.')) : ''

export function episodeNumber(name) {
  if (typeof name !== 'string' || !suffix(name)) return { error: 'type' }
  const stem = name.slice(0, -suffix(name).length)
  let digits
  if (/^[0-9]+$/.test(stem)) digits = stem
  else {
    const match = /^第[ \t]*([0-9]+)[ \t]*集/.exec(stem)
    if (!match) return { error: 'name' }
    digits = match[1]
  }
  const value = BigInt(digits)
  if (value < 1n || value > 4294967295n) return { error: 'number' }
  return { episode: Number(value) }
}

export function decodeText(bytes) {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  return text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text
}

export function excerpt(text, length = 72) {
  const trimmed = text.trimStart()
  const chars = Array.from(trimmed)
  return chars.length > length ? chars.slice(0, length).join('') + '…' : trimmed
}

export function formatNumbers(numbers) {
  const parts = []
  for (let i = 0; i < numbers.length;) {
    let j = i
    while (j + 1 < numbers.length && numbers[j + 1] === numbers[j] + 1) j++
    if (j - i >= 2) parts.push(numbers[i] + ' 至 ' + numbers[j])
    else for (let k = i; k <= j; k++) parts.push(String(numbers[k]))
    i = j + 1
  }
  return parts.join('、')
}

export function formatGaps(gaps) {
  return gaps.map(({ from, to }) => '第 ' + from + (from === to ? '' : ' 至 ' + to) + ' 集').join('、')
}

export async function inspectDrafts(files, limits = DRAFT_LIMITS) {
  const selected = Array.from(files)
  if (!selected.length) return { ok: false, problems: ['请至少选择一份 .txt 或 .md 散稿。'] }
  if (selected.length > limits.files)
    return { ok: false, problems: ['一次最多导入 ' + limits.files + ' 份散稿，当前选了 ' + selected.length + ' 份。'] }
  const problems = []
  // A valid UTF-8 file uses at most 3 bytes per UTF-16 code unit, plus one 3-byte BOM.
  // Exclude clearly oversized files and batches before reading any body into memory.
  const maxFileBytes = limits.units * 3 + 3
  const maxBatchBytes = limits.total + selected.length * 3
  const overTotal = bytes => '所选散稿合计 ' + size(bytes) + ' MiB，超过整批 ' + size(limits.total) +
    ' MiB 上限。每次导入会新建一部独立作品，请减少本次文件或删减正文。'
  let rawTotal = 0
  let sizesKnown = true
  for (const file of selected) {
    const bytes = Number(file.size)
    if (!Number.isFinite(bytes) || bytes < 0) {
      sizesKnown = false
      continue
    }
    rawTotal += bytes
    if (bytes > maxFileBytes)
      problems.push('《' + file.name + '》文件太大，超过单集 ' + count(limits.units) + ' 码元上限，不会自动截断。')
  }
  if (!problems.length && sizesKnown && rawTotal > maxBatchBytes) problems.push(overTotal(rawTotal))
  if (problems.length) return { ok: false, problems }
  const rows = []
  let actualBytes = 0
  for (const file of selected) {
    const parsed = episodeNumber(file.name)
    if (parsed.error === 'type') {
      problems.push('《' + file.name + '》不是 .txt 或 .md 文件；暂不读取 PDF、Word 等其他格式。')
      continue
    }
    if (parsed.error === 'name') {
      problems.push('《' + file.name + '》文件名开头没有明确集号。可用 1.txt、010.md 或 第2集 风起.txt。')
      continue
    }
    if (parsed.error === 'number') {
      problems.push('《' + file.name + '》的集号无效，请使用 1 到 4294967295 之间的集号。')
      continue
    }
    let bytes
    try {
      bytes = new Uint8Array(await file.arrayBuffer())
    } catch {
      problems.push('《' + file.name + '》无法读取，请重新选择这份文件。')
      continue
    }
    let text
    try {
      text = decodeText(bytes)
    } catch {
      problems.push('《' + file.name + '》打开像乱码，不是有效的 UTF-8 文本，请先另存为 UTF-8 再选。')
      continue
    }
    actualBytes += encoder.encode(text).byteLength
    if (text.includes('\0')) {
      problems.push('《' + file.name + '》里夹有空字符或乱码，可能不是能直接读取的文字，请先另存为 UTF-8 再选。')
      continue
    }
    if (!text.trim()) {
      problems.push('《' + file.name + '》没有正文，请补上内容或去掉这份文件。')
      continue
    }
    if (text.length > limits.units) {
      problems.push('《' + file.name + '》正文有 ' + count(text.length) + ' 码元，超过单集 ' +
        count(limits.units) + ' 码元上限（与工坊写稿、改稿一致），不会自动截断。')
      continue
    }
    rows.push({ episode: parsed.episode, name: file.name, text })
  }
  if (actualBytes > limits.total) problems.push(overTotal(actualBytes))

  const grouped = new Map()
  for (const row of rows) grouped.set(row.episode, [...(grouped.get(row.episode) ?? []), row])
  for (const [number, same] of [...grouped].filter(([, same]) => same.length > 1).sort((a, b) => a[0] - b[0]))
    problems.push('第 ' + number + ' 集对应多份文件：' + same.map(row => '《' + row.name + '》').join('、') + '。请只保留一份。')

  if (problems.length) return { ok: false, problems }
  const episodes = rows.sort((a, b) => a.episode - b.episode)
  const missing = []
  let expected = 1
  for (const { episode } of episodes) {
    if (episode > expected) missing.push({ from: expected, to: episode - 1 })
    expected = episode + 1
  }
  return { ok: true, episodes, missing, totalBytes: actualBytes }
}
