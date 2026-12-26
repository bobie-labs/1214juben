import { openDeviceActivationProjection, readActivationAccount } from './activation-projection.mjs'

// 唯一激活读回用例：服务端是事实源，投影只保存非敏感最近读回。
export function openActivationCore({ directory, fetchAccount, classify } = {}) {
  const store = openDeviceActivationProjection({ directory })
  return {
    file: store.file,
    read: () => readActivationAccount({ store, fetchAccount, classify }),
  }
}
