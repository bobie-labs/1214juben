import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'
import { startGateway } from '../../apps/gateway/src/http/server.mjs'
import { deviceIdentity } from '../../apps/desktop/local/windows-device.mjs'
import { newDeviceCredential, openGatewayClient } from '../../ops/preview/gateway-client.mjs'

const repo = fileURLToPath(new URL('../../', import.meta.url))
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

async function until(check, timeout = 3000) {
  const started = Date.now()
  while (!(await check())) {
    if (Date.now() - started > timeout) throw new Error('等待条件超时')
    await pause(10)
  }
}

function abortable(promise, signal) {
  let abort
  const stopped = new Promise((_, reject) => {
    if (signal?.aborted) return reject(new Error('aborted'))
    signal?.addEventListener('abort', abort = () => reject(new Error('aborted')), { once: true })
  })
  return Promise.race([promise, stopped]).finally(() => {
    if (abort) signal.removeEventListener('abort', abort)
  })
}

// Independent gateway preview: real CLI composition, protected Windows device file and original editor UI.
// Only the supplier, ledger contents and gateway port are controlled test doubles.
export async function gatewayJourney(page, dir) {
  const bin = join(dir, 'studio-local.exe')
  const scratch = await mkdtemp(join(dir, 'gateway-'))
  const books = join(scratch, '作品')
  const device = join(scratch, '设备')
  const service = join(scratch, '独立网关')
  await mkdir(books)
  await mkdir(device)
  await mkdir(service)
  const ledger = openLedger(join(service, 'gateway.sqlite'))
  const owner = deviceIdentity(device)
  assert.equal(owner, deviceIdentity(device))
  const finish = Promise.withResolvers()
  const calls = []
  const receipt = {
    status: 'written', slot: 'primary', requested: 'writer', reported: 'writer-fixture',
    usage: { input: 20, output: 6 },
  }
  async function provider(request, onText) {
    calls.push(request)
    await onText('妹妹捏紧车票，')
    await abortable(finish.promise, request.signal)
    await onText('她是怕姐姐看见谁的名字？')
    return receipt
  }
  let gateway, child, childExit
  let ledgerClosed = false
  const button = name => page.getByRole('button', { name, exact: true })
  const click = name => button(name).click()
  try {
    gateway = await startGateway({ ledger, provider })
    const otherCode = ledger.issue()
    const other = openGatewayClient({ origin: gateway.origin, credential: newDeviceCredential() })
    assert.equal((await other.redeem(otherCode)).added, 100_000_000)

    const env = { ...process.env }
    delete env.STUDIO_MODELS_FILE
    delete env.STUDIO_CREDITS_DIR
    child = spawn(process.execPath, [
      join(repo, 'ops/preview/studio.mjs'), bin, books, '--gateway', gateway.origin, '--device', device,
    ], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    childExit = new Promise(resolve => {
      child.once('error', error => resolve({ error }))
      child.once('exit', (code, signal) => resolve({ code, signal }))
    })
    const origin = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('预览入口没有输出地址：' + stderr)), 15000)
      const check = () => {
        const found = /漫剧工坊 (http:\/\/127\.0\.0\.1:\d+)/.exec(stdout)
        if (!found) return
        clearTimeout(timer)
        resolve(found[1])
      }
      child.stdout.on('data', check)
      child.once('error', error => {
        clearTimeout(timer)
        reject(error)
      })
      child.once('exit', code => {
        clearTimeout(timer)
        reject(new Error('预览入口提前退出：' + code + ' ' + stderr))
      })
      check()
    })
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
    assert.match(gateway.origin, /^http:\/\/127\.0\.0\.1:\d+$/)
    assert.notEqual(origin, gateway.origin)

    await page.goto(origin)
    await button('新建第一部作品').waitFor()
    await click('积分与兑换')
    const wallet = page.locator('.wallet')
    await page.getByText('尚未激活', { exact: true }).waitFor()
    const voucher = page.getByLabel('兑换码', { exact: true })
    await voucher.fill(otherCode)
    await click('兑换 2,000 积分')
    await page.getByText('兑换码已绑定另一台电脑。', { exact: true }).waitFor()
    assert.doesNotMatch(await wallet.innerText(), /暂时无法响应|作品库/)
    const ownCode = ledger.issue()
    await voucher.fill(ownCode)
    await click('兑换 2,000 积分')
    await page.getByText('已增加 1,000 积分', { exact: true }).waitFor()
    await wallet.getByText('1,000', { exact: true }).waitFor()
    await click('关闭')
    assert.equal(ledger.balance(owner).balance_tokens, 100_000_000)
    console.log('Journey verified: protected device file, independent gateway balance and rejected foreign voucher')

    await click('新建作品')
    await page.getByLabel('作品名称').fill('车票上的海')
    await page.getByLabel('中国', { exact: true }).check()
    await click('开始创作')
    const input = page.getByLabel('说说你的想法')
    await input.waitFor()

    await input.fill('姐妹俩坐末班车，妹妹手里拿着 71 号票。')
    await click('发送')
    await page.getByText('妹妹捏紧车票，', { exact: true }).waitFor()
    await button('停一下').waitFor()
    const mid = ledger.balance(owner)
    assert.equal(mid.balance_tokens, 100_000_000)
    assert.equal(mid.pending, 'running')
    assert.equal(calls.length, 1)
    assert.ok(calls[0].messages.at(-1).content.includes('71 号票'))
    finish.resolve()
    await page.getByText(/谁的名字/).waitFor()
    await until(() => ledger.balance(owner).pending === undefined)
    const settled = ledger.balance(owner)
    assert.equal(settled.balance_tokens, 99_999_974)
    assert.deepEqual([settled.last[0].state, settled.last[0].input, settled.last[0].output, settled.last[0].model],
      ['settled', 20, 6, 'writer-fixture'])
    await page.locator('.inspiration .stop').waitFor({ state: 'hidden' })
    await until(async () => (await input.inputValue()) === '')
    await click('作品首页')
    await click('积分与兑换')
    await page.getByText('999.99974', { exact: true }).waitFor()
    const recent = await page.locator('.wallet').innerText()
    assert.match(recent, /输入 20/)
    assert.match(recent, /输出 6/)
    await click('关闭')
    console.log('Journey verified: first streamed text before usage, gateway receipt settles once')

    await gateway.close()
    await ledger.close()
    ledgerClosed = true
    await click('积分与兑换')
    await page.getByText(/积分服务暂时无法响应/).waitFor()
    const offline = await page.locator('.wallet').innerText()
    assert.doesNotMatch(offline, /尚未激活|本机余额|0\s*积分|作品库/)
    await click('关闭')
    console.log('Journey verified: gateway stopped, wallet reports unavailable instead of zero balance')

    await page.reload()
    await page.getByText('车票上的海', { exact: true }).first().click()
    await page.getByText(/谁的名字/).waitFor()
    assert.equal(calls.length, 1)
    assert.equal(ledgerClosed, true)

    await click('进入稿纸')
    await page.getByRole('heading', { name: '第 1 季 · 第 1 集' }).waitFor()
    const manual = '雨夜的车站，妹妹把 71 号票夹进本子。'
    await page.locator('#text').fill(manual)
    await page.locator('#save').click()
    await page.getByText('已保存 · 第 1 版', { exact: true }).waitFor()
    await page.reload()
    await page.locator('.cover').filter({ hasText: '车票上的海' }).click()
    await page.getByText('已保存 · 第 1 版', { exact: true }).waitFor()
    assert.equal(await page.locator('#text').inputValue(), manual)
    assert.equal(calls.length, 1)
    assert.equal(ledgerClosed, true)
    console.log('Journey verified: handwriting saves and reopens after the independent gateway stops')
  } finally {
    if (child && child.exitCode === null) {
      child.kill()
      await Promise.race([childExit, pause(5000)])
      if (child.exitCode === null) {
        child.kill('SIGKILL')
        await Promise.race([childExit, pause(2000)])
      }
    }
    await gateway?.close()
    if (!ledgerClosed) {
      try { ledger.close() } catch {}
    }
    await rm(scratch, { recursive: true, force: true, maxRetries: 2 })
  }
}
