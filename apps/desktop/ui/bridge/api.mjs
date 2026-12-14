export async function shelf(action, data = {}) {
  let response
  let result
  try {
    response = await fetch('/api/shelf', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Studio-Request': 'desktop' },
      body: JSON.stringify({ ...data, action }),
    })
    result = await response.json()
  } catch {
    throw new Error('本机作品库连接已中断，请保留当前文字，重新打开工作台核对。')
  }
  if (!response.ok) {
    const error = new Error(result.message || '操作未完成，请重新打开作品核对。')
    error.code = result.code
    throw error
  }
  return result
}
