import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createTempDirectory, removeTempDirectory } from './temp.mjs'

const execFileAsync = promisify(execFile)

const root = fileURLToPath(new URL('../../', import.meta.url))
const workflowsDir = join(root, '.github/workflows')
const sourceCheck = readFileSync(join(root, 'ops/verify/source-check.ps1'), 'utf8').replace(/\r\n/g, '\n')

const SHARED_RUNNER = ['self-hosted', 'Windows', 'X64', 'agentxinjuben-ci']
const TRUSTED_WORKFLOW_REF = 'bobie-labs/1214juben/.github/workflows/check.yml@refs/heads/main'
const TRUSTED_MAIN_GUARD = "github.repository == 'bobie-labs/1214juben' && github.ref == 'refs/heads/main' && github.ref_type == 'branch'"
const TOP_LEVEL_PERMISSIONS = { contents: 'read', issues: 'read', 'pull-requests': 'read', actions: 'read' }
const REQUIRED_JOB_PERMISSIONS = {
  approve: { 'pull-requests': 'read', issues: 'read' },
  check: { contents: 'read', 'pull-requests': 'read' },
  windows: { contents: 'read', 'pull-requests': 'read' },
}
const ALLOWED_ACTION = /^actions\/(checkout|setup-node|upload-artifact)@[0-9a-f]{40}$/
const ALLOWED_JOB_KEYS = {
  approve: ['if', 'runs-on', 'timeout-minutes', 'defaults', 'steps', 'permissions'],
  check: ['needs', 'if', 'runs-on', 'timeout-minutes', 'env', 'defaults', 'steps', 'permissions'],
  windows: ['needs', 'if', 'runs-on', 'timeout-minutes', 'env', 'defaults', 'steps', 'permissions'],
}
const ALLOWED_STEP_KEYS = ['name', 'uses', 'with', 'env', 'run', 'if']
const PREFLIGHT_STEP_RUN = "$ErrorActionPreference = 'Stop'\nif ([string]::IsNullOrWhiteSpace($env:PREFLIGHT_SCRIPT)) { throw 'Missing preflight script' }\n& ([scriptblock]::Create($env:PREFLIGHT_SCRIPT))"
const SCREENSHOT_UPLOAD_IF = "${{ inputs.deliver == true && !cancelled() && env.PREVIEW_OWNER != '' }}"
const PROGRAM_UPLOAD_IF = "${{ inputs.deliver == true && success() }}"
const CLEANUP_IF = "${{ always() && env.PREVIEW_OWNER != '' }}"
const isArtifactUpload = (step) => typeof step?.uses === 'string' && step.uses.startsWith('actions/upload-artifact@')
const isArtifactUploadNamed = (step, prefix) => isArtifactUpload(step) && typeof step.with?.name === 'string' && step.with.name.startsWith(prefix)
const isScreenshotUpload = (step) => isArtifactUploadNamed(step, 'studio-screens-')
const isProgramUpload = (step) => isArtifactUploadNamed(step, 'studio-local-')
const artifactUploads = (job) => job.steps.filter(isArtifactUpload)

function findColon(text) {
  let quote = null
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quote) {
      if (char === quote) quote = null
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      continue
    }
    if (char === ':') return index
  }
  return -1
}

function splitFlow(text) {
  const items = []
  let quote = null
  let start = 0
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quote) {
      if (char === quote) quote = null
      continue
    }
    if (char === "'" || char === '"') quote = char
    else if (char === ',') {
      items.push(text.slice(start, index).trim())
      start = index + 1
    }
  }
  const tail = text.slice(start).trim()
  if (tail) items.push(tail)
  return items
}

function parseScalar(raw) {
  const text = raw.trim()
  if (!text) return ''
  if (text.startsWith('[') && text.endsWith(']')) return splitFlow(text.slice(1, -1)).map(parseScalar)
  if ((text.startsWith("'") && text.endsWith("'")) || (text.startsWith('"') && text.endsWith('"'))) {
    return text.slice(1, -1)
  }
  if (text === 'true') return true
  if (text === 'false') return false
  if (text === 'null' || text === '~') return null
  return text
}

function parseWorkflow(source) {
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  let index = 0
  const indentOf = (line) => line.length - line.trimStart().length
  const nextContent = (start) => {
    let cursor = start
    while (cursor < lines.length) {
      const trimmed = lines[cursor].trim()
      if (trimmed === '' || trimmed.startsWith('#')) cursor += 1
      else break
    }
    return cursor
  }
  function parseBlock(indent) {
    index = nextContent(index)
    if (index >= lines.length) return null
    if (indentOf(lines[index]) < indent) return null
    return lines[index].trimStart().startsWith('- ') ? parseList(indent) : parseMap(indent)
  }
  function parseMap(indent) {
    const map = {}
    while (true) {
      index = nextContent(index)
      if (index >= lines.length) break
      const line = lines[index]
      const lineIndent = indentOf(line)
      if (lineIndent < indent) break
      if (lineIndent > indent) throw new Error(`unexpected indent at line ${index + 1}`)
      if (line.trimStart().startsWith('- ')) break
      const content = line.trim()
      const colon = findColon(content)
      if (colon < 0) throw new Error(`missing colon at line ${index + 1}`)
      const key = parseScalar(content.slice(0, colon))
      const rest = content.slice(colon + 1).trim()
      index += 1
      if (rest === '|' || rest === '|-' || rest === '>' || rest === '>-') {
        const chomp = rest.endsWith('-')
        const style = rest[0]
        const rawLines = []
        while (index < lines.length) {
          if (lines[index].trim() === '') {
            rawLines.push('')
            index += 1
            continue
          }
          if (indentOf(lines[index]) <= indent) break
          rawLines.push(lines[index])
          index += 1
        }
        const nonEmpty = rawLines.filter((line) => line.trim() !== '')
        const base = nonEmpty.length ? Math.min(...nonEmpty.map(indentOf)) : indent + 2
        const dedented = rawLines.map((line) => (line.trim() === '' ? '' : line.slice(base))).join('\n')
        let value = style === '>' ? dedented.replace(/\n/g, ' ') : dedented
        if (!chomp) value += '\n'
        map[key] = value
        continue
      }
      if (rest === '') {
        const next = nextContent(index)
        map[key] = next < lines.length && indentOf(lines[next]) > indent ? parseBlock(indentOf(lines[next])) : null
      } else {
        map[key] = parseScalar(rest)
      }
    }
    return map
  }
  function parseList(indent) {
    const list = []
    while (true) {
      index = nextContent(index)
      if (index >= lines.length) break
      const line = lines[index]
      const lineIndent = indentOf(line)
      if (lineIndent < indent) break
      if (lineIndent > indent) throw new Error(`unexpected list indent at line ${index + 1}`)
      if (!line.trimStart().startsWith('- ')) break
      const rest = line.trimStart().slice(2)
      index += 1
      const colon = findColon(rest)
      if (colon >= 0) {
        const item = {}
        const key = parseScalar(rest.slice(0, colon))
        const firstValue = rest.slice(colon + 1).trim()
        if (firstValue === '') {
          const next = nextContent(index)
          item[key] = next < lines.length && indentOf(lines[next]) > indent + 1 ? parseBlock(indentOf(lines[next])) : null
        } else {
          item[key] = parseScalar(firstValue)
        }
        const next = nextContent(index)
        if (next < lines.length && indentOf(lines[next]) > indent) {
          const more = parseBlock(indentOf(lines[next]))
          if (!more || typeof more !== 'object' || Array.isArray(more)) throw new Error('invalid list map continuation')
          Object.assign(item, more)
        }
        list.push(item)
      } else {
        list.push(parseScalar(rest))
      }
    }
    return list
  }
  const parsed = parseMap(0)
  index = nextContent(index)
  if (index < lines.length) throw new Error(`unparsed content at line ${index + 1}`)
  return parsed
}

