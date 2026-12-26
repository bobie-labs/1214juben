import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { deviceIdentity } from './windows-device.mjs'

// 激活状态词表以 [产品行为 S7](../../spec/产品行为.md#s7) 为准，#346 已合入主线。
export const activationStates = Object.freeze(['unactivated', 'active', 'revoked', 'expired', 'disabled'])
const pendingStates = new Set(['running', 'unknown'])
const failureReasons = new Set(['unavailable', 'rejected', 'unsupported', 'invalid'])
const recordKeys = ['owner', 'state', 'balance', 'pending', 'stateVersion', 'readAt']
const ownerPattern = /^[0-9a-f]{64}$/

const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const tokens = value => Number.isSafeInteger(value) && value >= 0
const ownerDigest = value => typeof value === 'string' && ownerPattern.test(value)
const validStateVersion = value => value === null ||
  (typeof value === 'string' && value.length > 0 && value.length <= 256) ||
  (Number.isSafeInteger(value) && value >= 0)

// 服务端给了本机不认识的激活状态或坏结构时明确拒绝，绝不折算成别的状态。
export class AccountError extends Error {
  constructor(reason, message) {
    super(message)
    this.reason = reason
  }
}

// 严格对齐服务端账户读回：只认服务端真的发来的字段，缺字段与坏字段都拒绝，不推算、不补造。
export function readServerAccount(response) {
  if (!plain(response)) throw new AccountError('invalid', '服务端账户读回无效。')
  if ('activated' in response && response.activated !== undefined && typeof response.activated !== 'boolean')
    throw new AccountError('invalid', '服务端激活状态无效。')
  return {
    state: readState(response),
    balance: readBalance(response),
    pending: readPending(response),
    stateVersion: readStateVersion(response),
  }
}

function readState(response) {
  if ('activation_state' in response) {
    const value = response.activation_state
    if (typeof value !== 'string' || !activationStates.includes(value))
      throw new AccountError('unsupported', '服务端返回了本机不认识的激活状态。')
    return value
  }
  // 当前网关只发布尔：真的激活就是 active，从没激活就是 unactivated。
  if (typeof response.activated === 'boolean') return response.activated ? 'active' : 'unactivated'
  throw new AccountError('invalid', '服务端没有给出激活状态。')
}

function readBalance(response) {
  const keys = ['balance_tokens', 'balance'].filter(key => key in response)
  if (!keys.length) throw new AccountError('invalid', '服务端没有给出余额读回。')
  const values = keys.map(key => response[key])
  if (!values.every(tokens)) throw new AccountError('invalid', '服务端余额读回无效。')
  if (values.length > 1 && values[0] !== values[1])
    throw new AccountError('invalid', '服务端余额读回前后不一致。')
  return values[0]
}

function readPending(response) {
  // 账本在没有待核笔数时给出 pending: undefined，经 HTTP 序列化后该键消失，两种都要当没有。
  if (!('pending' in response) || response.pending == null) return null
  if (typeof response.pending !== 'string' || !pendingStates.has(response.pending))
    throw new AccountError('invalid', '服务端待核状态无效。')
  return response.pending
}

function readStateVersion(response) {
  if (!('state_version' in response) || response.state_version == null) return null
  if (!validStateVersion(response.state_version))
    throw new AccountError('invalid', '服务端状态版本无效。')
  return response.state_version
}

// 本机激活投影：只保存设备归属摘要与服务端读回的状态、余额和读回时间，绝不落凭据。
// 归属摘要只能由受保护设备原件的安全入口 deviceIdentity 给出，调用方不得传原始凭据。
export function openDeviceActivationProjection({ directory, file, identity = deviceIdentity } = {}) {
  if (typeof directory !== 'string' || !directory) throw new RangeError('缺少本机设备目录。')
  const digest = identity(directory)
  if (!ownerDigest(digest)) throw new RangeError('设备归属摘要无效。')
  return openProjection(file ?? join(directory, 'activation-projection.json'), digest)
}

