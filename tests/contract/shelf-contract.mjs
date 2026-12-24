import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

// One shared behavior contract for the in-memory test double and the real
// ops/preview/shelf.mjs process adapter. Each implementation must behave the
// same way for the ordinary author save/readback/restore chain.
export function shelfContract(label, create) {
  test(`${label}：保存、读回、查找、重放、冲突、依赖与恢复共用同一契约`, async t => {
    const { shelf } = await create(t)
    const project = randomUUID()
    const target = { project, season:1, episode:1 }
    const blank = await shelf({ action:'read', target })
    assert.equal(blank.ok, true)
    assert.equal(blank.value.status, 'empty')
    assert.equal(blank.value.revision.number, 0)

    const base = blank.value.revision
    const operation = randomUUID()
    const saved = await shelf({ action:'save', target, operation, base, text:'第一版正文', dependencies:[] })
    assert.equal(saved.ok, true)
    assert.equal(saved.value.status, 'saved')
    assert.equal(saved.value.revision.number, 1)
    assert.equal(saved.value.text, '第一版正文')
    assert.equal(saved.value.receipt.operation, operation)
    assert.deepEqual(saved.value.receipt.target, target)

    const read = await shelf({ action:'read', target })
    assert.equal(read.ok, true)
    assert.equal(read.value.status, 'saved')
    assert.equal(read.value.text, '第一版正文')
    assert.equal(read.value.revision.number, 1)
    assert.equal(read.value.receipt.operation, operation)

    const found = await shelf({ action:'lookup', target, operation })
    assert.equal(found.ok, true)
    assert.equal(found.value.status, 'saved')
    assert.equal(found.value.text, '第一版正文')

    const replay = await shelf({ action:'save', target, operation, base, text:'第一版正文', dependencies:[] })
    assert.equal(replay.ok, true)
    assert.equal(replay.value.revision.number, 1)
    assert.equal(replay.value.receipt.operation, operation)
    assert.equal((await shelf({ action:'read', target })).value.revision.number, 1)

    const conflict = await shelf({ action:'save', target, operation, base, text:'另一段', dependencies:[] })
    assert.equal(conflict.ok, false)
    assert.equal(conflict.value.code, 'operation_conflict')
    assert.equal((await shelf({ action:'read', target })).value.text, '第一版正文')

    const staleOperation = randomUUID()
    const stale = await shelf({ action:'save', target, operation:staleOperation, base, text:'旧基稿', dependencies:[] })
    assert.equal(stale.ok, false)
    assert.equal(stale.value.code, 'edited')
    assert.equal((await shelf({ action:'read', target })).value.text, '第一版正文')
    const candidate = await shelf({ action:'lookup', target, operation:staleOperation })
    assert.equal(candidate.ok, true)
    assert.equal(candidate.value.status, 'candidate')
    assert.equal(candidate.value.text, '旧基稿')
    const staleReplay = await shelf({ action:'save', target, operation:staleOperation, base, text:'旧基稿', dependencies:[] })
    assert.equal(staleReplay.ok, false)
    assert.equal(staleReplay.value.code, 'edited')

    const second = await shelf({ action:'save', target, operation:randomUUID(), base:read.value.revision,
      text:'第二版正文', dependencies:[] })
    assert.equal(second.ok, true)
    assert.equal(second.value.revision.number, 2)

    const dependencyTarget = { project, season:1, document:'summary' }
    const dependencyBlank = await shelf({ action:'read', target:dependencyTarget })
    const dependencySaved = await shelf({ action:'save', target:dependencyTarget, operation:randomUUID(),
      base:dependencyBlank.value.revision, text:'总结一', dependencies:[] })
    assert.equal(dependencySaved.ok, true)
    const staleDependency = await shelf({ action:'save', target, operation:randomUUID(), base:second.value.revision,
      text:'第三版', dependencies:[{ target:dependencyTarget, revision:dependencyBlank.value.revision }] })
    assert.equal(staleDependency.ok, false)
    assert.equal(staleDependency.value.code, 'stale_inputs')

    const empty = await shelf({ action:'save', target, operation:randomUUID(), base:second.value.revision,
      text:'   ', dependencies:[] })
    assert.equal(empty.ok, false)
    assert.equal(empty.value.code, 'empty')

    const restoreOperation = randomUUID()
    const restored = await shelf({ action:'restore', target, operation:restoreOperation,
      base:second.value.revision, from:1 })
    assert.equal(restored.ok, true)
    assert.equal(restored.value.status, 'saved')
    assert.equal(restored.value.revision.number, 3)
    assert.equal(restored.value.text, '第一版正文')
    assert.equal(restored.value.receipt.operation, restoreOperation)
    assert.equal((await shelf({ action:'read', target })).value.text, '第一版正文')

    const restoreReplay = await shelf({ action:'restore', target, operation:restoreOperation,
      base:second.value.revision, from:1 })
    assert.equal(restoreReplay.ok, true)
    assert.equal(restoreReplay.value.revision.number, 3)
    assert.equal((await shelf({ action:'read', target })).value.revision.number, 3)

    const after = await shelf({ action:'save', target, operation:randomUUID(), base:restored.value.revision,
      text:'第四版正文', dependencies:[] })
    assert.equal(after.ok, true)
    assert.equal(after.value.revision.number, 4)
  })
}