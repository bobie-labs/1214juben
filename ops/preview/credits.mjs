import { join } from 'node:path'
import { deviceCredential, deviceIdentity } from '../../apps/desktop/local/windows-device.mjs'
import { bindDevice } from '../../apps/gateway/src/activation/device.mjs'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'
import { GatewayRejection, GatewayUnavailable, openGatewayClient } from './gateway-client.mjs'
import { openDeviceActivationProjection, readActivationAccount } from '../../apps/desktop/local/activation-projection.mjs'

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

// Independent gateway mode keeps the model config and ledger in the gateway process.
export function connectGateway({ origin, device }) {
  if (!device) throw new RangeError('请指定专用的本机凭据目录。')
  const client = openGatewayClient({ origin, credential: deviceCredential(device) })
  const projection = openDeviceActivationProjection({ directory: device })
  return {
    ...client,
    // The server remains the sole balance authority; this is only its non-sensitive read-back projection.
    activation: () => readActivationAccount({
      store: projection,
      fetchAccount: client.balance,
      classify: error => error instanceof GatewayRejection ? 'rejected'
        : error instanceof GatewayUnavailable ? 'unavailable' : 'unavailable',
    }),
    // A completed local plan or linked proposal stays readable when gateway usage is unavailable.
    async taskUsage(task) {
      try { return await client.taskUsage(task) }
      catch (error) {
        if (error instanceof GatewayUnavailable || error instanceof GatewayRejection) return null
        throw error
      }
    },
  }
}

export async function serveCredits(service, body) {
  if (!service?.balance) return { enabled:false }
  if (!body || typeof body !== 'object') throw new RangeError('无法读取兑换信息。')
  const account = Object.hasOwn(body,'voucher')
    ? await service.redeem(body.voucher)
    : service.activation ? await service.activation() : await service.balance()
  return { ...account, enabled:true }
}