function openProjection(file, digest) {
  let queue = Promise.resolve()
  const write = account => {
    const next = queue.then(() => writeProjection(file, digest, account))
    queue = next.catch(() => {})
    return next
  }
  return {
    file,
    owner: digest,
    read: () => readProjection(file, digest),
    write,
  }
}

async function writeProjection(file, digest, account) {
  if (!plain(account) || !activationStates.includes(account.state) || !tokens(account.balance) ||
      !validStateVersion(account.stateVersion ?? null))
    throw new RangeError('激活状态读回无效，不能保存。')
  const pending = account.pending ?? null
  if (pending !== null && !pendingStates.has(pending))
    throw new RangeError('激活状态读回无效，不能保存。')
  const record = {
    owner: digest, state: account.state, balance: account.balance, pending,
    stateVersion: account.stateVersion ?? null, readAt: Date.now(),
  }
  const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`
  await writeFile(temp, JSON.stringify(record) + '\n', { flag: 'wx', mode: 0o600 })
  try { await rename(temp, file) }
  catch (error) { await unlink(temp).catch(() => {}); throw error }
  return record
}

async function readProjection(file, digest) {
  let body
  try { body = await readFile(file, 'utf8') }
  catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  let value
  try { value = JSON.parse(body) }
  catch { throw new Error('本机激活状态已损坏，不能自动重建。') }
  if (!plain(value) || Object.keys(value).length !== recordKeys.length ||
      !recordKeys.every(key => Object.hasOwn(value, key)))
    throw new Error('本机激活状态已损坏，不能自动重建。')
  // 别的设备留下的归属不继承：换机后本机没有自己的激活投影。
  if (value.owner !== digest) return null
  if (!activationStates.includes(value.state) || !tokens(value.balance) ||
      (value.pending !== null && !pendingStates.has(value.pending)) ||
      !validStateVersion(value.stateVersion) ||
      !Number.isSafeInteger(value.readAt) || value.readAt < 0)
    throw new Error('本机激活状态已损坏，不能自动重建。')
  return {
    owner: value.owner, state: value.state, balance: value.balance,
    pending: value.pending, stateVersion: value.stateVersion, readAt: value.readAt,
  }
}

// 读回入口：先向服务端要事实，成功才落盘；拿不到就明确待核，旧读回不当成当前可用。
// lastKnown 是本次调用开始前本机保存的那份读回：待核时它是当前唯一已知值，已核时它只是上一次的值。
export async function readActivationAccount({ store, fetchAccount, classify } = {}) {
  if (!store || typeof store.read !== 'function' || typeof store.write !== 'function')
    throw new RangeError('缺少本机激活投影入口。')
  if (typeof fetchAccount !== 'function') throw new RangeError('缺少服务端账户读回入口。')
  let lastKnown = null
  let damage = null
  try { lastKnown = await store.read() }
  catch (error) { damage = error.message }
  let response
  try { response = await fetchAccount() }
  catch (error) { return pendingResult(lastKnown, failure(error, classify), damage) }
  let account
  try { account = readServerAccount(response) }
  catch (error) { return pendingResult(lastKnown, failure(error, classify), damage) }
  try {
    const record = await store.write(account)
    return {
      verification: 'verified', reason: null,
      state: record.state, balance: record.balance, pending: record.pending,
      stateVersion: record.stateVersion, readAt: record.readAt,
      saved: true, lastKnown,
    }
  } catch (error) {
    // 服务端事实拿到了却没存上：如实说没落盘，不假装已保存。
    return {
      verification: 'verified', reason: 'save_failed',
      state: account.state, balance: account.balance, pending: account.pending,
      stateVersion: account.stateVersion, readAt: null,
      saved: false, lastKnown, error: error.message,
    }
  }
}

function pendingResult(lastKnown, reason, damage) {
  return {
    verification: 'pending', reason,
    state: null, balance: null, pending: null, stateVersion: null, readAt: null,
    saved: false, lastKnown,
    ...(damage ? { error: damage } : {}),
  }
}

function failure(error, classify) {
  if (error instanceof AccountError) return error.reason
  if (typeof classify === 'function') {
    try {
      const reason = classify(error)
      if (failureReasons.has(reason)) return reason
    } catch {}
  }
  return 'unavailable'
}
