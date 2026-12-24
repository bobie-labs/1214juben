import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { openShelf, shelfFailure } from '../../ops/preview/shelf.mjs'
import { createTempDirectory, removeTempDirectory, workspaceRoot } from '../../ops/verify/temp.mjs'
import { createMemoryShelf } from './memory-shelf.mjs'
import { shelfContract } from './shelf-contract.mjs'

shelfContract('内存替身', async () => {
  const shelf = createMemoryShelf()
  return { shelf }
})

function fixtureExec(store) {
  return (bin, args, options, callback) => {
    const child = new EventEmitter()
    child.stdin = {
      on() {},
      end(payload) {
        queueMicrotask(async () => {
          try {
            const request = JSON.parse(payload)
            const result = await store(request)
            if (result.ok) callback(null, JSON.stringify(result.value), '')
            else callback(Object.assign(new Error('exit 1'), { code:1 }), JSON.stringify(result.value), '')
          } catch (error) {
            callback(Object.assign(new Error(error.message), { code:1 }), 'not json', '')
          }
        })
      },
    }
    return child
  }
}

shelfContract('openShelf 适配器', async t => {
  const directory = createTempDirectory(workspaceRoot, 'shelf-contract-')
  t.after(() => removeTempDirectory(workspaceRoot, directory))
  const bin = join(directory, 'studio-local-fixture.exe')
  const folder = join(directory, 'store')
  await writeFile(bin, 'fixture')
  await mkdir(folder)
  const store = createMemoryShelf()
  const shelf = await openShelf(bin, folder, { exec:fixtureExec(store) })
  return { shelf }
})

test('openShelf 适配器：业务失败经统一失败映射返回，非业务退出仍拒绝', async t => {
  const directory = createTempDirectory(workspaceRoot, 'shelf-adapter-')
  t.after(() => removeTempDirectory(workspaceRoot, directory))
  const bin = join(directory, 'studio-local-fixture.exe')
  const folder = join(directory, 'store')
  await writeFile(bin, 'fixture')
  await mkdir(folder)
  const shelf = await openShelf(bin, folder, {
    exec(bin, args, options, callback) {
      const child = new EventEmitter()
      child.stdin = {
        on() {},
        end(payload) {
          const request = JSON.parse(payload)
          queueMicrotask(() => {
            if (request.action === 'read')
              return callback(Object.assign(new Error('boom'), { code:2 }), '', '')
            callback(Object.assign(new Error('exit 1'), { code:1 }), JSON.stringify({ code:'edited' }), '')
          })
        },
      }
      return child
    },
  })
  const target = { project:randomUUID(), season:1, episode:1 }
  const failed = await shelf({ action:'save', target, operation:randomUUID(),
    base:{ number:0, entry:'ep1' }, text:'正文' })
  assert.equal(failed.ok, false)
  assert.equal(failed.value.code, 'edited')
  assert.equal(failed.value.message, shelfFailure('save', { code:'edited' }).message)
  await assert.rejects(() => shelf({ action:'read', target }), /boom/)
})