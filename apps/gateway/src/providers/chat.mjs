import { loadRoutes } from './routes.mjs'
import { windowsCredential } from './credential.mjs'
import { dataEvents, readUsage } from './events.mjs'
import { EPISODE_DRAFT_TOOL, readEpisodeProposal } from './episode-draft.mjs'

const middlewareRejectCodes = new Set([
  'INSUFFICIENT_BALANCE', 'INVALID_API_KEY', 'API_KEY_REQUIRED', 'API_KEY_DISABLED',
  'API_KEY_EXPIRED', 'USER_NOT_FOUND', 'USER_INACTIVE', 'ACCESS_DENIED',
  'SUBSCRIPTION_NOT_FOUND', 'SUBSCRIPTION_MAINTENANCE_FAILED', 'API_KEY_QUOTA_EXHAUSTED',
  'INVALID_AUTH_RATE_LIMITED', 'API_KEY_AUTH_OVERLOADED', 'api_key_in_query_deprecated',
  'GROUP_DELETED', 'GROUP_DISABLED',
])

function requestBody(route, { messages, maxTokens, direct, episodeDraft }) {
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
    ...(episodeDraft === true ? { tools: [EPISODE_DRAFT_TOOL] } : {}),
    ...(direct ? { thinking: { type: 'disabled' } } : {}),
  })
}

function applyToolDelta(call, deltas, finished) {
  if (finished || !Array.isArray(deltas) || deltas.length !== 1) return false
  const [part] = deltas
  if (!part || typeof part !== 'object' || Array.isArray(part)) return false
  const { index, id, type, function: fn } = part
  if (index !== 0) return false
  if (type !== undefined && type !== 'function') return false
  if (id !== undefined && (typeof id !== 'string' || !id)) return false
  if (fn !== undefined && (!fn || typeof fn !== 'object' || Array.isArray(fn))) return false
  if (fn?.name !== undefined && fn.name !== null && typeof fn.name !== 'string') return false
  if (fn?.arguments !== undefined && typeof fn.arguments !== 'string') return false
  if (id !== undefined) {
    if (call.id !== undefined && call.id !== id) return false
    call.id = id
  }
  if (typeof fn?.name === 'string') call.name += fn.name
  if (fn?.arguments !== undefined) call.arguments += fn.arguments
  return true
}

// A rejection body may never end. No wait on it may outlive `stop`: racing the
// abort signal bounds the read, and cancelling the body releases the stream.
async function awaitWithStop(promise, stop) {
  let onAbort
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      onAbort = () => reject(stop.reason)
      if (stop.aborted) onAbort()
      else stop.addEventListener('abort', onAbort, { once: true })
    })])
  } finally {
    if (onAbort) stop.removeEventListener('abort', onAbort)
  }
}

function cancelBody(response) {
  try { return Promise.resolve(response.body?.cancel?.()) }
  catch { return Promise.resolve() }
}
// This is a server-side adapter. The caller owns the request ID, quota and persistence.
// Only an HTTP 402 or 403 before any text may try the next key. Never retry any other failure:
// a broken stream can already have incurred provider usage.
export async function openModels({ file = process.env.STUDIO_MODELS_FILE, transport = fetch, readKey = windowsCredential } = {}) {
  const routes = await loadRoutes(file, readKey)
  const preferred = new Map()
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
    const start = preferred.get(slot) ?? 0
    try {
      for (let offset = 0; offset < route.keys.length; offset++) {
        const keyIndex = (start + offset) % route.keys.length
        stop.throwIfAborted()
        const response = await transport(route.url, {
          method: 'POST', body, signal: stop, redirect: 'error',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + route.keys[keyIndex] },
        })
        if (!response.ok || !response.body) {
          if ((response.status === 402 || response.status === 403) && !hasText &&
              offset < route.keys.length - 1) {
            // Rotate on the status alone. Reading the error body first would
            // hang on a stream that never ends, so cancel it instead; billing
            // evidence is only read when this rejection becomes the final one.
            try { await awaitWithStop(cancelBody(response), stop) }
            catch (error) { if (stop.aborted) throw error }
            continue
          }
          let code = null
          try {
            const parsed = JSON.parse(await awaitWithStop(response.text(), stop))
            if (route.url.origin === 'https://api.limingai.top' &&
                parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              if (typeof parsed.code === 'string' && typeof parsed.message === 'string' &&
                  middlewareRejectCodes.has(parsed.code)) code = parsed.code
              else if (typeof parsed.error?.code === 'string' &&
                  parsed.error.code === 'insufficient_quota' &&
                  typeof parsed.error.message === 'string') code = parsed.error.code
            }
          } catch (error) {
            if (stop.aborted) { cancelBody(response).catch(() => {}); throw error }
            code = null
          }
          return { ...result, status: 'rejected', http: response.status,
            ...(code ? { billable: false, code } : {}) }
        }
        preferred.set(slot, keyIndex)
        let usage
        let tool
        let toolBroken = false
        let hasTool = false
        for await (const data of dataEvents(response.body)) {
          stop.throwIfAborted()
          if (data.trim() === '[DONE]') {
            result.usage = readUsage(usage)
            if (finish === 'length') return { ...result, status: 'truncated' }
            if (finish === 'tool_calls') {
              if (request.episodeDraft === true && result.usage && !toolBroken &&
                  tool?.name === 'draft_episode') {
                const proposal = readEpisodeProposal(JSON.parse(tool.arguments))
                if (proposal) return { ...result, status: 'proposed', proposal }
              }
              return { ...result, status: 'incomplete' }
            }
            if (finish !== 'stop' || hasTool) return { ...result, status: 'incomplete' }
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
          if (choice.delta?.tool_calls != null) {
            const deltas = choice.delta.tool_calls
            if (!(Array.isArray(deltas) && deltas.length === 0)) {
              hasTool = true
              tool ??= { id: undefined, name: '', arguments: '' }
              if (!toolBroken && !applyToolDelta(tool, deltas, finish)) toolBroken = true
            }
          }
          if (choice.finish_reason) {
            if (finish && choice.finish_reason !== finish) return { ...result, status: 'incomplete' }
            finish = choice.finish_reason
          }
        }
        return { ...result, status: 'incomplete' }
      }
    } catch (error) {
      if (delivering) throw error
      if (signal?.aborted) return { ...result, status: 'stopped' }
      if (until.aborted) return { ...result, status: 'timeout' }
      // Network and JSON errors may contain credentials, hosts or unreleased text.
      return { ...result, status: 'interrupted' }
    }
  }
}