function loadWorkflows(dir) {
  const files = readdirSync(dir).filter((file) => /\.ya?ml$/i.test(file)).sort()
  return new Map(files.map((file) => [file, readFileSync(join(dir, file), 'utf8').replace(/\r\n/g, '\n')]))
}

function labelList(job) {
  const value = job['runs-on']
  if (Array.isArray(value)) return value
  if (typeof value === 'string') return [value]
  return null
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key)
}

function sameFlatMap(actual, expected) {
  if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return false
  const actualKeys = Object.keys(actual)
  const expectedKeys = Object.keys(expected)
  if (actualKeys.length !== expectedKeys.length) return false
  return expectedKeys.every((key) => hasOwn(actual, key) && actual[key] === expected[key])
}

function expectEnv(errors, label, step, expected) {
  const actual = step.env === undefined ? null : step.env
  if (expected === null) {
    if (actual !== null) errors.push(`${label}: 不得设置 env`)
  } else if (!sameFlatMap(actual, expected)) {
    errors.push(`${label}: env 必须严格为 ${JSON.stringify(expected)}`)
  }
}

function expectWith(errors, label, step, expected) {
  if (!sameFlatMap(step.with, expected)) errors.push(`${label}: with 必须严格为已登记配置 ${JSON.stringify(expected)}`)
}

function expectRun(errors, label, step, { equals, includes }) {
  const run = typeof step.run === 'string' ? step.run.trim() : ''
  if (equals !== undefined && run !== equals) errors.push(`${label}: run 必须为 ${equals}`)
  for (const needle of includes || []) {
    if (!run.includes(needle)) errors.push(`${label}: 缺少必需执行内容 ${needle}`)
  }
}

function validateStepFields(errors, label, step) {
  if (!step || typeof step !== 'object' || Array.isArray(step)) {
    errors.push(`${label}: 步骤必须为映射`)
    return false
  }
  for (const field of Object.keys(step)) {
    if (!ALLOWED_STEP_KEYS.includes(field)) errors.push(`${label}: 未识别步骤配置 ${field}`)
  }
  if (step.run !== undefined && step.uses !== undefined) errors.push(`${label}: run 与 uses 不能同时声明`)
  if (step.run === undefined && step.uses === undefined) errors.push(`${label}: 缺少 run 或 uses`)
  const isGuardedStep = isScreenshotUpload(step) || isProgramUpload(step)
    || (typeof step.name === 'string' && step.name.includes('清理本次预览副本'))
  if (hasOwn(step, 'if') && !isGuardedStep) errors.push(`${label}: 必验步骤不得设置 if 跳过条件`)
  if (typeof step.uses === 'string') {
    if (!ALLOWED_ACTION.test(step.uses)) errors.push(`${label}: 未登记动作 ${step.uses}`)
  } else if (typeof step.run !== 'string') {
    errors.push(`${label}: 步骤必须提供字符串 run 或已登记 uses`)
  }
  return true
}

function validateApprovalJob(errors, workflow) {
  const job = workflow.jobs.approve
  if (!job) return
  if (job.env !== undefined) errors.push('check.yml:approve: 不得设置作业级 env')
  if (!Array.isArray(job.steps) || job.steps.length !== 1) {
    errors.push('check.yml:approve: 核准作业只允许一个受验脚本步骤，不得检出或运行其他动作')
    return
  }
  const step = job.steps[0]
  const label = 'check.yml:approve 步骤 0'
  if (step.uses !== undefined) errors.push(`${label}: 核准前不得检出或运行动作`)
  if (hasOwn(step, 'if')) errors.push(`${label}: 核准步骤不得设置跳过条件`)
  if (step.name !== '校验主线规则来源、PR、完整候选提交与原票') errors.push(`${label}: 未识别核准步骤名称`)
  expectEnv(errors, label, step, {
    GH_TOKEN: '${{ github.token }}',
    REPOSITORY: '${{ github.repository }}',
    PR_NUMBER: '${{ inputs.pr }}',
    EXPECTED_COMMIT: '${{ inputs.commit }}',
  })
  expectRun(errors, label, step, { includes: ['# BEGIN APPROVAL', '# END APPROVAL'] })
}

