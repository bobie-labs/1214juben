import assert from 'node:assert/strict'
import { test } from 'node:test'
import { modelsScope } from '../journeys/models-env.mjs'

const withOriginal = async (run) => {
  const original = process.env.STUDIO_MODELS_FILE
  try {
    await run()
  } finally {
    if (original === undefined) delete process.env.STUDIO_MODELS_FILE
    else process.env.STUDIO_MODELS_FILE = original
  }
}

test('模型环境按 host 作用域恢复，收尾报错也不泄漏给下一个 host', async () => {
  await withOriginal(async () => {
    delete process.env.STUDIO_MODELS_FILE
    const scope = modelsScope('missing-test-config')
    assert.equal(process.env.STUDIO_MODELS_FILE, 'missing-test-config')
    await assert.rejects(
      () => scope.finish({ finished: Promise.reject(new Error('收尾失败')) }),
      /收尾失败/,
    )
    assert.equal(process.env.STUDIO_MODELS_FILE, undefined)

    const second = modelsScope('missing-test-config')
    await second.finish({ finished: Promise.resolve() })
    assert.equal(process.env.STUDIO_MODELS_FILE, undefined)
  })
})

test('已有模型环境按原值还原，不被旅程覆盖', async () => {
  await withOriginal(async () => {
    process.env.STUDIO_MODELS_FILE = 'operator-models.md'
    const scope = modelsScope('missing-test-config')
    assert.equal(process.env.STUDIO_MODELS_FILE, 'missing-test-config')
    await scope.finish({ finished: Promise.resolve() })
    assert.equal(process.env.STUDIO_MODELS_FILE, 'operator-models.md')
  })
})

test('连续 host 各自持有模型环境，中间 host 收尾失败不污染下一个', async () => {
  await withOriginal(async () => {
    delete process.env.STUDIO_MODELS_FILE
    const running = []

    const first = modelsScope('missing-test-config')
    running.push(process.env.STUDIO_MODELS_FILE)
    await first.finish({ finished: Promise.resolve() })
    assert.equal(process.env.STUDIO_MODELS_FILE, undefined)

    const second = modelsScope('missing-test-config')
    running.push(process.env.STUDIO_MODELS_FILE)
    await assert.rejects(
      () => second.finish({ finished: Promise.reject(new Error('收尾失败')) }),
      /收尾失败/,
    )
    assert.equal(process.env.STUDIO_MODELS_FILE, undefined)

    const third = modelsScope('missing-test-config')
    running.push(process.env.STUDIO_MODELS_FILE)
    await third.finish({ finished: Promise.resolve() })
    assert.equal(process.env.STUDIO_MODELS_FILE, undefined)
    assert.deepEqual(running, ['missing-test-config', 'missing-test-config', 'missing-test-config'])
  })
})
