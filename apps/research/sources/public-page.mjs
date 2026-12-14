import { get, Agent } from 'node:https'

// Keep proxy settings local to public research. The model gateway uses its own transport.
export async function readPublicPage(url, signal) {
  const timeout = AbortSignal.timeout(12000)
  const agent = new Agent({ proxyEnv:process.env })
  try {
    const response = await new Promise((resolve,reject)=>{
      const stop = signal ? AbortSignal.any([signal,timeout]) : timeout
      get(url, { agent, signal:stop }, resolve).on('error', reject)
    })
    if (response.statusCode!==200 || !response.headers['content-type']?.includes('text/html'))
      throw new Error('HTTP ' + response.statusCode)
    const chunks=[]
    let size=0
    for await (const chunk of response) {
      size+=chunk.length
      if (size>2_000_000) throw new Error('页面过大')
      chunks.push(chunk)
    }
    return Buffer.concat(chunks).toString('utf8')
  } finally { agent.destroy() }
}