function validateHeavySteps(errors, workflow, jobId) {
  const job = workflow.jobs[jobId]
  if (!job || !Array.isArray(job.steps)) return
  const prefix = `check.yml:${jobId}`
  const expectedCount = jobId === 'check' ? 6 : 10
  if (job.steps.length !== expectedCount) errors.push(`${prefix}: 步骤数量必须为 ${expectedCount}，禁止新增或遗漏步骤`)
  const steps = job.steps
  const preflightEnv = {
    GH_TOKEN: '${{ github.token }}',
    REPOSITORY: '${{ github.repository }}',
    PR_NUMBER: '${{ inputs.pr }}',
    EXPECTED_COMMIT: '${{ inputs.commit }}',
  }
  const verifyEnv = { EXPECTED_COMMIT: '${{ inputs.commit }}', PR_NUMBER: '${{ inputs.pr }}' }
  const checkoutWith = { ref: '${{ inputs.commit }}', 'persist-credentials': false }
  const nodeWith = { 'node-version': '24', 'package-manager-cache': false }
  const preflightIndex = steps.findIndex((step) => step?.name === '执行前重新核对 PR 头与来源' || (typeof step?.run === 'string' && step.run.includes('PREFLIGHT_SCRIPT')))
  if (preflightIndex !== 0) errors.push(`${prefix}: 执行前复核必须在检出前作为第一步`)
  const preflight = steps[0]
  if (preflight) {
    const label = `${prefix} 步骤 0 执行前复核`
    if (preflight.name !== '执行前重新核对 PR 头与来源') errors.push(`${label}: 未识别执行前复核步骤`)
    if (preflight.uses !== undefined) errors.push(`${label}: 执行前复核不得调用动作`)
    expectEnv(errors, label, preflight, preflightEnv)
    expectRun(errors, label, preflight, { equals: PREFLIGHT_STEP_RUN })
  }
  const checkout = steps[1]
  if (checkout) {
    const label = `${prefix} 步骤 1 检出`
    if (!checkout.uses?.startsWith('actions/checkout@')) errors.push(`${label}: 必须使用已登记 checkout`)
    expectEnv(errors, label, checkout, null)
    expectWith(errors, label, checkout, checkoutWith)
  }
  const verify = steps[2]
  if (verify) {
    const label = `${prefix} 步骤 2 核对实际检出`
    if (verify.name !== '核对实际检出') errors.push(`${label}: 未识别核对步骤`)
    if (verify.uses !== undefined) errors.push(`${label}: 核对步骤不得调用动作`)
    expectEnv(errors, label, verify, verifyEnv)
    expectRun(errors, label, verify, {
      includes: ['git rev-parse HEAD', 'Checkout mismatch', 'candidate=$head rules=$env:RULES_SHA run=$env:GITHUB_RUN_ID/$env:GITHUB_RUN_ATTEMPT'],
    })
  }
  const node = steps[3]
  if (node) {
    const label = `${prefix} 步骤 3 工具链`
    if (!node.uses?.startsWith('actions/setup-node@')) errors.push(`${label}: 必须使用已登记 setup-node`)
    expectEnv(errors, label, node, null)
    expectWith(errors, label, node, nodeWith)
  }
  if (jobId === 'check') {
    const repo = steps[4]
    if (repo) {
      const label = `${prefix} 步骤 4 仓库检查`
      if (repo.name !== 'G01/G02 仓库检查') errors.push(`${label}: 未识别仓库检查步骤`)
      expectEnv(errors, label, repo, null)
      expectRun(errors, label, repo, { includes: ['node ops/verify/repository.mjs', 'if ($LASTEXITCODE)', 'throw'] })
    }
    const source = steps[5]
    if (source) {
      const label = `${prefix} 步骤 5 源码包核验`
      if (source.name !== '从 HEAD 源码包独立编译、测试与空库核验') errors.push(`${label}: 未识别源码包核验步骤`)
      expectEnv(errors, label, source, null)
      expectRun(errors, label, source, { equals: './ops/verify/source-check.ps1' })
    }
    return
  }
  const script = steps[4]
  if (script) {
    const label = `${prefix} 步骤 4 Windows 全检`
    if (script.name !== '仓库、契约和 Windows 进程读回') errors.push(`${label}: 未识别 Windows 全检步骤`)
    expectEnv(errors, label, script, null)
    expectRun(errors, label, script, { equals: './ops/verify/windows.ps1' })
  }
  const digest = steps[5]
  if (digest) {
    const label = `${prefix} 步骤 5 摘要`
    if (digest.name !== '验证离开工具链的作品库，记录受验二进制摘要') errors.push(`${label}: 未识别摘要步骤`)
    expectEnv(errors, label, digest, { PR_NUMBER: '${{ inputs.pr }}' })
    expectRun(errors, label, digest, {
      includes: [
        "Join-Path $env:PREVIEW_DIR 'studio-local.exe'",
        'node ops/verify/portable.mjs',
        'Get-FileHash',
        'studio-local candidate=$env:CANDIDATE_COMMIT rules=$env:RULES_SHA run=$env:GITHUB_RUN_ID/$env:GITHUB_RUN_ATTEMPT pr=$env:PR_NUMBER sha256=$digest',
      ],
    })
  }
  const journeys = steps[6]
  if (journeys) {
    const label = `${prefix} 步骤 6 窗口旅程`
    if (journeys.name !== '独立浏览器从空作品库到跨季重开') errors.push(`${label}: 未识别窗口旅程步骤`)
    expectEnv(errors, label, journeys, { JOURNEY_SEASON_200: '${{ inputs.season200 }}' })
    expectRun(errors, label, journeys, { equals: './ops/verify/journeys.ps1' })
  }
  const screens = steps[7]
  if (screens) {
    const label = `${prefix} 步骤 7 截图产物`
    if (!screens.uses?.startsWith('actions/upload-artifact@')) errors.push(`${label}: 必须使用已登记产物上传`)
    expectEnv(errors, label, screens, null)
    expectWith(errors, label, screens, {
      name: 'studio-screens-${{ inputs.commit }}-${{ github.run_id }}-${{ github.run_attempt }}',
      path: '${{ env.PREVIEW_DIR }}/screens/*.png',
      'if-no-files-found': 'error',
      'retention-days': '3',
    })
    if (screens.with?.['if-no-files-found'] !== 'error') errors.push(`${label}: 显式取件缺截图必须报错`)
    if (screens.if !== SCREENSHOT_UPLOAD_IF) errors.push(`${label}: 截图上传必须显式取件 deliver == true，并保留原 !cancelled 与本次预览归属守卫`)
  }
  const local = steps[8]
  if (local) {
    const label = `${prefix} 步骤 8 程序产物`
    if (!local.uses?.startsWith('actions/upload-artifact@')) errors.push(`${label}: 必须使用已登记产物上传`)
    expectEnv(errors, label, local, null)
    expectWith(errors, label, local, {
      name: 'studio-local-${{ inputs.commit }}-${{ github.run_id }}-${{ github.run_attempt }}',
      path: '${{ env.PREVIEW_DIR }}/studio-local.exe',
      'if-no-files-found': 'error',
      'retention-days': '3',
    })
    if (local.with?.['if-no-files-found'] !== 'error') errors.push(`${label}: 显式取件缺程序必须报错`)
    if (local.if !== PROGRAM_UPLOAD_IF) errors.push(`${label}: 程序产物上传必须显式取件 deliver == true 且 success()`)
  }
  const cleanup = steps[9]
  if (cleanup) {
    const label = `${prefix} 步骤 9 清理`
    if (cleanup.name !== '清理本次预览副本') errors.push(`${label}: 未识别清理步骤`)
    if (cleanup.uses !== undefined) errors.push(`${label}: 清理不得调用动作`)
    expectEnv(errors, label, cleanup, null)
    expectRun(errors, label, cleanup, { equals: './ops/verify/cleanup-preview.ps1' })
    if (cleanup.if !== CLEANUP_IF) errors.push(`${label}: 清理必须在本次预览归属后 always 执行，不得依赖取件`)
  }
}

