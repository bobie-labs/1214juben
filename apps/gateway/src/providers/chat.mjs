import { loadRoutes } from './routes.mjs'
import { dataEvents, readUsage } from './events.mjs'

function requestBody(route, { messages, maxTokens, direct }) {
  if (!Array.isArray(messages) || !messages.length ||
      !Number.isSafeInteger(maxTokens) || maxTokens < 1) throw new TypeError('缺少对话或输出预算')
  const turns = messages.map(({ role, content }) => {
    if (!['system', 'user', 'assistant'].includes(role) || typeof content !== 'string' || !content.trim()) {
      throw new TypeError('对话内容无效')
    }
    return { role, content }
  })
  return JSON.stringify({
    model: route.model,
    messages: turns,
    max_tokens: maxTokens,
    stream: true,
    stream_options: { include_usage: true },
    ...(direct ? { thinking: { type: 'disabled' } } : {}),
  })
}

// This is a server-side adapter. The caller owns the request ID, quota and persistence.
// Never retry here. A broken stream can already have incurred provider usage.
export async function openModels({ file = process.env.STUDIO_MODELS_FILE, transport = fetch } = {}) {
  const routes = await loadRoutes(file)
  return async function write(request, onText) {
    const { slot = 'primary', signal } = request
    if (!Object.hasOwn(routes, slot) || typeof onText !== 'function') throw new TypeError('模型或输出目标无效')
    const route = routes[slot]
    const body = requestBody(route, request)
    const result = { slot, requested: route.model, reported: null, usage: null }
    let hasText = false
    let finish
    let delivering = false
    const until = AbortSignal.timeout(180_000)
    const stop = signal ? AbortSignal.any([signal, until]) : until
    try {
      stop.throwIfAborted()
      const response = await transport(route.url, {
        method: 'POST', body, signal: stop, redirect: 'error',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + route.key },
      })
      if (!response.ok || !response.body) {
        await response.body?.cancel()
        return { ...result, status: 'rejected', http: response.status }
      }
      let usage
      for await (const data of dataEvents(response.body)) {
        stop.throwIfAborted()
        if (data.trim() === '[DONE]') {
          result.usage = readUsage(usage)
          if (finish === 'length') return { ...result, status: 'truncated' }
          if (finish !== 'stop') return { ...result, status: 'incomplete' }
          return { ...result, status: hasText ? 'written' : 'empty' }
        }
        const chunk = JSON.parse(data)
        if (chunk.error) return { ...result, status: 'provider_error' }
        if (typeof chunk.model === 'string' && chunk.model.trim()) result.reported = chunk.model
        if (chunk.usage != null) usage = chunk.usage
        const choice = chunk.choices?.[0]
        if (!choice) continue
        const text = choice.delta?.content
        if (text) {
          if (typeof text !== 'string' || finish) return { ...result, status: 'incomplete' }
          hasText ||= Boolean(text.trim())
          delivering = true
          await onText(text)
          delivering = false
        }
        if (choice.finish_reason) {
          if (finish && choice.finish_reason !== finish) return { ...result, status: 'incomplete' }
          finish = choice.finish_reason
        }
      }
      return { ...result, status: 'incomplete' }
    } catch (error) {
      if (delivering) throw error
      if (signal?.aborted) return { ...result, status: 'stopped' }
      if (until.aborted) return { ...result, status: 'timeout' }
      // Network and JSON errors may contain credentials, hosts or unreleased text.
      return { ...result, status: 'interrupted' }
    }
  }
}
