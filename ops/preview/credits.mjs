import { join } from 'node:path'
import { deviceIdentity } from '../../apps/desktop/local/windows-device.mjs'
import { bindDevice } from '../../apps/gateway/src/activation/device.mjs'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'

// Development integration only. Never distribute an operator's ledger or routes.
export function connectCredits(directory, provider) {
  if (!directory) {
    if (provider) throw new Error('启用模型前请指定本机开发积分目录。')
    return {}
  }
  const owner = deviceIdentity(directory)
  const ledger = openLedger(join(directory,'gateway.sqlite'))
  return { ...bindDevice(ledger,owner,provider), close:ledger.close }
}

export async function serveCredits(service, body) {
  if (!service?.balance) return { enabled:false }
  if (!body || typeof body !== 'object') throw new RangeError('无法读取兑换信息。')
  const account = Object.hasOwn(body,'voucher') ? await service.redeem(body.voucher) : await service.balance()
  return { ...account, enabled:true }
}
