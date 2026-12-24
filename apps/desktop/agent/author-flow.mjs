import { adoptionPlan, adoptionTarget, manualSaveIntent, readbackCheck } from '../planning/author-flow-core.mjs'

function requireThat(valid) {
  if (!valid) throw new RangeError('操作与当前作品不一致')
}

const refusal = (code, message, extra = {}) => ({ ok: false, value: { code, message, ...extra } })

export function openAuthorFlow({ shelf, journal }) {
  const pending = new Map()

  async function accept(input, { busy = false } = {}) {
    requireThat(!busy)
    const key = { project: input.project, season: input.season }
    const id = input.operation
    const latest = journal.page(key, input.part).at(-1)
    const info = adoptionTarget(key, latest, {
      operation: id, ...(input.asBrief === true ? { asBrief: true } : {}),
    })
    const compare = latest.kind === 'compare'
    const text = compare
      ? latest.meta?.versions?.[latest.meta?.decision?.choice]?.text
      : input.text ?? latest.body
    if (!compare && input.text === undefined && !latest.body?.trim()) {
      if (latest.kind === 'review' || latest.kind === 'retake')
        adoptionPlan({ key, turn: latest, ...info, text: latest.body })
      return refusal('empty_candidate', '这集没有新正文，已保留回复。请看过后再决定要不要重写本集。')
    }
    const plan = adoptionPlan({ key, turn: latest, ...info, text })

    const channel = [key.project, key.season, input.part, id].join('/')
    if (pending.has(channel)) return pending.get(channel)

    async function run() {
      const currentResult = await shelf({ action: 'read', target: plan.target })
      if (!currentResult.ok)
        return refusal(currentResult.value?.code ?? 'unavailable',
          currentResult.value?.message ?? '作品库读取失败，尚未保存这版候选。')
      const current = currentResult.value
      if (current?.receipt?.operation === id) {
        if (current.text !== plan.text)
          return refusal('operation_conflict', '同一操作号已保存了不同正文，不能冒充本次采用；请重开核对。',
            { savedRevision: current.revision?.number })
        if (current.status !== 'saved' || !Number.isSafeInteger(current.revision?.number))
          return refusal('readback_mismatch', '作品库记录的操作与已保存状态不一致，不能确认这版候选已保存。',
            { savedRevision: current.revision?.number })
        return { ok: true, value: { ...current, adoption: {
          state: 'replayed', via: 'read', message: '这版候选已保存过，已核对本机记录。',
        } } }
      }
      if (current?.revision?.number !== plan.base?.number)
        return refusal('edited', '这份稿件已有更新。你的改动已另存，当前版本未被覆盖。')
      if (plan.rejectSame && current.text === plan.text)
        return refusal('same', '这版和原稿相同，不重复存版。')

      const result = await shelf({
        action: plan.action, target: plan.target, operation: plan.operation, base: plan.base,
        text: plan.text, dependencies: plan.dependencies,
        ...(plan.references?.length ? { references: plan.references } : {}),
      })
      if (!result.ok) return result
      const readbackResult = await shelf({ action: 'read', target: plan.target })
      if (!readbackResult.ok)
        return refusal(readbackResult.value?.code ?? 'unavailable',
          readbackResult.value?.message ?? '保存后的读回失败，不能确认这版候选已保存；请重开核对。')
      const readback = readbackCheck({ plan, saved: result.value, current: readbackResult.value })
      if (!readback.ok)
        return refusal(readback.code, readback.message, {
          savedRevision: result.value?.revision?.number,
          readbackRevision: readbackResult.value?.revision?.number,
        })
      if (readback.state === 'superseded')
        return { ok: true, value: { ...readbackResult.value, adoption: {
          state: 'superseded', via: 'stored', message: '这版候选已保存过；当前稿件已有新版，没有覆盖。',
          currentRevision: readback.currentRevision,
        } } }
      return { ok: true, value: { ...readbackResult.value, adoption: {
        state: 'saved', via: 'readback', message: '已保存，已从本机读回。',
      } } }
    }

    let job
    job = run().finally(() => { if (pending.get(channel) === job) pending.delete(channel) })
    pending.set(channel, job)
    return job
  }

  async function save(input) {
    const plan = manualSaveIntent(input)
    const request = plan.action === 'restore'
      ? { action:'restore', target:plan.target, operation:plan.operation, base:plan.base, from:plan.from }
      : {
          action:'save', target:plan.target, operation:plan.operation, base:plan.base, text:plan.text,
          ...(plan.dependencies !== undefined ? { dependencies:plan.dependencies } : {}),
        }
    let result
    try { result = await shelf(request) }
    catch (error) {
      return refusal('verify',
        `保存请求未完成：${error?.message ?? '作品库连接中断'}。请保留文字，再点“核对保存”会核对同一次操作。`)
    }
    if (!result?.ok)
      return result ?? refusal('verify', '保存请求未完成。请保留文字，再点“核对保存”会核对同一次操作。')
    let readbackResult
    try { readbackResult = await shelf({ action:'read', target:plan.target }) }
    catch (error) {
      return refusal('verify',
        `已提交保存，但写后读回失败：${error?.message ?? '作品库连接中断'}。请保留文字，再点“核对保存”会核对同一次操作。`,
        { savedRevision:result.value?.revision?.number })
    }
    if (!readbackResult?.ok) {
      const reason = readbackResult?.value?.message ?? readbackResult?.value?.code ?? '作品库未返回结果'
      return refusal('verify',
        `已提交保存，但写后读回失败：${reason}。请保留文字，再点“核对保存”会核对同一次操作。`,
        { savedRevision:result.value?.revision?.number })
    }
    const checked = readbackCheck({ plan, saved:result.value, current:readbackResult.value })
    if (!checked.ok)
      return refusal(checked.code, checked.message, {
        savedRevision:result.value?.revision?.number,
        readbackRevision:readbackResult.value?.revision?.number,
      })
    if (checked.state === 'superseded')
      return { ok:true, value:{ ...result.value, readback:{
        state:'superseded', current:readbackResult.value, currentRevision:checked.currentRevision,
      } } }
    return { ok:true, value:{ ...result.value, readback:{ state:'confirmed' } } }
  }

  return { accept, save }
}
