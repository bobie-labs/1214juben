import assert from 'node:assert/strict'
import { join } from 'node:path'
import { createTempDirectory, removeTempDirectory, workspaceRoot } from '../../ops/verify/temp.mjs'
import { openJournal } from '../../apps/desktop/agent/journal.mjs'
import { openIndex } from '../../apps/desktop/agent/memory/index.mjs'
import { storyMemory } from '../../apps/desktop/agent/memory/service.mjs'
import { studioAgent } from '../../apps/desktop/agent/session.mjs'
import { openGoals } from '../../apps/desktop/agent/goals/engine.mjs'
import { openLedger } from '../../apps/gateway/src/usage/ledger.mjs'
import { bindDevice } from '../../apps/gateway/src/activation/device.mjs'
import { deviceKeyFromCredential } from '../../apps/gateway/src/activation/device-key.mjs'
import { openDeviceClient } from '../../apps/gateway/src/activation/device-client.mjs'

export function contextOf(messages) {
  const text = messages[1].content
  return JSON.parse(text.slice(text.indexOf('\n') + 1))
}

export async function openSeasonService({ state, shelf, provider, owner, fresh }) {
  const ledger = openLedger(join(state, 'gateway.sqlite'))
  const credits = openDeviceClient(bindDevice(ledger, owner, provider), deviceKeyFromCredential(owner), owner)
  if (fresh) assert.equal(credits.redeem(ledger.issue()).added, 100_000_000)
  const journal = openJournal(join(state, 'conversation.sqlite'))
  const index = openIndex(join(state, 'story-index.sqlite'), shelf)
  const memory = storyMemory(index, credits.write)
  const agent = studioAgent({ shelf, journal, write: credits.write, memory })
  const goals = openGoals({ file: join(state, 'writing-plans.sqlite'), journal, agent, shelf, credits, memory })
  return {
    ledger, credits, journal, index, memory, agent, goals,
    async close() {
      await goals.close()
      journal.close()
      index.close()
      ledger.close()
    },
  }
}

export async function closeSeasonService(opened, service) {
  const index = opened.indexOf(service)
  if (index < 0) return
  opened.splice(index, 1)
  await service.close()
}

export async function closeOpenedServices(opened, failure, label) {
  const cleanupErrors = []
  for (const service of opened.splice(0).reverse()) {
    try { await service.close() } catch (error) { cleanupErrors.push(error) }
  }
  if (!cleanupErrors.length) return
  if (!failure) throw cleanupErrors[0]
  failure.cleanupErrors = cleanupErrors
  console.error(label + ' cleanup failed: ' + cleanupErrors.map(error => error instanceof Error ? error.message : String(error)).join('; '))
}

export async function runSeasonJourney({ prefix, label, bin, report, run }) {
  const folder = createTempDirectory(workspaceRoot, prefix)
  const started = Date.now()
  let failure = null
  try {
    await run(bin, folder, report)
    report.phase = 'complete'
    report.elapsedMs = Date.now() - started
    console.log(label + ' journey verified: ' + JSON.stringify(report))
  } catch (error) {
    failure = error
    report.elapsedMs = Date.now() - started
    report.firstDeviation = {
      phase: report.phase,
      message: error instanceof Error ? error.message : String(error),
    }
    console.error(label + ' journey failed: ' + JSON.stringify(report))
    throw error
  } finally {
    try {
      removeTempDirectory(workspaceRoot, folder)
    } catch (error) {
      if (!failure) throw error
      failure.cleanupError = error
      console.error(label + ' cleanup failed: ' + error.message)
    }
  }
}
