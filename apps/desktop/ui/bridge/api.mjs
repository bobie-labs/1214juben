async function post(path, payload) {
  let response
  let result
  try {
    response = await fetch(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Studio-Request': 'desktop' },
      body: JSON.stringify(payload),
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

export function shelf(action, data = {}) {
  return post('/api/shelf', { ...data, action })
}

export function saveDraft(intent) {
  return post('/api/save', intent)
}
