export function summarize(receipts) {
  const calls = new Map()
  let tokens = 0
  for (const { id, input, output } of receipts) {
    if (typeof id !== 'string' || !id.trim()) throw new TypeError('缺少调用编号')
    if (![input, output].every(n => Number.isSafeInteger(n) && n >= 0)) {
      throw new TypeError('输入或输出用量待核对')
    }
    const prior = calls.get(id)
    if (prior) {
      if (prior.input !== input || prior.output !== output) throw new Error('同一调用的回执冲突')
      continue
    }
    calls.set(id, { input, output })
    tokens += input + output
    if (!Number.isSafeInteger(tokens)) throw new RangeError('累计用量超出安全整数范围')
  }
  if (calls.size === 0) throw new Error('未收到调用回执，用量待核对')
  return { tokens, points: tokens / 100_000 }
}