function validateWorkflowSet(workflows) {
  const errors = []
  const covered = new Set()
  const parsed = new Map()
  for (const [file, source] of workflows) {
    if (!/^[A-Za-z0-9._-]+\.ya?ml$/.test(file)) {
      errors.push(`${file}: 不是工作流文件`)
      continue
    }
    if (file !== 'check.yml') {
      errors.push(`${file}: 未登记工作流；只允许唯一受信入口 check.yml，禁止新增或可复用入口`)
      continue
    }
    let workflow
    try {
      workflow = typeof source === 'string' ? parseWorkflow(source) : source
    } catch (error) {
      errors.push(`${file}: YAML 解析失败: ${error.message}`)
      continue
    }
    parsed.set(file, workflow)
    if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow)) {
      errors.push(`${file}: 顶层必须是映射`)
      continue
    }
    const allowedTopKeys = ['name', 'run-name', 'on', 'env', 'permissions', 'concurrency', 'jobs']
    for (const key of Object.keys(workflow)) {
      if (!allowedTopKeys.includes(key)) errors.push(`${file}: 未识别顶层配置 ${key}`)
    }
    if (!workflow.name) errors.push(`${file}: 缺少 name`)
    if (typeof workflow['run-name'] !== 'string' || !workflow['run-name'].includes('取件 ${{ inputs.deliver }}')) {
      errors.push(`${file}: run-name 必须记录取件选择 inputs.deliver`)
    }
    const workflowEnv = workflow.env
    if (!workflowEnv || typeof workflowEnv !== 'object' || Array.isArray(workflowEnv) || Object.keys(workflowEnv).join(',') !== 'PREFLIGHT_SCRIPT') {
      errors.push('check.yml: 顶层 env 只允许 PREFLIGHT_SCRIPT')
    } else if (
      typeof workflowEnv.PREFLIGHT_SCRIPT !== 'string'
      || !workflowEnv.PREFLIGHT_SCRIPT.includes('# BEGIN PREFLIGHT')
      || !workflowEnv.PREFLIGHT_SCRIPT.includes('# END PREFLIGHT')
    ) {
      errors.push('check.yml: PREFLIGHT_SCRIPT 必须含完整受验脚本')
    }
    const triggers = workflow.on && typeof workflow.on === 'object' && !Array.isArray(workflow.on) ? Object.keys(workflow.on) : []
    if (triggers.length !== 1 || triggers[0] !== 'workflow_dispatch') {
      errors.push(`${file}: 只允许 workflow_dispatch 触发，禁止 workflow_call/pull_request 等入口`)
    }
    const inputs = workflow.on?.workflow_dispatch?.inputs
    if (!inputs || typeof inputs !== 'object' || Object.keys(inputs).sort().join(',') !== 'commit,deliver,pr,season200') {
      errors.push('check.yml: workflow_dispatch 只允许 pr/commit/season200/deliver 输入')
    } else {
      if (inputs.pr?.required !== true || inputs.commit?.required !== true) errors.push('check.yml: pr 和 commit 必须必填')
      if (hasOwn(inputs.pr, 'default') || hasOwn(inputs.commit, 'default')) errors.push('check.yml: pr/commit 不得设置默认值')
      if (inputs.season200?.type !== 'boolean' || inputs.season200?.default !== false) errors.push('check.yml: season200 必须为默认 false 的布尔输入')
      if (inputs.deliver?.type !== 'boolean' || inputs.deliver?.default !== false) errors.push('check.yml: deliver 必须为默认 false 的布尔输入')
    }
    if (!sameFlatMap(workflow.permissions, TOP_LEVEL_PERMISSIONS)) {
      errors.push('check.yml: 顶层权限必须严格为只读 contents/issues/pull-requests/actions')
    }
    const concurrency = workflow.concurrency
    if (!concurrency || typeof concurrency !== 'object' || Array.isArray(concurrency)) {
      errors.push('check.yml: 缺少共享排队 concurrency')
    } else {
      for (const key of Object.keys(concurrency)) {
        if (!['group', 'queue', 'cancel-in-progress'].includes(key)) errors.push(`check.yml: 未识别并发配置 ${key}`)
      }
      if (concurrency.group !== '1214juben-shared-runner') errors.push('check.yml: 共享排队组不符')
      if (concurrency.queue !== 'max') errors.push('check.yml: 必须 queue: max，不取消在跑任务')
      if (concurrency['cancel-in-progress'] !== false) errors.push('check.yml: cancel-in-progress 必须为 false')
    }
    const jobs = workflow.jobs && typeof workflow.jobs === 'object' && !Array.isArray(workflow.jobs) ? workflow.jobs : null
    if (!jobs) {
      errors.push('check.yml: 缺少 jobs')
      continue
    }
    const jobNames = Object.keys(jobs).sort().join(',')
    if (jobNames !== 'approve,check,windows') errors.push(`check.yml: 只允许 approve/check/windows 三个作业，实际 ${jobNames}`)
    for (const [jobId, job] of Object.entries(jobs)) {
      const key = `check.yml:${jobId}`
      covered.add(key)
      if (!job || typeof job !== 'object' || Array.isArray(job)) {
        errors.push(`${key}: 作业必须是映射`)
        continue
      }
      const allowedKeys = ALLOWED_JOB_KEYS[jobId]
      for (const field of Object.keys(job)) {
        if (!allowedKeys?.includes(field)) errors.push(`${key}: 未识别作业配置 ${field}`)
      }
      if (job.if !== TRUSTED_MAIN_GUARD) errors.push(`${key}: if 必须严格等于可信 main 守卫，不允许恒真或其他表达式`)
      if (jobId === 'approve') {
        if (job.needs !== undefined) errors.push(`${key}: 核准作业不应依赖其他作业`)
      } else {
        const requiredNeed = jobId === 'check' ? 'approve' : 'check'
        if (job.needs !== requiredNeed) errors.push(`${key}: 必须显式 needs: ${requiredNeed}，串行 approve → check → windows`)
      }
      const labels = labelList(job)
      if (!labels || labels.length === 0) {
        errors.push(`${key}: 缺少可确认的运行位置`)
      } else if (labels.some((label) => /^(ubuntu|macos)(-|$)|^windows-/i.test(String(label)))) {
        errors.push(`${key}: 禁止托管运行位置 ${labels.join(',')}`)
      } else if (JSON.stringify(labels) !== JSON.stringify(SHARED_RUNNER)) {
        errors.push(`${key}: 未知或未登记运行位置 ${labels.join(',')}`)
      }
      if (job.defaults?.run?.shell !== 'powershell' || Object.keys(job.defaults || {}).join(',') !== 'run' || Object.keys(job.defaults?.run || {}).join(',') !== 'shell') {
        errors.push(`${key}: defaults 只允许 run.shell: powershell`)
      }
      let effectivePermissions = workflow.permissions
      if (hasOwn(job, 'permissions')) {
        const jobPermissions = job.permissions
        if (!jobPermissions || typeof jobPermissions !== 'object' || Array.isArray(jobPermissions)) {
          errors.push(`${key}: 作业权限必须为只读映射`)
        } else {
          for (const [scope, level] of Object.entries(jobPermissions)) {
            if (!hasOwn(TOP_LEVEL_PERMISSIONS, scope)) errors.push(`${key}: 未登记作业权限 ${scope}`)
            if (level !== 'read') errors.push(`${key}: 作业权限 ${scope} 必须只读 read`)
          }
          effectivePermissions = jobPermissions
        }
      }
      if (effectivePermissions && typeof effectivePermissions === 'object' && !Array.isArray(effectivePermissions)) {
        for (const [scope, level] of Object.entries(REQUIRED_JOB_PERMISSIONS[jobId] || {})) {
          if (effectivePermissions[scope] !== level) errors.push(`${key}: 有效权限缺少 ${scope}: ${level}`)
        }
        for (const [scope, level] of Object.entries(effectivePermissions)) {
          if (level !== 'read') errors.push(`${key}: 有效权限 ${scope} 必须只读 read`)
        }
      }
      const jobEnv = job.env
      if (jobEnv !== undefined) {
        if (!jobEnv || typeof jobEnv !== 'object' || Array.isArray(jobEnv)) errors.push(`${key}: 作业 env 必须为映射`)
        else if (hasOwn(jobEnv, 'GH_TOKEN')) errors.push(`${key}: 作业级不得持久化 GH_TOKEN`)
      }
      if (!Array.isArray(job.steps) || job.steps.length === 0) {
        errors.push(`${key}: 缺少显式步骤`)
        continue
      }
      for (let stepIndex = 0; stepIndex < job.steps.length; stepIndex += 1) {
        validateStepFields(errors, `${key} 步骤 ${stepIndex}`, job.steps[stepIndex])
      }
      if (jobId === 'approve') validateApprovalJob(errors, workflow)
      else validateHeavySteps(errors, workflow, jobId)
    }
  }
  const workflow = parsed.get('check.yml')
  if (workflow) {
    const approveEnv = workflow.jobs?.approve?.env
    if (approveEnv !== undefined && (!approveEnv || typeof approveEnv !== 'object' || Array.isArray(approveEnv))) {
      errors.push('check.yml:approve: 作业 env 必须为映射')
    }
    const checkEnv = workflow.jobs?.check?.env
    if (!sameFlatMap(checkEnv, { CANDIDATE_COMMIT: '${{ inputs.commit }}', RULES_SHA: '${{ github.sha }}' })) {
      errors.push('check.yml:check: env 必须严格固定 CANDIDATE_COMMIT 与 RULES_SHA')
    }
    const windowsEnv = workflow.jobs?.windows?.env
    if (!sameFlatMap(windowsEnv, {
      CANDIDATE_COMMIT: '${{ inputs.commit }}',
      RULES_SHA: '${{ github.sha }}',
      PREVIEW_DIR: 'target/preview-${{ github.run_id }}-${{ github.run_attempt }}',
    })) {
      errors.push('check.yml:windows: env 必须严格固定 CANDIDATE_COMMIT、RULES_SHA 与 PREVIEW_DIR')
    }
    const checkPreflight = workflow.jobs?.check?.steps?.[0]?.run
    const windowsPreflight = workflow.jobs?.windows?.steps?.[0]?.run
    if (typeof checkPreflight === 'string' && typeof windowsPreflight === 'string' && checkPreflight !== windowsPreflight) {
      errors.push('check.yml: check 与 windows 的执行前复核脚本必须完全一致')
    }
  }
  return { errors, covered }
}

function resolveExpressions(value, context) {
  if (typeof value !== 'string') return value
  return value.replace(/\$\{\{\s*([^}]+?)\s*\}\}/g, (_, expression) => {
    let current = context
    for (const part of expression.trim().split('.')) {
      if (current === null || current === undefined || !Object.prototype.hasOwnProperty.call(current, part)) {
        throw new Error(`unknown expression ${expression}`)
      }
      current = current[part]
    }
    return String(current)
  })
}

function resolvedRunContext(rules, candidate, runId, attempt, deliver = false) {
  return {
    inputs: { pr: '175', commit: candidate, season200: false, deliver },
    github: {
      sha: rules,
      ref: 'refs/heads/main',
      ref_type: 'branch',
      ref_name: 'main',
      repository: 'bobie-labs/1214juben',
      run_id: runId,
      run_attempt: attempt,
      actor: 'original-dispatcher',
      triggering_actor: 'rerun-actor',
      workflow_ref: TRUSTED_WORKFLOW_REF,
    },
  }
}

