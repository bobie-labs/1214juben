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
const REGISTERED_WORKFLOWS = new Set(['check.yml', 'windows.yml'])
const ALLOWED_PERMISSION_SCOPES = new Set(['contents', 'issues', 'pull-requests', 'actions'])
const ALLOWED_ACTION = /^actions\/(checkout|setup-node|upload-artifact)@[0-9a-f]{40}$/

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

function trustedMainGuard(expression) {
  return typeof expression === 'string'
    && /github\.repository\s*==\s*'bobie-labs\/1214juben'/.test(expression)
    && /github\.ref\s*==\s*'refs\/heads\/main'/.test(expression)
    && /github\.ref_type\s*==\s*'branch'/.test(expression)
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
    if (!REGISTERED_WORKFLOWS.has(file)) {
      errors.push(`${file}: 未登记的工作流文件`)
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
    if (!workflow.name) errors.push(`${file}: 缺少 name`)
    const triggers = workflow.on && typeof workflow.on === 'object' && !Array.isArray(workflow.on) ? Object.keys(workflow.on) : []
    if (file === 'check.yml') {
      if (triggers.length !== 1 || triggers[0] !== 'workflow_dispatch') errors.push(`${file}: 只允许 workflow_dispatch 触发`)
    } else if (triggers.length !== 1 || triggers[0] !== 'workflow_call') {
      errors.push(`${file}: 只允许 workflow_call 触发`)
    }
    const permissions = workflow.permissions
    if (!permissions || typeof permissions !== 'object' || Array.isArray(permissions)) {
      errors.push(`${file}: 必须显式声明只读 permissions`)
    } else {
      for (const [scope, level] of Object.entries(permissions)) {
        if (!ALLOWED_PERMISSION_SCOPES.has(scope)) errors.push(`${file}: 未登记权限 ${scope}`)
        if (level !== 'read') errors.push(`${file}: 权限 ${scope} 必须只读 read`)
      }
      if (permissions.contents !== 'read') errors.push(`${file}: contents 必须只读 read`)
      if (file === 'check.yml' && (permissions.issues !== 'read' || permissions['pull-requests'] !== 'read')) {
        errors.push(`${file}: 需 issues/pull-requests 只读 read`)
      }
      if (file === 'windows.yml' && permissions['pull-requests'] !== 'read') errors.push(`${file}: 需 pull-requests 只读 read`)
    }
    const workflowEnv = workflow.env && typeof workflow.env === 'object' ? workflow.env : {}
    if (Object.prototype.hasOwnProperty.call(workflowEnv, 'GH_TOKEN')) errors.push(`${file}: 顶层不得持久化 GH_TOKEN`)
    const concurrency = workflow.concurrency
    if (file === 'check.yml') {
      if (!concurrency || typeof concurrency !== 'object' || Array.isArray(concurrency)) {
        errors.push(`${file}: 缺少共享排队 concurrency`)
      } else {
        if (concurrency.group !== '1214juben-shared-runner') errors.push(`${file}: 共享排队组不符`)
        if (concurrency.queue !== 'max') errors.push(`${file}: 必须 queue: max，不取消在跑任务`)
        if (concurrency['cancel-in-progress'] !== false) errors.push(`${file}: cancel-in-progress 必须为 false`)
      }
    } else if (concurrency && (typeof concurrency !== 'object' || concurrency.group !== '1214juben-shared-runner' || concurrency['cancel-in-progress'] !== false)) {
      errors.push(`${file}: 并发配置不符合共享排队组`)
    }
    const jobs = workflow.jobs && typeof workflow.jobs === 'object' && !Array.isArray(workflow.jobs) ? workflow.jobs : null
    if (!jobs) {
      errors.push(`${file}: 缺少 jobs`)
      continue
    }
    const jobNames = Object.keys(jobs).sort().join(',')
    if (file === 'check.yml' && jobNames !== 'approve,check,windows') errors.push(`check.yml: 只允许 approve/check/windows 三个作业，实际 ${jobNames}`)
    if (file === 'windows.yml' && jobNames !== 'windows') errors.push(`windows.yml: 只允许 windows 一个作业，实际 ${jobNames}`)
    for (const [jobId, job] of Object.entries(jobs)) {
      const key = `${file}:${jobId}`
      covered.add(key)
      if (!job || typeof job !== 'object' || Array.isArray(job)) {
        errors.push(`${key}: 作业必须是映射`)
        continue
      }
      if (!trustedMainGuard(job.if)) errors.push(`${key}: 必须在可信 main 上运行`)
      if (job.uses) {
        if (job.uses !== './.github/workflows/windows.yml') errors.push(`${key}: 只允许调用本地已登记 windows.yml，禁止未知可复用入口`)
        if (job['runs-on']) errors.push(`${key}: 调用可复用工作流不得另设 runs-on`)
        const callWith = job.with && typeof job.with === 'object' ? job.with : null
        if (!callWith || callWith.pr !== '${{ inputs.pr }}' || callWith.commit !== '${{ inputs.commit }}' || callWith.season200 !== '${{ inputs.season200 }}') {
          errors.push(`${key}: 必须完整传入 pr/commit/season200`)
        }
        continue
      }
      const labels = labelList(job)
      if (!labels || labels.length === 0) {
        errors.push(`${key}: 缺少可确认的运行位置`)
      } else if (labels.some((label) => /^(ubuntu|macos)(-|$)|^windows-/i.test(String(label)))) {
        errors.push(`${key}: 禁止托管运行位置 ${labels.join(',')}`)
      } else if (JSON.stringify(labels) !== JSON.stringify(SHARED_RUNNER)) {
        errors.push(`${key}: 未知或未登记运行位置 ${labels.join(',')}`)
      }
      if (!Array.isArray(job.steps) || job.steps.length === 0) {
        errors.push(`${key}: 缺少显式步骤`)
        continue
      }
      if (job.env && Object.prototype.hasOwnProperty.call(job.env, 'GH_TOKEN')) errors.push(`${key}: 作业级不得持久化 GH_TOKEN`)
      let firstCheckout = -1
      let checkoutCount = 0
      for (let stepIndex = 0; stepIndex < job.steps.length; stepIndex += 1) {
        const step = job.steps[stepIndex]
        if (!step || typeof step !== 'object') {
          errors.push(`${key} 步骤 ${stepIndex}: 无效步骤`)
          continue
        }
        const stepEnv = step.env && typeof step.env === 'object' ? step.env : {}
        if (Object.prototype.hasOwnProperty.call(stepEnv, 'GH_TOKEN')) {
          const run = typeof step.run === 'string' ? step.run : ''
          if (!run.includes('# BEGIN APPROVAL') && !run.includes('# BEGIN PREFLIGHT')) {
            errors.push(`${key} 步骤 ${stepIndex}: 只有核准/执行前复核步骤可持有 GH_TOKEN`)
          }
          if (stepEnv.GH_TOKEN !== '${{ github.token }}') errors.push(`${key} 步骤 ${stepIndex}: GH_TOKEN 必须是 github.token`)
        }
        if (typeof step.uses === 'string') {
          if (!ALLOWED_ACTION.test(step.uses)) errors.push(`${key} 步骤 ${stepIndex}: 未登记动作 ${step.uses}`)
          if (step.uses.startsWith('actions/checkout@')) {
            checkoutCount += 1
            if (firstCheckout < 0) firstCheckout = stepIndex
            const withMap = step.with && typeof step.with === 'object' ? step.with : {}
            if (withMap.ref !== '${{ inputs.commit }}') errors.push(`${key} 步骤 ${stepIndex}: 检出必须固定 inputs.commit`)
            if (withMap['persist-credentials'] !== false) errors.push(`${key} 步骤 ${stepIndex}: persist-credentials 必须为 false`)
          }
          continue
        }
        if (typeof step.run !== 'string') errors.push(`${key} 步骤 ${stepIndex}: 步骤缺少 run 或已登记 uses`)
      }
      if (jobId === 'approve') {
        if (checkoutCount > 0 || job.steps.some((step) => typeof step.uses === 'string')) errors.push(`${key}: 核准前不得检出或运行任何动作`)
        const approvalSteps = job.steps.filter((step) => typeof step.run === 'string' && step.run.includes('# BEGIN APPROVAL') && step.run.includes('# END APPROVAL'))
        if (approvalSteps.length !== 1) errors.push(`${key}: 缺少受验核准脚本`)
      } else {
        if (firstCheckout < 0) errors.push(`${key}: 缺少检出步骤`)
        const preflightIndex = job.steps.findIndex((step) => typeof step.run === 'string' && step.run.includes('# BEGIN PREFLIGHT') && step.run.includes('# END PREFLIGHT'))
        if (preflightIndex < 0) errors.push(`${key}: 缺少执行前重新核头脚本`)
        else if (preflightIndex !== 0) errors.push(`${key}: 执行前复核必须在任何候选脚本之前`)
        if (firstCheckout >= 0 && preflightIndex > firstCheckout) errors.push(`${key}: 执行前复核必须先于检出`)
      }
    }
  }
  const check = parsed.get('check.yml')
  const windows = parsed.get('windows.yml')
  if (check) {
    const jobs = check.jobs || {}
    if (jobs.approve && jobs.approve.needs) errors.push('check.yml:approve 不应依赖其他作业')
    if (jobs.check && jobs.check.needs !== 'approve') errors.push('check.yml:check 必须显式 needs: approve')
    if (jobs.windows && jobs.windows.needs !== 'check') errors.push('check.yml:windows 必须显式 needs: check，串行 approve → check → windows')
    if (!jobs.windows || jobs.windows.uses !== './.github/workflows/windows.yml') errors.push('check.yml:windows 必须调用 windows.yml')
    if (jobs.check && Array.isArray(jobs.check.steps)) {
      const env = jobs.check.env && typeof jobs.check.env === 'object' ? jobs.check.env : {}
      if (env.CANDIDATE_COMMIT !== '${{ inputs.commit }}' || env.RULES_SHA !== '${{ github.sha }}') {
        errors.push('check.yml:check 必须把候选和规则提交分别固定到 CANDIDATE_COMMIT 与 RULES_SHA')
      }
      const runs = jobs.check.steps.filter((step) => typeof step.run === 'string').map((step) => step.run).join('\n')
      if (!runs.includes('node ops/verify/repository.mjs')) errors.push('check.yml:check 缺少 repository.mjs')
      if (!runs.includes('./ops/verify/source-check.ps1')) errors.push('check.yml:check 缺少 source-check.ps1')
    }
  }
  if (windows) {
    const job = windows.jobs?.windows
    if (!job) errors.push('windows.yml: 缺少 windows 作业')
    else if (Array.isArray(job.steps)) {
      const env = job.env && typeof job.env === 'object' ? job.env : {}
      if (env.CANDIDATE_COMMIT !== '${{ inputs.commit }}' || env.RULES_SHA !== '${{ github.sha }}') {
        errors.push('windows.yml:windows 必须把候选和规则提交分别固定到 CANDIDATE_COMMIT 与 RULES_SHA')
      }
      const runs = job.steps.filter((step) => typeof step.run === 'string').map((step) => step.run).join('\n')
      for (const required of ['./ops/verify/windows.ps1', 'node ops/verify/portable.mjs', './ops/verify/journeys.ps1', './ops/verify/cleanup-preview.ps1']) {
        if (!runs.includes(required)) errors.push(`windows.yml:windows 缺少 ${required}`)
      }
      const uploads = job.steps.filter((step) => typeof step.uses === 'string' && step.uses.startsWith('actions/upload-artifact@'))
      if (uploads.length !== 2) errors.push('windows.yml:windows 必须上传截图和程序两个产物')
      const screen = uploads.find((step) => typeof step.with?.name === 'string' && step.with.name.startsWith('studio-screens-'))
      const local = uploads.find((step) => typeof step.with?.name === 'string' && step.with.name.startsWith('studio-local-'))
      if (!screen) errors.push('windows.yml:windows 缺少截图产物')
      else if (screen.with.name !== 'studio-screens-${{ inputs.commit }}-${{ github.run_id }}-${{ github.run_attempt }}') errors.push('windows.yml:windows 截图产物名必须绑定候选提交、运行编号和尝试编号')
      if (!local) errors.push('windows.yml:windows 缺少程序产物')
      else if (local.with.name !== 'studio-local-${{ inputs.commit }}-${{ github.run_id }}-${{ github.run_attempt }}') errors.push('windows.yml:windows 程序产物名必须绑定候选提交、运行编号和尝试编号')
      if (!screen || screen.if !== "${{ !cancelled() && env.PREVIEW_OWNER != '' }}") errors.push('windows.yml:windows 截图上传必须等本次预览归属')
      const cleanup = job.steps.find((step) => typeof step.name === 'string' && step.name.includes('清理本次预览副本'))
      if (!cleanup || cleanup.if !== "${{ always() && env.PREVIEW_OWNER != '' }}" || cleanup.run !== './ops/verify/cleanup-preview.ps1') {
        errors.push('windows.yml:windows 清理必须在本次预览归属后 always 执行')
      }
      const digest = job.steps.find((step) => typeof step.run === 'string' && step.run.includes('studio-local candidate='))
      if (!digest) errors.push('windows.yml:windows 摘要行必须同时记录候选和规则')
      else if (!digest.run.includes('studio-local candidate=$env:CANDIDATE_COMMIT rules=$env:RULES_SHA run=$env:GITHUB_RUN_ID/$env:GITHUB_RUN_ATTEMPT')) {
        errors.push('windows.yml:windows 摘要行字段不完整')
      }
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

function resolvedRunContext(rules, candidate, runId, attempt) {
  return {
    inputs: { pr: '165', commit: candidate, season200: false },
    github: {
      sha: rules,
      ref: 'refs/heads/main',
      ref_type: 'branch',
      ref_name: 'main',
      repository: 'bobie-labs/1214juben',
      run_id: runId,
      run_attempt: attempt,
      actor: 'dispatcher',
      triggering_actor: 'dispatcher',
      workflow_ref: 'bobie-labs/1214juben/.github/workflows/check.yml@refs/heads/main',
    },
  }
}

function extractScript(file, marker) {
  const workflow = parseWorkflow(readFileSync(join(workflowsDir, file), 'utf8'))
  const steps = Object.values(workflow.jobs).flatMap((job) => (Array.isArray(job.steps) ? job.steps : []))
  const step = steps.find((candidate) => typeof candidate.run === 'string' && candidate.run.includes(marker))
  assert.ok(step, `${file} missing ${marker}`)
  return step.run
}

test('全部工作流、可复用入口和新增文件都受结构与位置边界约束', () => {
  const workflows = loadWorkflows(workflowsDir)
  const result = validateWorkflowSet(workflows)
  assert.deepEqual(result.errors, [])
  assert.deepEqual([...result.covered].sort(), ['check.yml:approve', 'check.yml:check', 'check.yml:windows', 'windows.yml:windows'])
  assert.match(sourceCheck, /git archive --format=zip/)
  assert.match(sourceCheck, /Expand-Archive/)
  assert.doesNotMatch(sourceCheck, /tar\.exe/)

  const mutate = (file, mutator) => {
    const map = new Map(workflows)
    const workflow = parseWorkflow(map.get(file))
    mutator(workflow)
    map.set(file, workflow)
    return validateWorkflowSet(map).errors
  }
  const cases = [
    ['旧并行拓扑 check/windows 同依赖 approve', () => mutate('check.yml', (workflow) => { workflow.jobs.windows.needs = 'approve' }), /串行/],
    ['托管位置', () => mutate('windows.yml', (workflow) => { workflow.jobs.windows['runs-on'] = 'ubuntu-latest' }), /托管/],
    ['未知位置', () => mutate('windows.yml', (workflow) => { workflow.jobs.windows['runs-on'] = ['self-hosted', 'Linux', 'X64'] }), /运行位置/],
    ['旁路新增入口', () => {
      const map = new Map(workflows)
      map.set('bypass.yml', 'name: bypass\non: workflow_dispatch\njobs:\n  bypass:\n    runs-on: [self-hosted, Windows, X64, agentxinjuben-ci]\n    steps:\n      - run: echo bypass\n')
      return validateWorkflowSet(map).errors
    }, /未登记/],
    ['可复用入口缺 main 守卫', () => mutate('windows.yml', (workflow) => { workflow.jobs.windows.if = "github.repository == 'bobie-labs/1214juben'" }), /可信 main/],
    ['取消在跑任务', () => mutate('check.yml', (workflow) => { workflow.concurrency['cancel-in-progress'] = true }), /cancel-in-progress/],
    ['缺 queue: max', () => mutate('check.yml', (workflow) => { delete workflow.concurrency.queue }), /queue: max/],
    ['凭据持久化', () => mutate('windows.yml', (workflow) => {
      const checkout = workflow.jobs.windows.steps.find((step) => step.uses?.startsWith('actions/checkout@'))
      checkout.with['persist-credentials'] = true
    }), /persist-credentials/],
    ['执行前复核挪到检出后', () => mutate('check.yml', (workflow) => {
      const steps = workflow.jobs.check.steps
      const preflight = steps.splice(0, 1)[0]
      steps.splice(2, 0, preflight)
    }), /执行前复核/],
    ['核准作业检出候选', () => mutate('check.yml', (workflow) => {
      workflow.jobs.approve.steps.unshift({ uses: `actions/checkout@${'a'.repeat(40)}` })
    }), /核准前不得检出/],
    ['复用输入遗漏 commit', () => mutate('check.yml', (workflow) => { delete workflow.jobs.windows.with.commit }), /完整传入/],
    ['权限写入', () => mutate('check.yml', (workflow) => { workflow.permissions.contents = 'write' }), /只读/],
    ['产物用规则 SHA 而非候选', () => mutate('windows.yml', (workflow) => {
      const upload = workflow.jobs.windows.steps.filter((step) => step.uses?.startsWith('actions/upload-artifact@'))[1]
      upload.with.name = 'studio-local-${{ github.sha }}-${{ github.run_id }}-${{ github.run_attempt }}'
    }), /绑定候选/],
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

test('串行依赖前项失败不启动下游，共享排队组不取消在跑任务', () => {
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
})

test('两个不同提交号分别标出规则与候选，检出、产物和消费端只用候选', () => {
  const checkWorkflow = parseWorkflow(readFileSync(join(workflowsDir, 'check.yml'), 'utf8'))
  const windowsWorkflow = parseWorkflow(readFileSync(join(workflowsDir, 'windows.yml'), 'utf8'))
  const cases = [
    { rules: '1'.repeat(40), candidate: 'a'.repeat(40), runId: '501', attempt: '2' },
    { rules: '3'.repeat(40), candidate: 'b'.repeat(40), runId: '502', attempt: '7' },
  ]
  for (const { rules, candidate, runId, attempt } of cases) {
    const context = resolvedRunContext(rules, candidate, runId, attempt)
    assert.notEqual(rules, candidate)
    const runName = resolveExpressions(checkWorkflow['run-name'], context)
    assert.match(runName, new RegExp(`PR #165`))
    assert.ok(runName.includes(candidate))
    assert.ok(runName.includes(rules))
    const checkCheckout = checkWorkflow.jobs.check.steps.find((step) => step.uses?.startsWith('actions/checkout@'))
    assert.equal(resolveExpressions(checkCheckout.with.ref, context), candidate)
    assert.equal(resolveExpressions(checkWorkflow.jobs.windows.with.commit, context), candidate)
    assert.equal(resolveExpressions(checkWorkflow.jobs.check.env.CANDIDATE_COMMIT, context), candidate)
    assert.equal(resolveExpressions(checkWorkflow.jobs.check.env.RULES_SHA, context), rules)
    const verify = checkWorkflow.jobs.check.steps.find((step) => step.name === '核对实际检出')
    assert.equal(resolveExpressions(verify.env.EXPECTED_COMMIT, context), candidate)
    assert.match(verify.run, /candidate=\$head rules=\$env:RULES_SHA run=\$env:GITHUB_RUN_ID\/\$env:GITHUB_RUN_ATTEMPT/)

    const windowsCheckout = windowsWorkflow.jobs.windows.steps.find((step) => step.uses?.startsWith('actions/checkout@'))
    assert.equal(resolveExpressions(windowsCheckout.with.ref, context), candidate)
    assert.equal(resolveExpressions(windowsWorkflow.jobs.windows.env.CANDIDATE_COMMIT, context), candidate)
    assert.equal(resolveExpressions(windowsWorkflow.jobs.windows.env.RULES_SHA, context), rules)
    assert.equal(resolveExpressions(windowsWorkflow.jobs.windows.env.PREVIEW_DIR, context), `target/preview-${runId}-${attempt}`)
    const uploads = windowsWorkflow.jobs.windows.steps.filter((step) => step.uses?.startsWith('actions/upload-artifact@'))
    assert.deepEqual(uploads.map((step) => resolveExpressions(step.with.name, context)), [
      `studio-screens-${candidate}-${runId}-${attempt}`,
      `studio-local-${candidate}-${runId}-${attempt}`,
    ])
    const verifyWindows = windowsWorkflow.jobs.windows.steps.find((step) => step.name === '核对实际检出')
    assert.equal(resolveExpressions(verifyWindows.env.EXPECTED_COMMIT, context), candidate)
    const digest = windowsWorkflow.jobs.windows.steps.find((step) => typeof step.run === 'string' && step.run.includes('studio-local candidate='))
    assert.match(digest.run, /studio-local candidate=\$env:CANDIDATE_COMMIT rules=\$env:RULES_SHA run=\$env:GITHUB_RUN_ID\/\$env:GITHUB_RUN_ATTEMPT/)
  }
  const checklist = readFileSync(join(root, 'docs/检查表.md'), 'utf8')
  assert.ok(checklist.includes('studio-local-候选完整提交号-运行编号-尝试编号'))
  assert.ok(checklist.includes('studio-screens-候选完整提交号-运行编号-尝试编号'))
  assert.ok(checklist.includes('studio-local candidate=<候选提交号> rules=<规则提交号> run=<运行编号>/<尝试编号>'))
})

test('受信调度从 main 校验 PR、完整候选与原票并记录来源和派发人', { skip: process.platform !== 'win32' }, async () => {
  const script = extractScript('check.yml', '# BEGIN APPROVAL')
  const temp = createTempDirectory(root, 'workflow-test-')
  const scriptPath = join(temp, 'approval.ps1')
  writeFileSync(scriptPath, script, 'utf8')
  const candidate = 'a'.repeat(40)
  const rules = 'b'.repeat(40)
  const freshPull = () => ({
    state: 'open',
    draft: false,
    merged_at: null,
    body: 'Refs #165\n',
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
    if (request.url === '/repos/bobie-labs/1214juben/pulls/165') {
      if (fixture.status !== 200) return send(fixture.status, { message: 'fixture error' })
      return send(200, fixture.pull)
    }
    if (request.url === '/repos/bobie-labs/1214juben/issues/165') {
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
    PR_NUMBER: '165',
    EXPECTED_COMMIT: candidate,
    GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
    GITHUB_SHA: rules,
    GITHUB_REF: 'refs/heads/main',
    GITHUB_REF_TYPE: 'branch',
    GITHUB_REF_NAME: 'main',
    GITHUB_ACTOR: 'actor-x',
    GITHUB_TRIGGERING_ACTOR: 'dispatcher-y',
    GITHUB_RUN_ID: '9001',
    GITHUB_RUN_ATTEMPT: '2',
    GITHUB_WORKFLOW_REF: 'bobie-labs/1214juben/.github/workflows/check.yml@refs/heads/main',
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
    assert.match(positive.stdout, /Approved PR #165/)
    assert.ok(positive.stdout.includes(`@ ${candidate};`))
    assert.ok(positive.stdout.includes(`rules=${rules} ref=refs/heads/main`))
    assert.ok(positive.stdout.includes('actor=dispatcher-y'))
    assert.ok(positive.stdout.includes('run=9001/2'))
    assert.ok(positive.stdout.includes('workflow=bobie-labs/1214juben/.github/workflows/check.yml@refs/heads/main'))
    assert.match(positive.stdout, /Refs #165 open/)
    assert.equal(lastAuthorization, 'Bearer test-token')
    const cases = [
      ['bad commit format', () => {}, { EXPECTED_COMMIT: 'ABC' }],
      ['bad rules commit', () => {}, { GITHUB_SHA: 'not-a-sha' }],
      ['wrong repository env', () => {}, { REPOSITORY: 'other/repo' }],
      ['non-main ref name', () => {}, { GITHUB_REF_NAME: 'issue-165-trusted-ci' }],
      ['non-main ref', () => {}, { GITHUB_REF: 'refs/heads/issue-165-trusted-ci' }],
      ['wrong ref type', () => {}, { GITHUB_REF_TYPE: 'tag' }],
      ['missing dispatcher', () => {}, { GITHUB_ACTOR: '', GITHUB_TRIGGERING_ACTOR: '' }],
      ['pr closed', () => { fixture.pull.state = 'closed' }, {}],
      ['pr draft', () => { fixture.pull.draft = true }, {}],
      ['pr merged', () => { fixture.pull.merged_at = '2026-12-17T00:00:00Z' }, {}],
      ['base repository wrong', () => { fixture.pull.base.repo.full_name = 'elsewhere/repo' }, {}],
      ['base branch wrong', () => { fixture.pull.base.ref = 'develop' }, {}],
      ['fork head', () => { fixture.pull.head.repo.full_name = 'elsewhere/repo' }, {}],
      ['head sha moved', () => { fixture.pull.head.sha = 'c'.repeat(40) }, {}],
      ['missing refs', () => { fixture.pull.body = 'no refs here' }, {}],
      ['two refs', () => { fixture.pull.body = 'Refs #165\nRefs #166\n' }, {}],
      ['refs points to pr', () => { fixture.issue.pull_request = {} }, {}],
      ['refs issue closed', () => { fixture.issue.state = 'closed' }, {}],
      ['pr api error', () => { fixture.status = 404 }, {}],
      ['issue api error', () => { fixture.issueStatus = 404 }, {}],
      ['bad pr number', () => {}, { PR_NUMBER: 'abc' }],
    ]
    for (const [name, mutate, env] of cases) {
      fixture.status = 200
      fixture.issueStatus = 200
      fixture.pull = freshPull()
      fixture.issue = { state: 'open' }
      mutate()
      const result = await run(env)
      assert.equal(result.ok, false, `${name} should fail: ${result.stdout}`)
      assert.ok(result.stderr.length > 0, `${name} should report a reason`)
    }
  } finally {
    await new Promise((resolve) => server.close(resolve))
    removeTempDirectory(root, temp)
  }
})

test('重作业执行前用只读 API 重新核对 PR 头，漂移即拒绝', { skip: process.platform !== 'win32' }, async () => {
  const checkScript = extractScript('check.yml', '# BEGIN PREFLIGHT')
  const windowsScript = extractScript('windows.yml', '# BEGIN PREFLIGHT')
  assert.equal(checkScript, windowsScript)
  const temp = createTempDirectory(root, 'workflow-test-')
  const scriptPath = join(temp, 'preflight.ps1')
  writeFileSync(scriptPath, checkScript, 'utf8')
  const candidate = 'a'.repeat(40)
  const rules = 'b'.repeat(40)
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
    if (request.url === '/repos/bobie-labs/1214juben/pulls/165') {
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
    PR_NUMBER: '165',
    EXPECTED_COMMIT: candidate,
    GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
    GITHUB_SHA: rules,
    GITHUB_REF: 'refs/heads/main',
    GITHUB_REF_TYPE: 'branch',
    GITHUB_REF_NAME: 'main',
    GITHUB_RUN_ID: '9001',
    GITHUB_RUN_ATTEMPT: '2',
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
    assert.match(positive.stdout, new RegExp(`Preflight PR #165: candidate=${candidate} rules=${rules} run=9001/2`))
    const cases = [
      ['head moved before heavy job', () => { fixture.pull.head.sha = 'c'.repeat(40) }, {}],
      ['pr closed', () => { fixture.pull.state = 'closed' }, {}],
      ['pr draft', () => { fixture.pull.draft = true }, {}],
      ['base branch wrong', () => { fixture.pull.base.ref = 'develop' }, {}],
      ['fork head', () => { fixture.pull.head.repo.full_name = 'elsewhere/repo' }, {}],
      ['wrong repository env', () => {}, { REPOSITORY: 'other/repo' }],
      ['non-main ref', () => {}, { GITHUB_REF: 'refs/heads/issue-165-trusted-ci' }],
      ['pr api error', () => { fixture.status = 404 }, {}],
    ]
    for (const [name, mutate, env] of cases) {
      fixture.status = 200
      fixture.pull = freshPull()
      mutate()
      const result = await run(env)
      assert.equal(result.ok, false, `${name} should fail: ${result.stdout}`)
      assert.ok(result.stderr.length > 0, `${name} should report a reason`)
    }
  } finally {
    await new Promise((resolve) => server.close(resolve))
    removeTempDirectory(root, temp)
  }
})