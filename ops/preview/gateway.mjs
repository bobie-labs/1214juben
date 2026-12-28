import { join } from 'node:path'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'
import { testModeFromEnvironment } from '../../apps/gateway/src/usage/test-mode.mjs'
import { openModels } from '../../apps/gateway/src/providers/chat.mjs'
import { RouteConfigError } from '../../apps/gateway/src/providers/routes.mjs'
import { startGateway } from '../../apps/gateway/src/http/server.mjs'

let ledger
let gateway
let stopping

function stop() {
  return stopping ??= (async () => {
    try {
      await gateway?.close()
    } finally {
      if (ledger) {
        try { ledger.close() } catch (error) {
          console.error('网关关闭账本失败。')
          process.exitCode = 1
        }
      }
    }
  })()
}

try {
  const directory = process.env.STUDIO_CREDITS_DIR
  if (!directory) throw new Error('网关未指定本机开发积分目录。')
  const testMode = testModeFromEnvironment()
  if (testMode && process.env.STUDIO_MODELS_FILE) throw new Error('测试模式不读取真实模型配置。')
  ledger = openLedger(join(directory, 'gateway.sqlite'), { testMode })
  let provider
  if (testMode) {
    provider = async () => {
      throw new Error('测试模式禁止调用模型。')
    }
  } else {
    try { provider = await openModels() }
    catch (error) {
      if (error instanceof RouteConfigError) throw error
      throw new Error('网关无法读取模型配置。')
    }
  }
  gateway = await startGateway({ ledger, provider, versionRoot: process.env.STUDIO_VERSION_ROOT ?? null })
  console.log('开发网关仅监听本机回环地址：' + gateway.origin)
} catch (error) {
  await stop()
  console.error(error instanceof RouteConfigError ||
    (error instanceof Error && (error.message.startsWith('网关') || error.message.startsWith('测试模式')))
    ? error.message : '网关启动失败，请检查运行环境。')
  process.exitCode = 1
}

if (gateway) {
  let exiting = false
  const shutdown = async () => {
    if (exiting) return
    exiting = true
    await stop()
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
}