function extractStepRun(jobId, stepName) {
  const workflow = parseWorkflow(readFileSync(join(workflowsDir, 'check.yml'), 'utf8'))
  const step = workflow.jobs[jobId].steps.find((candidate) => candidate.name === stepName)
  assert.ok(step, `${jobId} missing ${stepName}`)
  return step.run
}

test('全部工作流只允许唯一受信入口，结构、条件、步骤与有效权限均受边界约束', () => {
  const workflows = loadWorkflows(workflowsDir)
  assert.deepEqual([...workflows.keys()], ['check.yml'])
  const result = validateWorkflowSet(workflows)
  assert.deepEqual(result.errors, [])
  assert.deepEqual([...result.covered].sort(), ['check.yml:approve', 'check.yml:check', 'check.yml:windows'])
  assert.match(sourceCheck, /git archive --format=zip/)
  assert.match(sourceCheck, /Expand-Archive/)
  assert.doesNotMatch(sourceCheck, /tar\.exe/)

  const mutate = (mutator) => {
    const map = new Map(workflows)
    const workflow = parseWorkflow(map.get('check.yml'))
    mutator(workflow)
    map.set('check.yml', workflow)
    return validateWorkflowSet(map).errors
  }
  const cases = [
    ['旧并行拓扑 check/windows 同依赖 approve', () => mutate((workflow) => { workflow.jobs.windows.needs = 'approve' }), /串行/],
    ['托管位置', () => mutate((workflow) => { workflow.jobs.windows['runs-on'] = 'ubuntu-latest' }), /托管/],
    ['未知位置', () => mutate((workflow) => { workflow.jobs.windows['runs-on'] = ['self-hosted', 'Linux', 'X64'] }), /运行位置/],
    ['旁路新增 workflow_dispatch 入口', () => {
      const map = new Map(workflows)
      map.set('bypass.yml', 'name: bypass\non: workflow_dispatch\njobs:\n  bypass:\n    runs-on: [self-hosted, Windows, X64, agentxinjuben-ci]\n    steps:\n      - run: echo bypass\n')
      return validateWorkflowSet(map).errors
    }, /未登记/],
    ['新增可复用 windows.yml 入口', () => {
      const map = new Map(workflows)
      map.set('windows.yml', 'name: windows\non: workflow_call\njobs:\n  windows:\n    runs-on: [self-hosted, Windows, X64, agentxinjuben-ci]\n    steps:\n      - run: echo bypass\n')
      return validateWorkflowSet(map).errors
    }, /未登记/],
    ['缺 main 守卫', () => mutate((workflow) => { workflow.jobs.approve.if = "github.repository == 'bobie-labs/1214juben'" }), /可信 main/],
    ['主线条件恒真但保留原比较字样', () => mutate((workflow) => { workflow.jobs.approve.if = `true || (${TRUSTED_MAIN_GUARD})` }), /可信 main/],
    ['执行前复核步骤 if: false', () => mutate((workflow) => { workflow.jobs.check.steps[0].if = false }), /必验步骤不得设置 if/],
    ['源码包独立验收步骤 if: false', () => mutate((workflow) => {
      workflow.jobs.check.steps.find((step) => typeof step.run === 'string' && step.run.includes('source-check.ps1')).if = false
    }), /必验步骤不得设置 if/],
    ['核准步骤 if: false', () => mutate((workflow) => { workflow.jobs.approve.steps[0].if = false }), /必验步骤不得设置 if|核准步骤不得设置/],
    ['源码包步骤 continue-on-error', () => mutate((workflow) => {
      workflow.jobs.check.steps.find((step) => typeof step.run === 'string' && step.run.includes('source-check.ps1'))['continue-on-error'] = true
    }), /未识别步骤配置 continue-on-error/],
    ['check 作业 continue-on-error', () => mutate((workflow) => { workflow.jobs.check['continue-on-error'] = true }), /未识别作业配置 continue-on-error/],
    ['check 作业级声明 contents 写权限', () => mutate((workflow) => { workflow.jobs.check.permissions = { contents: 'write' } }), /作业权限 contents 必须只读/],
    ['windows 作业级声明 pull-requests 写权限', () => mutate((workflow) => { workflow.jobs.windows.permissions = { contents: 'read', 'pull-requests': 'write' } }), /作业权限 pull-requests 必须只读/],
    ['check 作业级权限缺少 preflight 读数权限', () => mutate((workflow) => { workflow.jobs.check.permissions = { contents: 'read' } }), /有效权限缺少 pull-requests/],
    ['顶层权限写入', () => mutate((workflow) => { workflow.permissions.contents = 'write' }), /只读/],
    ['顶层 env 注入未登记配置', () => mutate((workflow) => { workflow.env.EXTRA = 'echo bypass' }), /顶层 env 只允许/],
    ['缺少 PREFLIGHT_SCRIPT', () => mutate((workflow) => { delete workflow.env.PREFLIGHT_SCRIPT }), /顶层 env 只允许/],
    ['PREFLIGHT_SCRIPT 缺结束标记', () => mutate((workflow) => { workflow.env.PREFLIGHT_SCRIPT = workflow.env.PREFLIGHT_SCRIPT.replace('# END PREFLIGHT', '') }), /PREFLIGHT_SCRIPT/],
    ['defaults 修改工作目录', () => mutate((workflow) => { workflow.jobs.check.defaults.run['working-directory'] = 'tmp' }), /defaults 只允许/],
    ['season200 默认改为 true', () => mutate((workflow) => { workflow.on.workflow_dispatch.inputs.season200.default = true }), /season200/],
    ['deliver 默认改为 true', () => mutate((workflow) => { workflow.on.workflow_dispatch.inputs.deliver.default = true }), /deliver 必须为默认 false/],
    ['缺少 deliver 输入', () => mutate((workflow) => { delete workflow.on.workflow_dispatch.inputs.deliver }), /workflow_dispatch 只允许/],
    ['run-name 不记录取件选择', () => mutate((workflow) => {
      workflow['run-name'] = workflow['run-name'].replace(' / 取件 ${{ inputs.deliver }}', '')
    }), /run-name 必须记录取件/],
    ['执行前复核改用内联脚本', () => mutate((workflow) => { workflow.jobs.windows.steps[0].run = "Write-Output 'bypass'" }), /执行前复核|run 必须为/],
    ['取消在跑任务', () => mutate((workflow) => { workflow.concurrency['cancel-in-progress'] = true }), /cancel-in-progress/],
    ['缺 queue: max', () => mutate((workflow) => { delete workflow.concurrency.queue }), /queue: max/],
    ['凭据持久化', () => mutate((workflow) => {
      const checkout = workflow.jobs.windows.steps.find((step) => step.uses?.startsWith('actions/checkout@'))
      checkout.with['persist-credentials'] = true
    }), /persist-credentials/],
    ['执行前复核挪到检出后', () => mutate((workflow) => {
      const steps = workflow.jobs.check.steps
      const preflight = steps.splice(0, 1)[0]
      steps.splice(2, 0, preflight)
    }), /执行前复核/],
    ['核准作业插入检出步骤', () => mutate((workflow) => {
      workflow.jobs.approve.steps.push({ uses: `actions/checkout@${'a'.repeat(40)}` })
    }), /核准作业只允许一个|核准前不得检出/],
    ['产物用规则 SHA 而非候选', () => mutate((workflow) => {
      const upload = artifactUploads(workflow.jobs.windows)[1]
      upload.with.name = 'studio-local-${{ github.sha }}-${{ github.run_id }}-${{ github.run_attempt }}'
    }), /程序产物|已登记配置/],
    ['截图产物缺少预览归属守卫', () => mutate((workflow) => {
      const upload = artifactUploads(workflow.jobs.windows)[0]
      upload.if = false
    }), /截图上传必须显式取件/],
    ['删除截图上传取件条件', () => mutate((workflow) => {
      delete artifactUploads(workflow.jobs.windows)[0].if
    }), /截图上传必须显式取件/],
    ['删除程序上传取件条件', () => mutate((workflow) => {
      delete artifactUploads(workflow.jobs.windows)[1].if
    }), /程序产物上传必须显式取件/],
    ['截图上传取件条件反向', () => mutate((workflow) => {
      artifactUploads(workflow.jobs.windows)[0].if = "${{ inputs.deliver != true && !cancelled() && env.PREVIEW_OWNER != '' }}"
    }), /截图上传必须显式取件/],
    ['程序上传取件条件反向', () => mutate((workflow) => {
      artifactUploads(workflow.jobs.windows)[1].if = "${{ inputs.deliver != true && success() }}"
    }), /程序产物上传必须显式取件/],
    ['显式取件缺截图放行', () => mutate((workflow) => {
      artifactUploads(workflow.jobs.windows)[0].with['if-no-files-found'] = 'warn'
    }), /显式取件缺截图必须报错/],
    ['上传步骤吞错', () => mutate((workflow) => {
      artifactUploads(workflow.jobs.windows)[0]['continue-on-error'] = true
    }), /未识别步骤配置 continue-on-error/],
    ['清理条件依赖取件', () => mutate((workflow) => {
      workflow.jobs.windows.steps.find((step) => step.name === '清理本次预览副本').if = "${{ inputs.deliver == true && always() && env.PREVIEW_OWNER != '' }}"
    }), /清理必须在本次预览归属后 always 执行/],
    ['必验步骤按取件跳过', () => mutate((workflow) => {
      workflow.jobs.windows.steps.find((step) => step.name === '独立浏览器从空作品库到跨季重开').if = "${{ inputs.deliver == true }}"
    }), /必验步骤不得设置 if/],
    ['整个作业按取件跳过', () => mutate((workflow) => {
      workflow.jobs.windows.if = `${TRUSTED_MAIN_GUARD} && inputs.deliver == true`
    }), /可信 main/],
  ]
  for (const [name, getErrors, pattern] of cases) {
    const errors = getErrors()
    assert.ok(errors.some((error) => pattern.test(error)), `${name}: ${JSON.stringify(errors)}`)
  }

  const temp = createTempDirectory(root, 'workflow-test-')
  try {
    const fixtureDir = join(temp, '.github/workflows')
    mkdirSync(fixtureDir, { recursive: true })
    for (const [file, source] of workflows) writeFileSync(join(fixtureDir, file), source, 'utf8')
    writeFileSync(join(fixtureDir, 'third-hosted.yml'), 'name: probe\non: workflow_dispatch\njobs:\n  probe:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo probe\n', 'utf8')
    const third = validateWorkflowSet(loadWorkflows(fixtureDir))
    assert.ok(third.errors.some((error) => error.includes('third-hosted.yml')), JSON.stringify(third.errors))
  } finally {
    removeTempDirectory(root, temp)
  }
})

