async function request(path, data, signal) {
  const response = await fetch('/api/' + path,{
    method:'POST', headers:{ 'Content-Type':'application/json', 'X-Studio-Request':'desktop' },
    body:JSON.stringify(data), signal,
  })
  if (!response.ok) {
    const result = await response.json()
    const error = new Error(result.message || '操作未完成。')
    if (result.code) error.code = result.code
    // 主链给出的处置结论原样带到错误上，界面只投影它，不按错误码自己推断。
    error.disposition = result.disposition
    error.outcome = result.outcome
    throw error
  }
  return response
}

export const research = async refresh => (await request('research',{refresh})).json()
export const comparison = async data => (await request('comparison',data)).json()
export const room = async (data, signal) => (await request('room',data,signal)).json()
export const goal = async data => (await request('goal',data)).json()
export const handoff = async data => (await request('handoff',data)).json()
export const linked = async (data,signal) => (await request('linked',data,signal)).json()
export const remember = async data => (await request('memory',data)).json()
export const credits = async voucher => (await request('credits',{voucher})).json()
export const accept = async data => (await request('accept',data)).json()

export async function streamPlanning(input, onText, signal) {
  const scope = { project:input.project, season:input.season, part:'map' }
  const session = await room(scope, signal)
  const after = session.turns.at(-1)?.operation ?? null
  return stream({ ...input, ...scope, after }, onText, signal)
}

export async function stream(input, onText, signal, send = request) {
  const response = await send('write',input,signal)
  let pending = ''
  let alternative=0
  let state = 'waiting'
  let expected = 1
  let result, outcome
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
          check(!Object.hasOwn(event,'proposal') && !Object.hasOwn(event,'draftOperation') && !Object.hasOwn(event,'replay'))
          const proposed = input.kind === 'talk' && event.result && typeof event.result === 'object' &&
            !Array.isArray(event.result) && (Object.hasOwn(event.result,'proposal') || Object.hasOwn(event.result,'replay'))
          if (proposed) {
            check(run && (state === 'ended' || state === 'active'))
            check(event.result.replay === undefined || event.result.replay === true)
            if (event.result.replay === true) {
              check(!Object.hasOwn(event.result,'draftOperation'))
              outcome = { state:'proposed', replay:true }
            } else {
              const proposal = event.result.proposal
              check(proposal && typeof proposal === 'object' && !Array.isArray(proposal) &&
                typeof event.result.draftOperation === 'string' && event.result.draftOperation.length > 0)
              outcome = { state:'proposed', proposal:{ episode:proposal.episode,
                destination:proposal.destination, operation:event.result.draftOperation } }
            }
            result = 'proposed'
            break
          }
          check(input.kind!=='compare' || alternative===1)
          if (input.kind === 'review') {
            check(run && (state === 'ended' ? event.result === undefined :
              state === 'active' && event.result?.changed === false))
          } else {
            check(run && state === 'ended' && event.result === undefined)
          }
          result = 'written'
          break
        }
        default: check(false)
      }
    }
  }
  check(result && !pending.trim())
  return outcome ?? result
}
