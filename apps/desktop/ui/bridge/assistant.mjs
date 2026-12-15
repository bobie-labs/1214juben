async function request(path, data, signal) {
  const response = await fetch('/api/' + path,{
    method:'POST', headers:{ 'Content-Type':'application/json', 'X-Studio-Request':'desktop' },
    body:JSON.stringify(data), signal,
  })
  if (!response.ok) throw new Error((await response.json()).message || '操作未完成。')
  return response
}

export const research = async refresh => (await request('research',{refresh})).json()
export const comparison = async data => (await request('comparison',data)).json()
export const room = async data => (await request('room',data)).json()
export const goal = async data => (await request('goal',data)).json()
export const linked = async (data,signal) => (await request('linked',data,signal)).json()
export const remember = async data => (await request('memory',data)).json()
export const credits = async voucher => (await request('credits',{voucher})).json()
export const accept = async data => (await request('accept',data)).json()

const episodeUuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const episodeProposal = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === 2 && Object.hasOwn(value, 'episode') && Object.hasOwn(value, 'destination') &&
  Number.isInteger(value.episode) && value.episode >= 1 && value.episode <= 4294967295 &&
  (value.destination === 'sample' || value.destination === 'paper')

export async function stream(input, onText, signal, send = request, onResult) {
  const response = await send('write',input,signal)
  let pending = ''
  let alternative=0
  let state = 'waiting'
  let expected = 1
  let result, proposal
  const check = valid => {
    if (!valid) throw new Error('这段文字没有收全，正在核对本机记录。')
  }
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    pending += chunk
    const frames = pending.split(/\r?\n\r?\n/)
    pending = frames.pop()
    for (const frame of frames) {
      const fields = frame.split(/\r?\n/)
      const id = Number(fields.find(line => line.startsWith('id:'))?.slice(3))
      check(Number.isSafeInteger(id) && id > 0)
      if (id < expected) continue
      check(id === expected++ && !result)
      const event = JSON.parse(fields.find(line => line.startsWith('data:'))?.slice(5))
      if (input.kind==='compare' && state==='ended' && alternative===0 && event.type==='TEXT_MESSAGE_START') {
        alternative=1
        state='active'
      }
      const matches = event.messageId === (alternative?input.operation+'/2':input.operation)
      const run = event.runId === input.operation && event.threadId === input.project+'/'+input.season
      switch (event.type) {
        case 'RUN_STARTED': check(run && state === 'waiting'); state = 'active'; break
        case 'TEXT_MESSAGE_START': check(matches && event.role === 'assistant' && state === 'active'); state = 'writing'; break
        case 'TEXT_MESSAGE_CONTENT':
          check(matches && state === 'writing' && typeof event.delta === 'string' && event.delta)
          onText(event.delta,alternative)
          break
        case 'TEXT_MESSAGE_END': check(matches && state === 'writing'); state = 'ended'; break
        case 'RUN_ERROR': check(state !== 'waiting'); result = 'unfinished'; break
        case 'RUN_FINISHED': {
          const offered = Object.hasOwn(event,'proposal') || Object.hasOwn(event,'draftOperation') || Object.hasOwn(event,'replay')
          if (offered) {
            check(input.kind === 'talk' && run && (state === 'ended' || state === 'active'))
            check(event.proposal && episodeProposal(event.proposal) &&
              typeof event.draftOperation === 'string' && episodeUuid.test(event.draftOperation))
            check(event.replay === undefined || typeof event.replay === 'boolean')
            proposal = { episode:event.proposal.episode, destination:event.proposal.destination,
              operation:event.draftOperation, replay:event.replay === true }
            result = 'proposed'
            break
          }
          check(input.kind!=='compare' || alternative===1)
          check(run && (state === 'ended' ||
            (state === 'active' && input.kind === 'review' && event.result?.changed === false)))
          result = 'written'
          break
        }
        default: check(false)
      }
    }
  }
  check(result && !pending.trim())
  onResult?.(result === 'proposed' ? { state:result, proposal } : { state:result })
  return result
}
