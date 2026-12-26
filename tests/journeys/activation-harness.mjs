import { bindDevice } from '../../apps/gateway/src/activation/device.mjs'

export function inactiveCredits(ledger, owner, provider) {
  return bindDevice(ledger, owner, provider)
}

export async function activeCredits(ledger, owner, provider) {
  const credits = bindDevice(ledger, owner, provider)
  await credits.redeem(ledger.issue())
  return credits
}
