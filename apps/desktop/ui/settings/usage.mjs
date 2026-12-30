const format = new Intl.NumberFormat('zh-CN')

export function amount(tokens) {
  return tokens == null ? '未知' : format.format(tokens) + ' Token'
}

export function notSent(turn) {
  return !!turn.meta?.notSent
}

export function usageNotice(turn) {
  if (!notSent(turn)) return
  return '上一次模型请求未发出，原稿没有变化。<button class="mini" data-guide="help">查看说明</button>'
}
