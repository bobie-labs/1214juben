const frameLimit = 1024 * 1024

// A network chunk can split a Chinese character or the blank line between events.
export async function* dataEvents(body) {
  let buffer = ''
  for await (const chunk of body.pipeThrough(new TextDecoderStream('utf-8', { fatal: true }))) {
    buffer += chunk
    let boundary
    while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
      if (boundary.index > frameLimit) throw new Error('事件过大')
      const frame = buffer.slice(0, boundary.index)
      buffer = buffer.slice(boundary.index + boundary[0].length)
      const rows = frame.split(/\r?\n/).filter(row => row.startsWith('data:'))
      if (rows.length) yield rows.map(row => row.slice(5).replace(/^ /, '')).join('\n')
    }
    if (buffer.length > frameLimit) throw new Error('事件过大')
  }
}

// prompt_tokens includes cached input. Only the confirmed cumulative receipt counts.
function readCache(usage, input) {
  const hit = usage.prompt_cache_hit_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? 0
  if (!Number.isSafeInteger(hit) || hit < 0 || hit > input) return null
  return hit
}

export function readUsage(usage) {
  if (!usage) return null
  const { prompt_tokens: input, completion_tokens: output, total_tokens: total } = usage
  if (![input, output].every(value => Number.isSafeInteger(value) && value >= 0)) return null
  if (!Number.isSafeInteger(input + output) || (total != null && input + output !== total)) return null
  const cache = readCache(usage, input)
  if (cache === null) return null
  return cache ? { input, output, cache } : { input, output }
}