test('串行依赖前项失败不启动下游，必验步骤不能被跳过或吞错，共用排队不取消在跑任务', () => {
  const check = parseWorkflow(readFileSync(join(workflowsDir, 'check.yml'), 'utf8'))
  assert.equal(check.concurrency.group, '1214juben-shared-runner')
  assert.equal(check.concurrency.queue, 'max')
  assert.equal(check.concurrency['cancel-in-progress'], false)
  const order = ['approve', 'check', 'windows']
  const schedule = (jobs, outcomes) => {
    const states = new Map()
    for (const jobId of order) {
      const needs = jobs[jobId].needs ? [].concat(jobs[jobId].needs) : []
      if (needs.every((need) => states.get(need) === 'success')) states.set(jobId, outcomes[jobId] || 'success')
    }
    return states
  }
  assert.deepEqual([...schedule(check.jobs, { approve: 'success', check: 'failure' }).keys()], ['approve', 'check'])
  assert.deepEqual([...schedule(check.jobs, { approve: 'failure' }).keys()], ['approve'])
  assert.deepEqual([...schedule(check.jobs, {}).keys()], order)
  const oldParallel = structuredClone(check.jobs)
  oldParallel.windows.needs = 'approve'
  assert.equal(schedule(oldParallel, { approve: 'success', check: 'failure' }).get('windows'), 'success')
  for (const jobId of order) {
    for (const step of check.jobs[jobId].steps) {
      const allowedGuard = isScreenshotUpload(step) || isProgramUpload(step)
        || step.name === '清理本次预览副本'
      if (allowedGuard) continue
      assert.equal(hasOwn(step, 'if'), false, `${jobId} required step must not be conditional`)
      assert.equal(hasOwn(step, 'continue-on-error'), false, `${jobId} required step must not ignore failure`)
    }
  }
})

test('受信复验默认只验证不上传，显式取件才按原归属与成功条件上传产物两步，清理不依赖取件', () => {
  const workflow = parseWorkflow(readFileSync(join(workflowsDir, 'check.yml'), 'utf8'))
  const deliver = workflow.on.workflow_dispatch.inputs.deliver
  assert.equal(deliver.type, 'boolean')
  assert.equal(deliver.default, false)
  for (const value of [false, true]) {
    const runName = resolveExpressions(workflow['run-name'], resolvedRunContext('b'.repeat(40), 'a'.repeat(40), '501', '2', value))
    assert.ok(runName.includes(`取件 ${value}`))
  }
  const steps = workflow.jobs.windows.steps
  const uploads = artifactUploads(workflow.jobs.windows)
  assert.equal(uploads.length, 2)
  assert.deepEqual(uploads.map((step) => step.with), [
    {
      name: 'studio-screens-${{ inputs.commit }}-${{ github.run_id }}-${{ github.run_attempt }}',
      path: '${{ env.PREVIEW_DIR }}/screens/*.png',
      'if-no-files-found': 'error',
      'retention-days': '3',
    },
    {
      name: 'studio-local-${{ inputs.commit }}-${{ github.run_id }}-${{ github.run_attempt }}',
      path: '${{ env.PREVIEW_DIR }}/studio-local.exe',
      'if-no-files-found': 'error',
      'retention-days': '3',
    },
  ])
  assert.equal(uploads[0].if, SCREENSHOT_UPLOAD_IF)
  assert.equal(uploads[1].if, PROGRAM_UPLOAD_IF)
  assert.match(uploads[0].if, /inputs\.deliver == true/)
  assert.match(uploads[0].if, /!cancelled\(\)/)
  assert.match(uploads[0].if, /env\.PREVIEW_OWNER != ''/)
  assert.match(uploads[1].if, /inputs\.deliver == true/)
  assert.match(uploads[1].if, /success\(\)/)
  for (const upload of uploads) {
    assert.equal(upload.with['if-no-files-found'], 'error')
    assert.equal(hasOwn(upload, 'continue-on-error'), false)
  }
  const cleanup = steps.find((step) => step.name === '清理本次预览副本')
  assert.equal(cleanup.if, CLEANUP_IF)
  assert.doesNotMatch(cleanup.if, /deliver/)
})

