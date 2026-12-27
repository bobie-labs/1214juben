import { bindDevice } from '../../apps/gateway/src/activation/device.mjs'
import { deviceKeyFromCredential } from '../../apps/gateway/src/activation/device-key.mjs'
import { openDeviceClient } from '../../apps/gateway/src/activation/device-client.mjs'

export function inactiveCredits(ledger, owner, provider) {
  return openDeviceClient(bindDevice(ledger, owner, provider), deviceKeyFromCredential(owner), owner)
}

export async function activeCredits(ledger, owner, provider) {
  const credits = inactiveCredits(ledger, owner, provider)
  await credits.redeem(ledger.issue())
  return credits
}
