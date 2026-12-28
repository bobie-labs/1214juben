const TEST_ENVIRONMENTS = new Set(['local', 'test'])
const NON_PRODUCTION_ENVIRONMENTS = new Set(['', 'development', 'local', 'test'])

export function testModeFromEnvironment(env = process.env) {
  const explicit = env.STUDIO_TEST_MODE
  if (explicit === undefined) return false
  if (explicit !== '1') throw new RangeError('测试模式只能显式设为 1。')
  const environment = env.STUDIO_ENV
  const nodeEnvironment = env.NODE_ENV ?? ''
  if (nodeEnvironment === 'production') {
    throw new RangeError('测试模式只能在本地或测试环境启用。')
  }
  if (!NON_PRODUCTION_ENVIRONMENTS.has(nodeEnvironment) || !TEST_ENVIRONMENTS.has(environment)) {
    throw new RangeError('测试模式必须在本地或测试环境中同时声明 STUDIO_ENV。')
  }
  return true
}
