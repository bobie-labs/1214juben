const format = new Intl.NumberFormat('zh-CN')

export function balanceLabel(info) {
  return info?.balance == null ? '未知' : format.format(info.balance / 100_000) + ' 积分'
}
