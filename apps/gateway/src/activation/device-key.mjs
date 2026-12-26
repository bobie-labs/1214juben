import { createHash, createPrivateKey, createPublicKey, hkdfSync, sign, verify } from 'node:crypto'

// 设备密钥对。私钥只在本机进程内签名，不导出、不落盘、不进响应、日志与审计。
// 正式桌面由 Windows 受保护存储保管独立私钥；开发预览按同一协议从受保护设备凭据派生，
// 服务端只见到公钥与摘要，私钥归属与保管仍在桌面一侧。
const seedSalt = Buffer.from('1214juben-device-v1')
const seedInfo = Buffer.from('1214juben-device-signing-v1')
const pkcs8Prefix = Buffer.from('302e020100300506032b657004220420', 'hex')

export function challengePayload(id, nonce, scope) {
  return `${id}.${nonce}.${scope}`
}

export function decodePublicKey(publicKey) {
  if (typeof publicKey !== 'string' || !publicKey) throw new RangeError('设备公钥无效。')
  const raw = Buffer.from(publicKey, 'base64')
  if (raw.length !== 32 || raw.toString('base64') !== publicKey) throw new RangeError('设备公钥无效。')
  return raw
}

export function keyDigest(publicKey) {
  return createHash('sha256').update(decodePublicKey(publicKey)).digest('hex')
}

export function deviceKeyFromCredential(credential) {
  const secret = typeof credential === 'string' ? Buffer.from(credential, 'hex') : Buffer.from(credential ?? [])
  if (secret.length !== 32) throw new RangeError('设备凭据无效。')
  const seed = Buffer.from(hkdfSync('sha256', secret, seedSalt, seedInfo, 32))
  const privateKey = createPrivateKey({ key: Buffer.concat([pkcs8Prefix, seed]), format: 'der', type: 'pkcs8' })
  const publicKey = createPublicKey(privateKey)
  const raw = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url')
  return {
    publicKey: raw.toString('base64'),
    sign(payload) {
      return sign(null, Buffer.from(payload, 'utf8'), privateKey).toString('base64')
    },
  }
}

export function verifySignature(publicKey, payload, signature) {
  try {
    if (typeof signature !== 'string') return false
    const raw = Buffer.from(signature, 'base64')
    if (raw.length !== 64 || raw.toString('base64') !== signature) return false
    const key = createPublicKey({
      key: { kty: 'OKP', crv: 'Ed25519', x: decodePublicKey(publicKey).toString('base64url') },
      format: 'jwk',
    })
    return verify(null, Buffer.from(payload, 'utf8'), key, raw)
  } catch {
    return false
  }
}
