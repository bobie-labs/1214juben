import { amount } from './amount-core.mjs'

export function balanceLabel(info) {
  return info?.balance == null ? '未知' : amount(info.balance) + ' 积分'
}
