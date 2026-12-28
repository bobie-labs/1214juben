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

test('openShelf 适配器：import_exact 沿正式作品库入口转发并使用恢复超时', async t => {
  const directory = createTempDirectory(workspaceRoot, 'shelf-exact-')
  t.after(() => removeTempDirectory(workspaceRoot, directory))
  const bin = join(directory, 'studio-local-fixture.exe')
  const folder = join(directory, 'store')
  await writeFile(bin, 'fixture')
  await mkdir(folder)
  let seen
  const shelf = await openShelf(bin, folder, {
    exec(bin, args, options, callback) {
      const child = new EventEmitter()
      child.stdin = {
        on() {},
        end(payload) {
          seen = { request:JSON.parse(payload), timeout:options.timeout }
          queueMicrotask(() => callback(null, JSON.stringify({ id:seen.request.project }), ''))
        },
      }
      return child
    },
  })
  const project = randomUUID()
  const result = await shelf({
    action:'import_exact', title:'恢复作品', market:'CN', project, season:1,
    expected_episodes:[1], episodes:[{ episode:1, text:'正文', sha256:'摘要' }],
  })
  assert.deepEqual(result, { ok:true, value:{ id:project } })
  assert.equal(seen.request.action, 'import_exact')
  assert.equal(seen.timeout, 120000)
})