test('两个不同提交号分别标出规则与候选，检出、产物和消费端只用候选', () => {
  const workflow = parseWorkflow(readFileSync(join(workflowsDir, 'check.yml'), 'utf8'))
  const cases = [
    { rules: '1'.repeat(40), candidate: 'a'.repeat(40), runId: '501', attempt: '2', deliver: false },
    { rules: '3'.repeat(40), candidate: 'b'.repeat(40), runId: '502', attempt: '7', deliver: true },
  ]
  for (const { rules, candidate, runId, attempt, deliver } of cases) {
    const context = resolvedRunContext(rules, candidate, runId, attempt, deliver)
    assert.notEqual(rules, candidate)
    const runName = resolveExpressions(workflow['run-name'], context)
    assert.ok(runName.includes('PR #175'))
    assert.ok(runName.includes(candidate))
    assert.ok(runName.includes(rules))
    assert.ok(runName.includes(`取件 ${deliver}`))
    for (const jobId of ['check', 'windows']) {
      const job = workflow.jobs[jobId]
      assert.equal(resolveExpressions(job.env.CANDIDATE_COMMIT, context), candidate)
      assert.equal(resolveExpressions(job.env.RULES_SHA, context), rules)
      const checkout = job.steps.find((step) => step.uses?.startsWith('actions/checkout@'))
      assert.equal(resolveExpressions(checkout.with.ref, context), candidate)
      const verify = job.steps.find((step) => step.name === '核对实际检出')
      assert.equal(resolveExpressions(verify.env.EXPECTED_COMMIT, context), candidate)
      assert.match(verify.run, /candidate=\$head rules=\$env:RULES_SHA run=\$env:GITHUB_RUN_ID\/\$env:GITHUB_RUN_ATTEMPT/)
    }
    assert.equal(resolveExpressions(workflow.jobs.windows.env.PREVIEW_DIR, context), `target/preview-${runId}-${attempt}`)
    const uploads = artifactUploads(workflow.jobs.windows)
    assert.deepEqual(uploads.map((step) => resolveExpressions(step.with.name, context)), [
      `studio-screens-${candidate}-${runId}-${attempt}`,
      `studio-local-${candidate}-${runId}-${attempt}`,
    ])
    const digest = workflow.jobs.windows.steps.find((step) => typeof step.run === 'string' && step.run.includes('studio-local candidate='))
    assert.match(digest.run, /studio-local candidate=\$env:CANDIDATE_COMMIT rules=\$env:RULES_SHA run=\$env:GITHUB_RUN_ID\/\$env:GITHUB_RUN_ATTEMPT/)
  }
  const checklist = readFileSync(join(root, 'docs/检查表.md'), 'utf8')
  assert.ok(checklist.includes('studio-local-候选完整提交号-运行编号-尝试编号'))
  assert.ok(checklist.includes('studio-screens-候选完整提交号-运行编号-尝试编号'))
  assert.ok(checklist.includes('studio-local candidate=<候选提交号> rules=<规则提交号> run=<运行编号>/<尝试编号>'))
  assert.ok(checklist.includes('本仓已停用所有托管计算'))
  assert.ok(checklist.includes('后续正常 PR 直接沿用主线入口'))
  const readme = readFileSync(join(root, 'README.md'), 'utf8')
  const collaboration = readFileSync(join(root, 'docs/项目协作.md'), 'utf8')
  for (const doc of [checklist, readme, collaboration]) {
    assert.ok(doc.includes('受信'))
    assert.ok(doc.includes('-f deliver=true'))
    assert.ok(!doc.includes('.github/workflows/windows.yml'))
    assert.ok(!doc.includes('当前主线仍部署旧入口'))
  }
})

