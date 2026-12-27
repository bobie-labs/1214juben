const format = new Intl.NumberFormat('zh-CN',{maximumFractionDigits:5})

export function amount(tokens) {
  return tokens == null ? '未知' : format.format(tokens / 100_000)
}
