import { createHash } from 'node:crypto'
import { challengePayload } from './device-key.mjs'

// 同一台设备对同一张码用同一个幂等键：回执丢失时重试取回原结果，不二次增加。
export function redemptionKey(credential, code) {
  return createHash('sha256').update(`${credential}:${String(code).trim().toLowerCase()}`).digest('hex').slice(0, 32)
}

// 客户端只投影服务端读回：激活状态与余额都由服务端给出，客户端不自造。
export function projectAccount(value, added) {
  const state = value?.activation?.state ?? 'unactivated'
  const balance = value?.balance ?? {}
  const account = { activated: state === 'active', balance: balance.balance_tokens ?? 0 }
  if (balance.pending) account.pending = balance.pending
  if (balance.last) account.last = balance.last
  if (value?.activation?.test === true || value?.receipt?.test === true) account.test = true
  if (added !== undefined) account.added = added
  return account
}

// 本机设备会话：每次确认都用设备私钥签服务端下发的一次性挑战。
export function openDeviceClient(session, key, credential) {
  const publicKey = key.publicKey
  const sign = (scope, challenge) => ({
    id: challenge.id,
    nonce: challenge.nonce,
    signature: key.sign(challengePayload(challenge.id, challenge.nonce, scope)),
  })
  const client = {
    balance: () => projectAccount(session.activation()),
    redeem: code => {
      const scope = 'redeem'
      const result = session.redeem(code, {
        idempotencyKey: redemptionKey(credential, code),
        devicePublicKey: publicKey,
        challenge: sign(scope, session.challenge(scope)),
      })
      return projectAccount(result, result.receipt.replayed ? 0 : result.receipt.added)
    },
    taskUsage: task => session.taskUsage(task),
  }
  if (session.write) {
    client.write = async (request, onText) => {
      const scope = request.operation
      return session.write({ ...request, challenge: sign(scope, session.challenge(scope)) }, onText)
    }
  }
  return client
}