test('受信调度从 main 校验来源工作流、PR、完整候选与原票并分列派发人与重跑者', { skip: process.platform !== 'win32' }, async () => {
  const script = extractStepRun('approve', '校验主线规则来源、PR、完整候选提交与原票')
  const temp = createTempDirectory(root, 'workflow-test-')
  const scriptPath = join(temp, 'approval.ps1')
  writeFileSync(scriptPath, script, 'utf8')
  const candidate = 'a'.repeat(40)
  const rules = 'b'.repeat(40)
  const prNumber = '175'
  const issueNumber = '165'
  const freshPull = () => ({
    state: 'open',
    draft: false,
    merged_at: null,
    body: `Refs #${issueNumber}\n`,
    base: { ref: 'main', repo: { full_name: 'bobie-labs/1214juben' } },
    head: { ref: 'issue-165-trusted-ci', sha: candidate, repo: { full_name: 'bobie-labs/1214juben' } },
  })
  const fixture = { status: 200, pull: freshPull(), issue: { state: 'open' }, issueStatus: 200 }
  let lastAuthorization = ''
  const server = createServer((request, response) => {
    lastAuthorization = request.headers.authorization || ''
    const send = (status, body) => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(body))
    }
    if (request.url === `/repos/bobie-labs/1214juben/pulls/${prNumber}`) {
      if (fixture.status !== 200) return send(fixture.status, { message: 'fixture error' })
      return send(200, fixture.pull)
    }
    if (request.url === `/repos/bobie-labs/1214juben/issues/${issueNumber}`) {
      if (fixture.issueStatus !== 200) return send(fixture.issueStatus, { message: 'fixture error' })
      return send(200, fixture.issue)
    }
    send(404, { message: 'not found' })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const baseEnv = {
    ...process.env,
    GH_TOKEN: 'test-token',
    REPOSITORY: 'bobie-labs/1214juben',
    PR_NUMBER: prNumber,
    EXPECTED_COMMIT: candidate,
    GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
    GITHUB_SHA: rules,
    GITHUB_REF: 'refs/heads/main',
    GITHUB_REF_TYPE: 'branch',
    GITHUB_REF_NAME: 'main',
    GITHUB_ACTOR: 'original-dispatcher',
    GITHUB_TRIGGERING_ACTOR: 'rerun-actor',
    GITHUB_RUN_ID: '9001',
    GITHUB_RUN_ATTEMPT: '2',
    GITHUB_WORKFLOW_REF: TRUSTED_WORKFLOW_REF,
  }
  const run = async (overrides = {}) => {
    try {
      const result = await execFileAsync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath,
      ], { env: { ...baseEnv, ...overrides }, encoding: 'utf8', windowsHide: true, timeout: 20000 })
      return { ok: true, ...result }
    } catch (error) {
      return { ok: false, code: error.code, stdout: error.stdout || '', stderr: error.stderr || error.message }
    }
  }
  try {
    const positive = await run()
    assert.equal(positive.ok, true, positive.stderr)
    assert.match(positive.stdout, /Approved PR #175/)
    assert.ok(positive.stdout.includes(`@ ${candidate};`))
    assert.ok(positive.stdout.includes(`rules=${rules} ref=refs/heads/main`))
    assert.ok(positive.stdout.includes(`workflow=${TRUSTED_WORKFLOW_REF}`))
    assert.ok(positive.stdout.includes('dispatcher=original-dispatcher rerunner=rerun-actor'))
    assert.ok(positive.stdout.includes('run=9001/2'))
    assert.match(positive.stdout, /Refs #165 open/)
    assert.equal(lastAuthorization, 'Bearer test-token')
    const cases = [
      ['bad candidate format', () => {}, { EXPECTED_COMMIT: 'ABC' }, /Invalid candidate commit/],
      ['bad rules commit', () => {}, { GITHUB_SHA: 'not-a-sha' }, /Invalid rules commit/],
      ['wrong repository env', () => {}, { REPOSITORY: 'other/repo' }, /Unexpected repository/],
      ['non-main ref name', () => {}, { GITHUB_REF_NAME: 'issue-165-trusted-ci' }, /Trusted rules must be dispatched from main/],
      ['non-main ref', () => {}, { GITHUB_REF: 'refs/heads/issue-165-trusted-ci' }, /Trusted rules must be dispatched from main/],
      ['wrong ref type', () => {}, { GITHUB_REF_TYPE: 'tag' }, /Trusted rules must be dispatched from main/],
      ['missing source workflow', () => {}, { GITHUB_WORKFLOW_REF: '' }, /Trusted rules must come from check\.yml on main/],
      ['other source workflow on main', () => {}, { GITHUB_WORKFLOW_REF: 'bobie-labs/1214juben/.github/workflows/other.yml@refs/heads/main' }, /Trusted rules must come from check\.yml on main/],
      ['source workflow wrong ref', () => {}, { GITHUB_WORKFLOW_REF: 'bobie-labs/1214juben/.github/workflows/check.yml@refs/heads/issue-165-trusted-ci' }, /Trusted rules must come from check\.yml on main/],
      ['missing original dispatcher', () => {}, { GITHUB_ACTOR: '' }, /Missing original dispatcher/],
      ['missing rerunner', () => {}, { GITHUB_TRIGGERING_ACTOR: '' }, /Missing triggering actor/],
      ['pr closed', () => { fixture.pull.state = 'closed' }, {}, /PR must be open and unmerged/],
      ['pr draft', () => { fixture.pull.draft = true }, {}, /PR must not be a draft/],
      ['pr merged', () => { fixture.pull.merged_at = '2026-12-17T00:00:00Z' }, {}, /PR must be open and unmerged/],
      ['base repository wrong', () => { fixture.pull.base.repo.full_name = 'elsewhere/repo' }, {}, /PR target repository mismatch/],
      ['base branch wrong', () => { fixture.pull.base.ref = 'develop' }, {}, /PR must target main/],
      ['fork head', () => { fixture.pull.head.repo.full_name = 'elsewhere/repo' }, {}, /PR must come from a branch in this repository/],
      ['head sha moved', () => { fixture.pull.head.sha = 'c'.repeat(40) }, {}, /PR head commit does not match approved commit/],
      ['missing refs', () => { fixture.pull.body = 'no refs here' }, {}, /exactly one standalone Refs #<issue> line/],
      ['two refs', () => { fixture.pull.body = 'Refs #165\nRefs #166\n' }, {}, /exactly one standalone Refs #<issue> line/],
      ['refs points to pr', () => { fixture.issue.pull_request = {} }, {}, /points to a pull request/],
      ['refs issue closed', () => { fixture.issue.state = 'closed' }, {}, /is not open/],
      ['pr api error', () => { fixture.status = 404 }, {}, /Cannot read PR #175/],
      ['issue api error', () => { fixture.issueStatus = 404 }, {}, /Cannot read referenced issue #165/],
      ['bad pr number', () => {}, { PR_NUMBER: 'abc' }, /Invalid PR number/],
    ]
    for (const [name, mutateFixture, env, pattern] of cases) {
      fixture.status = 200
      fixture.issueStatus = 200
      fixture.pull = freshPull()
      fixture.issue = { state: 'open' }
      mutateFixture()
      const result = await run(env)
      assert.equal(result.ok, false, `${name} should fail: ${result.stdout}`)
      assert.match(result.stderr, pattern, `${name} rejection reason: ${result.stderr}`)
    }
  } finally {
    await new Promise((resolve) => server.close(resolve))
    removeTempDirectory(root, temp)
  }
})

test('重作业执行前用只读 API 重新核对 PR 头与可信来源，漂移或旁路即拒绝', { skip: process.platform !== 'win32' }, async () => {
  const workflow = parseWorkflow(readFileSync(join(workflowsDir, 'check.yml'), 'utf8'))
  const preflightScript = workflow.env.PREFLIGHT_SCRIPT
  assert.equal(typeof preflightScript, 'string')
  const checkStep = extractStepRun('check', '执行前重新核对 PR 头与来源')
  const windowsStep = extractStepRun('windows', '执行前重新核对 PR 头与来源')
  assert.equal(checkStep.trim(), windowsStep.trim())
  assert.equal(checkStep.trim(), PREFLIGHT_STEP_RUN)
  const temp = createTempDirectory(root, 'workflow-test-')
  const scriptPath = join(temp, 'preflight-step.ps1')
  writeFileSync(scriptPath, checkStep, 'utf8')
  const candidate = 'a'.repeat(40)
  const rules = 'b'.repeat(40)
  const prNumber = '175'
  const freshPull = () => ({
    state: 'open',
    draft: false,
    merged_at: null,
    base: { ref: 'main', repo: { full_name: 'bobie-labs/1214juben' } },
    head: { ref: 'issue-165-trusted-ci', sha: candidate, repo: { full_name: 'bobie-labs/1214juben' } },
  })
  const fixture = { status: 200, pull: freshPull() }
  const server = createServer((request, response) => {
    const send = (status, body) => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(body))
    }
    if (request.url === `/repos/bobie-labs/1214juben/pulls/${prNumber}`) {
      if (fixture.status !== 200) return send(fixture.status, { message: 'fixture error' })
      return send(200, fixture.pull)
    }
    send(404, { message: 'not found' })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const baseEnv = {
    ...process.env,
    GH_TOKEN: 'test-token',
    REPOSITORY: 'bobie-labs/1214juben',
    PR_NUMBER: prNumber,
    EXPECTED_COMMIT: candidate,
    GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
    GITHUB_SHA: rules,
    GITHUB_REF: 'refs/heads/main',
    GITHUB_REF_TYPE: 'branch',
    GITHUB_REF_NAME: 'main',
    GITHUB_RUN_ID: '9001',
    GITHUB_RUN_ATTEMPT: '2',
    GITHUB_WORKFLOW_REF: TRUSTED_WORKFLOW_REF,
    PREFLIGHT_SCRIPT: preflightScript,
  }
  const run = async (overrides = {}) => {
    try {
      const result = await execFileAsync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath,
      ], { env: { ...baseEnv, ...overrides }, encoding: 'utf8', windowsHide: true, timeout: 20000 })
      return { ok: true, ...result }
    } catch (error) {
      return { ok: false, code: error.code, stdout: error.stdout || '', stderr: error.stderr || error.message }
    }
  }
  try {
    const positive = await run()
    assert.equal(positive.ok, true, positive.stderr)
    assert.ok(positive.stdout.includes(`Preflight PR #175: candidate=${candidate} rules=${rules} workflow=${TRUSTED_WORKFLOW_REF} run=9001/2`))
    const cases = [
      ['missing preflight env', () => {}, { PREFLIGHT_SCRIPT: '' }, /Missing preflight script/],
      ['head moved before heavy job', () => { fixture.pull.head.sha = 'c'.repeat(40) }, {}, /PR head commit changed before heavy job/],
      ['pr closed', () => { fixture.pull.state = 'closed' }, {}, /PR must be open and unmerged/],
      ['pr draft', () => { fixture.pull.draft = true }, {}, /PR must not be a draft/],
      ['pr merged', () => { fixture.pull.merged_at = '2026-12-17T00:00:00Z' }, {}, /PR must be open and unmerged/],
      ['base branch wrong', () => { fixture.pull.base.ref = 'develop' }, {}, /PR must target main/],
      ['fork head', () => { fixture.pull.head.repo.full_name = 'elsewhere/repo' }, {}, /PR must come from a branch in this repository/],
      ['wrong repository env', () => {}, { REPOSITORY: 'other/repo' }, /Unexpected repository/],
      ['non-main ref', () => {}, { GITHUB_REF: 'refs/heads/issue-165-trusted-ci' }, /Heavy job must run from main/],
      ['non-main ref name', () => {}, { GITHUB_REF_NAME: 'issue-165-trusted-ci' }, /Heavy job must run from main/],
      ['missing source workflow', () => {}, { GITHUB_WORKFLOW_REF: '' }, /Heavy job must come from trusted workflow/],
      ['other source workflow on main', () => {}, { GITHUB_WORKFLOW_REF: 'bobie-labs/1214juben/.github/workflows/other.yml@refs/heads/main' }, /Heavy job must come from trusted workflow/],
      ['bad rules commit', () => {}, { GITHUB_SHA: 'not-a-sha' }, /Invalid rules commit/],
      ['bad candidate commit', () => {}, { EXPECTED_COMMIT: 'ABC' }, /Invalid candidate commit/],
      ['pr api error', () => { fixture.status = 404 }, {}, /Cannot read PR #175/],
      ['bad pr number', () => {}, { PR_NUMBER: 'abc' }, /Invalid PR number/],
    ]
    for (const [name, mutateFixture, env, pattern] of cases) {
      fixture.status = 200
      fixture.pull = freshPull()
      mutateFixture()
      const result = await run(env)
      assert.equal(result.ok, false, `${name} should fail: ${result.stdout}`)
      assert.match(result.stderr, pattern, `${name} rejection reason: ${result.stderr}`)
    }
  } finally {
    await new Promise((resolve) => server.close(resolve))
    removeTempDirectory(root, temp)
  }
})