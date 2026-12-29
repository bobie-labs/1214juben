import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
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
const REPOSITORY_GUARD = "github.repository == 'bobie-labs/1214juben'"
const GATE_CHECKS = [
  'Trusted executor must be dispatched from main',
  'Pull request target must not run in release mode',
  'Trusted executor must come from check.yml on main',
  '$env:GH_TOKEN',
  'Authorization = "Bearer $($env:GH_TOKEN)"',
  'Rules commit is not on main history',
  'Cannot read main history for rules commit',
  'Candidate commit must not be the rules commit',
  'Candidate commit does not match checked mode',
  'PR head commit does not match approved commit',
  'PR body must contain exactly one standalone Refs #<issue> line',
  'PR must be open and unmerged',
  'PR must target main',
  'PR must come from a branch in this repository',
]
const TOP_LEVEL_PERMISSIONS = { contents: 'read', issues: 'read', 'pull-requests': 'read', actions: 'read' }
const REQUIRED_JOB_PERMISSIONS = {
  approve: { 'pull-requests': 'read', issues: 'read' },
  check: { contents: 'read', 'pull-requests': 'read' },
  windows: { contents: 'read', 'pull-requests': 'read' },
}
const ALLOWED_ACTION = /^actions\/(checkout|setup-node)@[0-9a-f]{40}$/
const ALLOWED_JOB_KEYS = {
  approve: ['if', 'runs-on', 'timeout-minutes', 'defaults', 'steps', 'permissions'],
  check: ['needs', 'if', 'runs-on', 'timeout-minutes', 'env', 'defaults', 'steps', 'permissions'],
  windows: ['needs', 'if', 'runs-on', 'timeout-minutes', 'env', 'defaults', 'steps', 'permissions'],
}
const ALLOWED_STEP_KEYS = ['name', 'id', 'uses', 'with', 'env', 'run', 'if', 'continue-on-error']
const PREFLIGHT_STEP_RUN = "$ErrorActionPreference = 'Stop'\nif ([string]::IsNullOrWhiteSpace($env:PREFLIGHT_SCRIPT)) { throw 'Missing preflight script' }\n& ([scriptblock]::Create($env:PREFLIGHT_SCRIPT))"
const GITHUB_TOKEN_EXPR = '${{ github.token }}'
const EVIDENCE_IF = "${{ always() }}"
const CLEANUP_IF = "${{ always() && env.PREVIEW_OWNER != '' }}"
const RELEASE_EVIDENCE_IF = "${{ always() && env.RELEASE_MODE == 'true' && steps.installer_build.outcome == 'failure' }}"
const CANDIDATE_EXPR = "${{ github.event_name == 'pull_request_target' && github.event.pull_request.head.sha || github.event_name == 'workflow_dispatch' && inputs.release == true && github.sha || inputs.commit }}"
const PR_NUMBER_EXPR = "${{ github.event_name == 'pull_request_target' && github.event.pull_request.number || inputs.pr }}"
const RELEASE_MODE_EXPR = "${{ github.event_name == 'workflow_dispatch' && inputs.release == true && 'true' || 'false' }}"
const DELIVER_MODE_EXPR = "${{ github.event_name == 'workflow_dispatch' && inputs.deliver == true && 'true' || 'false' }}"
const SEASON200_EXPR = "${{ github.event_name == 'workflow_dispatch' && inputs.season200 == true && 'true' || 'false' }}"
const RULES_SHA_EXPR = '${{ github.workflow_sha }}'
const DELIVER_FLAG_EXPR = DELIVER_MODE_EXPR
const EVIDENCE_ROOT_CONST = 'C:/runner-evidence/1214juben'
const EVIDENCE_STEP_ENV = {
  PR_NUMBER: PR_NUMBER_EXPR,
  EVIDENCE_RESULT: '${{ job.status }}',
  WINDOWS_OUTCOME: '${{ steps.windows_check.outcome }}',
  PORTABLE_OUTCOME: '${{ steps.portable_check.outcome }}',
  INSTALLER_OUTCOME: '${{ steps.installer_build.outcome }}',
  JOURNEYS_OUTCOME: '${{ steps.journeys_check.outcome }}',
}
const isArtifactUpload = (step) => typeof step?.uses === 'string' && /action\/upload-artifact@|actions\/upload-artifact@/.test(step.uses)
const artifactUploads = (job) => job.steps.filter(isArtifactUpload)
const RELEASE_EVIDENCE_STEP = '发布链失败证据与恢复指引'
const isReleaseOnlyStep = (step) => step.name === '从 RuntimeBundle 构建正式 Windows 安装器'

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
  const isGuardedStep = step.name === '将本次必要证据写入自托管 Runner 持久目录并记录摘要'
    || step.name === '从 RuntimeBundle 构建正式 Windows 安装器'
    || step.name === RELEASE_EVIDENCE_STEP
    || (typeof step.name === 'string' && step.name.includes('清理本次预览副本'))
  if (hasOwn(step, 'if') && !isGuardedStep) errors.push(`${label}: 必验步骤不得设置 if 跳过条件`)
  if (hasOwn(step, 'continue-on-error') && (!isReleaseOnlyStep(step) || step['continue-on-error'] !== true)) {
    errors.push(`${label}: 未识别步骤配置 continue-on-error（只有 release 专属安装器构建可单独声明 true）`)
  }
  if (isReleaseOnlyStep(step) && step.name !== undefined && step['continue-on-error'] !== true) {
    errors.push(`${label}: release 专属步骤必须 continue-on-error: true，发布失败不得使 windows 工程门失败`)
  }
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
  if (step.name !== '校验受信执行器来源、候选提交、PR 头与原票') errors.push(`${label}: 未识别核准步骤名称`)
  expectEnv(errors, label, step, {
    GH_TOKEN: GITHUB_TOKEN_EXPR,
    REPOSITORY: '${{ github.repository }}',
    RELEASE_MODE: RELEASE_MODE_EXPR,
    PR_NUMBER: PR_NUMBER_EXPR,
    EXPECTED_COMMIT: '${{ github.event_name == \'pull_request_target\' && github.event.pull_request.head.sha || inputs.commit }}',
  })
  expectRun(errors, label, step, { equals: PREFLIGHT_STEP_RUN })
}

function validateHeavySteps(errors, workflow, jobId) {
  const job = workflow.jobs[jobId]
  if (!job || !Array.isArray(job.steps)) return
  const prefix = `check.yml:${jobId}`
  const expectedCount = jobId === 'check' ? 6 : 11
  if (job.steps.length !== expectedCount) errors.push(`${prefix}: 步骤数量必须为 ${expectedCount}，禁止新增或遗漏步骤`)
  const steps = job.steps
  const preflightEnv = {
    GH_TOKEN: GITHUB_TOKEN_EXPR,
    REPOSITORY: '${{ github.repository }}',
    RELEASE_MODE: RELEASE_MODE_EXPR,
    PR_NUMBER: PR_NUMBER_EXPR,
    EXPECTED_COMMIT: '${{ github.event_name == \'pull_request_target\' && github.event.pull_request.head.sha || inputs.commit }}',
  }
  const verifyEnv = { PR_NUMBER: PR_NUMBER_EXPR }
  const checkoutWith = { ref: CANDIDATE_EXPR, 'fetch-depth': '0', 'persist-credentials': false }
  const nodeWith = { 'node-version': '24', 'package-manager-cache': false }
  const preflightIndex = steps.findIndex((step) => step?.name === '执行前重新核对受信执行器、候选与 PR 头' || (typeof step?.run === 'string' && step.run.includes('PREFLIGHT_SCRIPT')))
  if (preflightIndex !== 0) errors.push(`${prefix}: 执行前复核必须在检出前作为第一步`)
  const preflight = steps[0]
  if (preflight) {
    const label = `${prefix} 步骤 0 执行前复核`
    if (preflight.name !== '执行前重新核对受信执行器、候选与 PR 头') errors.push(`${label}: 未识别执行前复核步骤`)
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
      includes: [
        'git rev-parse HEAD',
        '$env:CANDIDATE_COMMIT',
        'Checkout mismatch',
        'Release checkout must match workflow commit',
        'git merge-tree --write-tree',
        'Candidate does not merge cleanly into the rules commit',
        'Trusted executor git lacks merge-tree support',
        'Cannot read the trusted workflow blob',
        'the candidate copy is not a trusted entry',
        'candidate=$head rules=$env:RULES_SHA run=$env:GITHUB_RUN_ID/$env:GITHUB_RUN_ATTEMPT',
      ],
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
    if (script.id !== 'windows_check') errors.push(`${label}: 必须登记 windows_check 供证据记录结果`)
    expectEnv(errors, label, script, null)
    expectRun(errors, label, script, { equals: './ops/verify/windows.ps1' })
  }
  const digest = steps[5]
  if (digest) {
    const label = `${prefix} 步骤 5 摘要与 build.json`
    if (digest.name !== '验证离开工具链的作品库，记录摘要并写入 build.json') errors.push(`${label}: 未识别摘要步骤`)
    if (digest.id !== 'portable_check') errors.push(`${label}: 必须登记 portable_check 供证据记录结果`)
    expectEnv(errors, label, digest, { PR_NUMBER: PR_NUMBER_EXPR })
    expectRun(errors, label, digest, {
      includes: [
        "Join-Path $env:PREVIEW_DIR 'studio-local.exe'",
        'node ops/verify/portable.mjs',
        'Get-FileHash',
        'studio-local candidate=$env:CANDIDATE_COMMIT rules=$env:RULES_SHA run=$env:GITHUB_RUN_ID/$env:GITHUB_RUN_ATTEMPT $target sha256=$digest',
        "commit = $env:CANDIDATE_COMMIT",
        'sha256 = $digest.ToLowerInvariant()',
        'run_id = $env:GITHUB_RUN_ID',
        'workflow_sha = $env:RULES_SHA',
        "Join-Path $env:PREVIEW_DIR 'build.json'",
      ],
    })
  }
  const buildInstaller = steps[6]
  if (buildInstaller) {
    const label = `${prefix} 步骤 6 安装器构建`
    if (buildInstaller.name !== '从 RuntimeBundle 构建正式 Windows 安装器') errors.push(`${label}: 未识别安装器构建步骤`)
    if (buildInstaller.id !== 'installer_build') errors.push(`${label}: 必须登记 installer_build 供证据记录结果`)
    expectEnv(errors, label, buildInstaller, null)
    expectRun(errors, label, buildInstaller, { includes: ['ops/release/release.mjs build-installer', '$env:PREVIEW_DIR', '$env:CANDIDATE_COMMIT'] })
    if (buildInstaller['continue-on-error'] !== true) errors.push(`${label}: 安装器构建属发布链，必须 continue-on-error: true，不得使 windows 工程门失败`)
  }
  const journeys = steps[7]
  if (journeys) {
    const label = `${prefix} 步骤 6 窗口旅程`
    if (journeys.name !== '独立浏览器从空作品库到跨季重开') errors.push(`${label}: 未识别窗口旅程步骤`)
    if (journeys.id !== 'journeys_check') errors.push(`${label}: 必须登记 journeys_check 供证据记录结果`)
    expectEnv(errors, label, journeys, null)
    expectRun(errors, label, journeys, { equals: './ops/verify/journeys.ps1' })
  }
  const evidence = steps[8]
  if (evidence) {
    const label = `${prefix} 步骤 8 Runner 持久证据`
    if (evidence.name !== '将本次必要证据写入自托管 Runner 持久目录并记录摘要') errors.push(`${label}: 未识别 Runner 持久证据步骤`)
    if (evidence.uses !== undefined) errors.push(`${label}: Runner 证据不得调用 actions/upload-artifact 或其他动作`)
    if (evidence.if !== EVIDENCE_IF) errors.push(`${label}: Runner 证据必须在 always 执行，工程失败也要留证`)
    expectEnv(errors, label, evidence, EVIDENCE_STEP_ENV)
    expectRun(errors, label, evidence, { equals: './ops/verify/runner-evidence.ps1' })
    if (hasOwn(evidence, 'continue-on-error')) errors.push(`${label}: Runner 证据步骤不得吞错`)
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
  const releaseEvidence = steps[10]
  if (releaseEvidence) {
    const label = `${prefix} 步骤 10 发布链失败证据`
    if (releaseEvidence.name !== RELEASE_EVIDENCE_STEP) errors.push(`${label}: 未识别发布链失败证据步骤`)
    expectEnv(errors, label, releaseEvidence, null)
    expectRun(errors, label, releaseEvidence, {
      includes: [
        'RELEASE_FAILED candidate=',
        'steps.installer_build.outcome',
        '恢复路径',
        'GITHUB_STEP_SUMMARY',
        'release-failure.json',
      ],
    })
    if (releaseEvidence.if !== RELEASE_EVIDENCE_IF) errors.push(`${label}: 发布链失败证据必须仅在 release=true 且安装器构建失败时进入`)
    if (hasOwn(releaseEvidence, 'continue-on-error')) errors.push(`${label}: 失败证据步骤不得吞错`)
    if (!String(releaseEvidence.run).includes('release-failure.json')) errors.push(`${label}: 发布链失败证据必须落盘 release-failure.json，不能只写日志`)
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
    if (typeof workflow['run-name'] !== 'string' || !workflow['run-name'].includes(`取件 ${DELIVER_FLAG_EXPR}`)) {
      errors.push(`${file}: run-name 必须记录取件选择 inputs.deliver`)
    }
    if (typeof workflow['run-name'] === 'string' && (!workflow['run-name'].includes('inputs.release') || !workflow['run-name'].includes('主线发布'))) {
      errors.push(`${file}: run-name 必须记录主线发布模式 inputs.release`)
    }
    const workflowEnv = workflow.env
    if (typeof source === 'string' && source.includes('TRUSTED_WORKFLOW_ADMIN_TOKEN')) errors.push('check.yml: 受验入口不得依赖未配置的 TRUSTED_WORKFLOW_ADMIN_TOKEN')
    if (!workflowEnv || typeof workflowEnv !== 'object' || Array.isArray(workflowEnv) || Object.keys(workflowEnv).join(',') !== 'PREFLIGHT_SCRIPT') {
      errors.push('check.yml: 顶层 env 只允许 PREFLIGHT_SCRIPT')
    } else if (
      typeof workflowEnv.PREFLIGHT_SCRIPT !== 'string'
      || !workflowEnv.PREFLIGHT_SCRIPT.includes('# BEGIN PREFLIGHT')
      || !workflowEnv.PREFLIGHT_SCRIPT.includes('# END PREFLIGHT')
    ) {
      errors.push('check.yml: PREFLIGHT_SCRIPT 必须含完整受验脚本')
    } else {
      for (const needle of GATE_CHECKS) {
        if (!workflowEnv.PREFLIGHT_SCRIPT.includes(needle)) errors.push(`check.yml: 受验脚本必须包含 ${needle}`)
      }
      if (workflowEnv.PREFLIGHT_SCRIPT.includes('TRUSTED_WORKFLOW_ADMIN_TOKEN')) errors.push('check.yml: 受验脚本不得读取 TRUSTED_WORKFLOW_ADMIN_TOKEN')
      if (workflowEnv.PREFLIGHT_SCRIPT.includes('/branches/main/protection')) errors.push('check.yml: 受验脚本不得读取主线保护 API')
      if (workflowEnv.PREFLIGHT_SCRIPT.includes('$env:GITHUB_SHA')) {
        errors.push('check.yml: 受验脚本必须用 GITHUB_WORKFLOW_SHA 取受信执行器提交，不得用 PR 合并提交 GITHUB_SHA')
      }
    }
    const triggers = workflow.on && typeof workflow.on === 'object' && !Array.isArray(workflow.on) ? Object.keys(workflow.on) : []
    if (triggers.length !== 2 || !triggers.includes('pull_request_target') || !triggers.includes('workflow_dispatch')) {
      errors.push(`${file}: 只允许 pull_request_target 与 workflow_dispatch 两个入口，禁止 workflow_call/pull_request 等旁路入口`)
    }
    const pullRequestTrigger = workflow.on?.pull_request_target
    if (pullRequestTrigger) {
      if (JSON.stringify(pullRequestTrigger.branches) !== JSON.stringify(['main'])) {
        errors.push('check.yml: pull_request_target 只允许 main 目标分支')
      }
      if (!Array.isArray(pullRequestTrigger.types) || !pullRequestTrigger.types.includes('synchronize') || !pullRequestTrigger.types.includes('ready_for_review')) {
        errors.push('check.yml: pull_request_target 必须监听 synchronize 与 ready_for_review，PR 头变化或转正式后都要复验')
      }
    }
    const inputs = workflow.on?.workflow_dispatch?.inputs
    if (!inputs || typeof inputs !== 'object' || Object.keys(inputs).sort().join(',') !== 'commit,deliver,pr,release,season200') {
      errors.push('check.yml: workflow_dispatch 只允许 release/pr/commit/season200/deliver 输入')
    } else {
      if (inputs.release?.type !== 'boolean' || inputs.release?.default !== false) errors.push('check.yml: release 必须为默认 false 的布尔输入')
      if (inputs.release?.required !== undefined && inputs.release.required !== false) {
        errors.push('check.yml: release 必须为可选输入，required 只能省略或为 false')
      }
      if (inputs.pr?.type !== 'string' || inputs.commit?.type !== 'string') errors.push('check.yml: pr 和 commit 必须为字符串输入')
      if (inputs.pr?.required === true || inputs.commit?.required === true) errors.push('check.yml: pr/commit 必须可选，由各模式脚本校验')
      if (hasOwn(inputs.pr, 'default') || hasOwn(inputs.commit, 'default')) errors.push('check.yml: pr/commit 不得设置默认值')
      if (inputs.season200?.type !== 'boolean' || inputs.season200?.default !== false) errors.push('check.yml: season200 必须为默认 false 的布尔输入')
      if (inputs.deliver?.type !== 'boolean' || inputs.deliver?.default !== false) errors.push('check.yml: deliver 必须为默认 false 的布尔输入')
      if (inputs.deliver?.required !== undefined && inputs.deliver.required !== false) {
        errors.push('check.yml: deliver 必须为可选输入，required 只能省略或为 false')
      }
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
      if (job.if !== REPOSITORY_GUARD) errors.push(`${key}: if 必须严格等于仓库守卫，不允许恒真或其他表达式`)
      if (typeof job.if === 'string' && job.if.includes('github.ref')) {
        errors.push(`${key}: 不得按 ref 跳过受验作业，非主线派发必须由受验脚本判失败`)
      }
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
    const expectedCheckEnv = {
      CANDIDATE_COMMIT: CANDIDATE_EXPR,
      RULES_SHA: RULES_SHA_EXPR,
      RELEASE_MODE: RELEASE_MODE_EXPR,
    }
    if (!sameFlatMap(checkEnv, expectedCheckEnv)) {
      errors.push('check.yml:check: env 必须严格固定 CANDIDATE_COMMIT、RULES_SHA 与 RELEASE_MODE')
    }
    const windowsEnv = workflow.jobs?.windows?.env
    if (!sameFlatMap(windowsEnv, {
      ...expectedCheckEnv,
      DELIVER_MODE: DELIVER_MODE_EXPR,
      JOURNEY_SEASON_200: SEASON200_EXPR,
      EVIDENCE_ROOT: EVIDENCE_ROOT_CONST,
      PREVIEW_DIR: 'target/preview-${{ github.run_id }}-${{ github.run_attempt }}',
      RELEASE_VERSION: 'v0.0.0-ci.${{ github.run_number }}',
    })) {
      errors.push('check.yml:windows: env 必须严格固定 CANDIDATE_COMMIT、RULES_SHA、RELEASE_MODE、DELIVER_MODE、JOURNEY_SEASON_200、EVIDENCE_ROOT、PREVIEW_DIR 与 RELEASE_VERSION')
    }
    const checkPreflight = workflow.jobs?.check?.steps?.[0]?.run
    const windowsPreflight = workflow.jobs?.windows?.steps?.[0]?.run
    if (typeof checkPreflight === 'string' && typeof windowsPreflight === 'string' && checkPreflight !== windowsPreflight) {
      errors.push('check.yml: check 与 windows 的执行前复核脚本必须完全一致')
    }
    const approvePreflight = workflow.jobs?.approve?.steps?.[0]?.run
    const gateRuns = [approvePreflight, checkPreflight, windowsPreflight]
    if (gateRuns.every((run) => typeof run === 'string') && new Set(gateRuns.map((run) => run.trim())).size !== 1) {
      errors.push('check.yml: 三段作业必须共用同一份受验脚本，候选不得自带或改写受验脚本')
    }
    if (typeof workflow.env?.PREFLIGHT_SCRIPT === 'string') {
      const inline = Object.values(workflow.jobs || {}).flatMap((job) => (job?.steps || []).map((step) => step?.run))
        .filter((run) => typeof run === 'string' && run.includes('# BEGIN APPROVAL'))
      if (inline.length) errors.push('check.yml: 受验脚本不得在作业内联复制副本')
    }
  }
  return { errors, covered }
}

function evaluateExpression(expression, context) {
  const text = expression.trim()
  let index = 0
  const skip = () => { while (index < text.length && /\s/.test(text[index])) index += 1 }
  const parseAtom = () => {
    skip()
    if (text[index] === "'") {
      let value = ''
      index += 1
      while (index < text.length) {
        if (text[index] === "'") {
          if (text[index + 1] === "'") { value += "'"; index += 2; continue }
          index += 1
          return value
        }
        value += text[index]
        index += 1
      }
      throw new Error(`unterminated string in ${expression}`)
    }
    const match = /^(true|false|null|[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)*)/.exec(text.slice(index))
    if (!match) throw new Error(`unsupported expression ${expression}`)
    index += match[0].length
    if (match[0] === 'true') return true
    if (match[0] === 'false') return false
    if (match[0] === 'null') return null
    let current = context
    for (const part of match[0].split('.')) {
      if (current === null || current === undefined || !Object.prototype.hasOwnProperty.call(current, part)) {
        throw new Error(`unknown expression ${expression}`)
      }
      current = current[part]
    }
    return current
  }
  const parseEquality = () => {
    let value = parseAtom()
    while (true) {
      skip()
      if (text.startsWith('==', index)) {
        index += 2
        value = value == parseAtom()
      } else if (text.startsWith('!=', index)) {
        index += 2
        value = value != parseAtom()
      } else return value
    }
  }
  const parseAnd = () => {
    let value = parseEquality()
    while (true) {
      skip()
      if (!text.startsWith('&&', index)) return value
      index += 2
      const right = parseEquality()
      value = value ? right : value
    }
  }
  const parseOr = () => {
    let value = parseAnd()
    while (true) {
      skip()
      if (!text.startsWith('||', index)) return value
      index += 2
      const right = parseAnd()
      value = value ? value : right
    }
  }
  const value = parseOr()
  skip()
  if (index !== text.length) throw new Error(`unsupported expression ${expression}`)
  return value
}

function resolveExpressions(value, context) {
  if (typeof value !== 'string') return value
  return value.replace(/\$\{\{\s*([^}]+?)\s*\}\}/g, (_, expression) => String(evaluateExpression(expression, context)))
}

function resolvedRunContext(rules, candidate, runId, attempt, deliver = false, release = false) {
  return {
    inputs: { release, pr: release ? '' : '175', commit: release ? '' : candidate, season200: false, deliver },
    github: {
      sha: rules,
      workflow_sha: rules,
      event_name: 'workflow_dispatch',
      event: { pull_request: { number: 0, head: { sha: '' }, base: { ref: 'main' } } },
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

function resolvedPullRequestContext(rules, candidate, runId, attempt, prNumber = '175') {
  return {
    inputs: { release: false, pr: '', commit: '', season200: false, deliver: false },
    github: {
      sha: 'f'.repeat(40),
      workflow_sha: rules,
      event_name: 'pull_request_target',
      event: { pull_request: { number: prNumber, head: { sha: candidate }, base: { ref: 'main' } } },
      ref: `refs/pull/${prNumber}/merge`,
      ref_type: 'branch',
      ref_name: `${prNumber}/merge`,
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
    ['去掉 PR 自动复验入口', () => mutate((workflow) => { delete workflow.on.pull_request_target }), /只允许 pull_request_target 与 workflow_dispatch/],
    ['去掉手工验收入口', () => mutate((workflow) => { delete workflow.on.workflow_dispatch }), /只允许 pull_request_target 与 workflow_dispatch/],
    ['PR 自动复验指向别的分支', () => mutate((workflow) => { workflow.on.pull_request_target.branches = ['develop'] }), /pull_request_target 只允许 main/],
    ['PR 自动复验不监听 PR 头变化', () => mutate((workflow) => { workflow.on.pull_request_target.types = ['opened'] }), /pull_request_target 必须监听/],
    ['受验脚本删掉 PR base ref 校验', () => mutate((workflow) => {
      workflow.env.PREFLIGHT_SCRIPT = workflow.env.PREFLIGHT_SCRIPT.replace("if ($pr.base.ref -cne 'main') { throw 'PR must target main' }", 'base ref check removed')
    }), /受验脚本必须包含 PR must target main/],
    ['受验脚本用 PR 合并提交当执行器', () => mutate((workflow) => {
      workflow.env.PREFLIGHT_SCRIPT = workflow.env.PREFLIGHT_SCRIPT.replace('$env:GITHUB_WORKFLOW_SHA', '$env:GITHUB_SHA')
    }), /不得用 PR 合并提交 GITHUB_SHA/],
    ['规则基线退回 github.sha', () => mutate((workflow) => { workflow.jobs.check.env.RULES_SHA = '${{ github.sha }}' }), /check: env 必须严格固定/],
    ['windows 规则基线退回 github.sha', () => mutate((workflow) => { workflow.jobs.windows.env.RULES_SHA = '${{ github.sha }}' }), /windows: env 必须严格固定/],
    ['PR 自动复验也进入取件上传', () => mutate((workflow) => {
      workflow.jobs.windows.steps.splice(8, 0, {
        uses: `actions/upload-artifact@${'b'.repeat(40)}`,
        if: "${{ github.event_name != 'workflow_dispatch' && inputs.deliver == true && success() }}",
        with: { name: 'studio-local-x', path: 'target/studio-local.exe' },
      })
    }), /步骤数量必须为 11|未登记动作/],
    ['作业按 ref 跳过受验', () => mutate((workflow) => {
      workflow.jobs.windows.if = `${REPOSITORY_GUARD} && github.ref == 'refs/heads/main'`
    }), /不得按 ref 跳过受验作业/],
    ['受验作业恒真', () => mutate((workflow) => { workflow.jobs.approve.if = 'true' }), /if 必须严格等于仓库守卫/],
    ['受验脚本内联复制副本', () => mutate((workflow) => {
      workflow.jobs.approve.steps[0].run = "$ErrorActionPreference = 'Stop'\n# BEGIN APPROVAL\nWrite-Output 'inline'"
    }), /受验脚本不得在作业内联复制副本|三段作业必须共用同一份受验脚本/],
    ['受验脚本删掉主线历史校验', () => mutate((workflow) => {
      workflow.env.PREFLIGHT_SCRIPT = workflow.env.PREFLIGHT_SCRIPT.replace('Rules commit is not on main history', 'history check removed')
    }), /受验脚本必须包含 Rules commit is not on main history/],
    ['受验脚本删掉执行器来源校验', () => mutate((workflow) => {
      workflow.env.PREFLIGHT_SCRIPT = workflow.env.PREFLIGHT_SCRIPT.replace('Trusted executor must be dispatched from main', 'ref check removed')
    }), /受验脚本必须包含 Trusted executor must be dispatched from main/],
    ['检出只取浅历史无法核合入', () => mutate((workflow) => {
      workflow.jobs.check.steps.find((step) => step.uses?.startsWith('actions/checkout@')).with['fetch-depth'] = 1
    }), /with 必须严格为已登记配置/],
    ['执行前复核步骤 if: false', () => mutate((workflow) => { workflow.jobs.check.steps[0].if = false }), /必验步骤不得设置 if/],
    ['源码包独立验收步骤 if: false', () => mutate((workflow) => {
      workflow.jobs.check.steps.find((step) => typeof step.run === 'string' && step.run.includes('source-check.ps1')).if = false
    }), /必验步骤不得设置 if/],
    ['核准步骤 if: false', () => mutate((workflow) => { workflow.jobs.approve.steps[0].if = false }), /必验步骤不得设置 if|核准步骤不得设置/],
    ['安装器构建不再单独容错', () => mutate((workflow) => {
      delete workflow.jobs.windows.steps[6]['continue-on-error']
    }), /安装器构建属发布链/],
    ['工程步骤声明 continue-on-error', () => mutate((workflow) => {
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
    ['deliver 改为必填', () => mutate((workflow) => { workflow.on.workflow_dispatch.inputs.deliver.required = true }), /deliver 必须为可选/],
    ['缺少 deliver 输入', () => mutate((workflow) => { delete workflow.on.workflow_dispatch.inputs.deliver }), /workflow_dispatch 只允许/],
    ['release 默认改为 true', () => mutate((workflow) => { workflow.on.workflow_dispatch.inputs.release.default = true }), /release 必须为默认 false/],
    ['release 改为必填', () => mutate((workflow) => { workflow.on.workflow_dispatch.inputs.release.required = true }), /release 必须为可选/],
    ['缺少 release 输入', () => mutate((workflow) => { delete workflow.on.workflow_dispatch.inputs.release }), /workflow_dispatch 只允许/],
    ['pr 改为必填', () => mutate((workflow) => { workflow.on.workflow_dispatch.inputs.pr.required = true }), /pr\/commit 必须可选/],
    ['commit 改为必填', () => mutate((workflow) => { workflow.on.workflow_dispatch.inputs.commit.required = true }), /pr\/commit 必须可选/],
    ['pr 设置默认值', () => mutate((workflow) => { workflow.on.workflow_dispatch.inputs.pr.default = '1' }), /pr\/commit 不得设置默认值/],
    ['commit 设置默认值', () => mutate((workflow) => { workflow.on.workflow_dispatch.inputs.commit.default = 'abc' }), /pr\/commit 不得设置默认值/],
    ['run-name 不记录取件选择', () => mutate((workflow) => {
      workflow['run-name'] = workflow['run-name'].replace(` / 取件 ${DELIVER_FLAG_EXPR}`, '')
    }), /run-name 必须记录取件/],
    ['run-name 不记录主线发布模式', () => mutate((workflow) => {
      workflow['run-name'] = '受信复验 PR #${{ inputs.pr }} / 候选 ${{ inputs.commit }} / 规则 ${{ github.sha }} / 取件 ${{ inputs.deliver }}'
    }), /run-name 必须记录主线发布模式/],
    ['check 检出 ref 绕开主线发布固定提交', () => mutate((workflow) => {
      const checkout = workflow.jobs.check.steps.find((step) => step.uses?.startsWith('actions/checkout@'))
      checkout.with.ref = '${{ inputs.commit }}'
    }), /检出/],
    ['windows 检出 ref 绕开主线发布固定提交', () => mutate((workflow) => {
      const checkout = workflow.jobs.windows.steps.find((step) => step.uses?.startsWith('actions/checkout@'))
      checkout.with.ref = '${{ inputs.commit }}'
    }), /检出/],
    ['check 作业 CANDIDATE_COMMIT 绕开主线发布固定提交', () => mutate((workflow) => {
      workflow.jobs.check.env.CANDIDATE_COMMIT = '${{ inputs.commit }}'
    }), /check: env 必须严格固定/],
    ['windows 作业 CANDIDATE_COMMIT 绕开主线发布固定提交', () => mutate((workflow) => {
      workflow.jobs.windows.env.CANDIDATE_COMMIT = '${{ inputs.commit }}'
    }), /windows: env 必须严格固定/],
    ['check 作业缺少 RELEASE_MODE', () => mutate((workflow) => {
      delete workflow.jobs.check.env.RELEASE_MODE
    }), /check: env 必须严格固定/],
    ['windows 作业缺少 RELEASE_MODE', () => mutate((workflow) => {
      delete workflow.jobs.windows.env.RELEASE_MODE
    }), /windows: env 必须严格固定/],
    ['执行前复核步骤缺少 RELEASE_MODE', () => mutate((workflow) => {
      delete workflow.jobs.check.steps[0].env.RELEASE_MODE
    }), /env 必须严格为/],
    ['核对实际检出缺少主线发布 GITHUB_SHA 复核', () => mutate((workflow) => {
      workflow.jobs.check.steps[2].run = workflow.jobs.check.steps[2].run.replace("if ($env:RELEASE_MODE -ceq 'true' -and $head -cne $env:RULES_SHA) { throw 'Release checkout must match workflow commit' }", '')
    }), /Release checkout must match workflow commit/],
    ['摘要步骤不写 build.json', () => mutate((workflow) => {
      workflow.jobs.windows.steps[5].run = workflow.jobs.windows.steps[5].run.replace("[IO.File]::WriteAllText((Join-Path $env:PREVIEW_DIR 'build.json'), ($manifest | ConvertTo-Json), [Text.UTF8Encoding]::new($false))", '')
    }), /build\.json/],
    ['Runner 证据步骤删除', () => mutate((workflow) => {
      workflow.jobs.windows.steps.splice(8, 1)
    }), /步骤数量必须为 11|Runner 持久证据/],
    ['Runner 证据步骤改用 actions/upload-artifact', () => mutate((workflow) => {
      workflow.jobs.windows.steps[8].uses = `actions/upload-artifact@${'a'.repeat(40)}`
      delete workflow.jobs.windows.steps[8].run
    }), /Runner 证据不得调用|未登记动作/],
    ['Runner 证据步骤缺少 always 守卫', () => mutate((workflow) => {
      delete workflow.jobs.windows.steps[8].if
    }), /Runner 证据必须在 always 执行/],
    ['Runner 证据步骤按取件跳过', () => mutate((workflow) => {
      workflow.jobs.windows.steps[8].if = "${{ inputs.deliver == true && env.PREVIEW_OWNER != '' }}"
    }), /Runner 证据必须在 always 执行/],
    ['Runner 证据步骤吞错', () => mutate((workflow) => {
      workflow.jobs.windows.steps[8]['continue-on-error'] = true
    }), /未识别步骤配置 continue-on-error/],
    ['删除发布链失败证据步骤', () => mutate((workflow) => {
      workflow.jobs.windows.steps.pop()
    }), /步骤数量必须为 11/],
    ['Runner 证据步骤缺少 outcomes 环境', () => mutate((workflow) => {
      delete workflow.jobs.windows.steps[8].env.JOURNEYS_OUTCOME
    }), /env 必须严格为/],
    ['Runner 证据步骤绕过受控脚本', () => mutate((workflow) => {
      workflow.jobs.windows.steps[8].run = 'echo bypass'
    }), /run 必须为 \.\/ops\/verify\/runner-evidence\.ps1/],
    ['重新引入截图 upload-artifact', () => mutate((workflow) => {
      workflow.jobs.windows.steps.splice(8, 0, { uses: `actions/upload-artifact@${'b'.repeat(40)}`, with: { name: 'studio-screens-x', path: 'target/screens/*.png' } })
    }), /步骤数量必须为 11|未登记动作/],
    ['重新引入程序 upload-artifact', () => mutate((workflow) => {
      workflow.jobs.windows.steps.splice(8, 0, { uses: `actions/upload-artifact@${'b'.repeat(40)}`, with: { name: 'studio-local-x', path: 'target/studio-local.exe' } })
    }), /步骤数量必须为 11|未登记动作/],
    ['重新引入 RuntimeBundle upload-artifact', () => mutate((workflow) => {
      workflow.jobs.windows.steps.splice(8, 0, { uses: `actions/upload-artifact@${'b'.repeat(40)}`, with: { name: 'RuntimeBundle-x', path: 'target/studio-local.exe' } })
    }), /步骤数量必须为 11|未登记动作/],
    ['重新引入 WindowsInstaller upload-artifact', () => mutate((workflow) => {
      workflow.jobs.windows.steps.splice(8, 0, { uses: `actions/upload-artifact@${'b'.repeat(40)}`, with: { name: 'WindowsInstaller-x', path: 'target/*-Setup.zip' } })
    }), /步骤数量必须为 11|未登记动作/],
    ['Runner 证据根改到检出工作区', () => mutate((workflow) => {
      workflow.jobs.windows.env.EVIDENCE_ROOT = 'target/evidence'
    }), /windows: env 必须严格固定/],
    ['Runner 证据清理改到证据步骤之前', () => mutate((workflow) => {
      const steps = workflow.jobs.windows.steps
      const cleanup = steps.pop()
      steps.splice(8, 0, cleanup)
    }), /步骤 8 Runner 持久证据|步骤 9 清理/],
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
    ['Runner 证据步骤被预览归属限制', () => mutate((workflow) => {
      workflow.jobs.windows.steps[8].if = "${{ always() && env.PREVIEW_OWNER != '' }}"
    }), /Runner 证据必须在 always 执行/],
    ['清理条件依赖取件', () => mutate((workflow) => {
      workflow.jobs.windows.steps.find((step) => step.name === '清理本次预览副本').if = "${{ inputs.deliver == true && always() && env.PREVIEW_OWNER != '' }}"
    }), /清理必须在本次预览归属后 always 执行/],
    ['必验步骤按取件跳过', () => mutate((workflow) => {
      workflow.jobs.windows.steps.find((step) => step.name === '独立浏览器从空作品库到跨季重开').if = "${{ inputs.deliver == true }}"
    }), /必验步骤不得设置 if/],
    ['整个作业按取件跳过', () => mutate((workflow) => {
      workflow.jobs.windows.if = `${REPOSITORY_GUARD} && inputs.deliver == true`
    }), /if 必须严格等于仓库守卫/],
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

test('三个 preflight 使用普通 token，仅做可验证 API 校验', () => {
  const workflow = parseWorkflow(readFileSync(join(workflowsDir, 'check.yml'), 'utf8'))
  for (const jobId of ['approve', 'check', 'windows']) {
    const step = workflow.jobs[jobId].steps[0]
    assert.equal(step.env.GH_TOKEN, GITHUB_TOKEN_EXPR)
    assert.equal(hasOwn(step.env, 'TRUSTED_WORKFLOW_ADMIN_TOKEN'), false)
  }
  assert.match(workflow.env.PREFLIGHT_SCRIPT, /\$env:GH_TOKEN/)
  assert.doesNotMatch(workflow.env.PREFLIGHT_SCRIPT, /TRUSTED_WORKFLOW_ADMIN_TOKEN/)
  assert.doesNotMatch(workflow.env.PREFLIGHT_SCRIPT, /\/branches\/main\/protection/)
})

test('旧高权限 secret 与保护 API 运行时读取均被拒绝，外部门禁只留给合入前核验', () => {
  const workflow = parseWorkflow(readFileSync(join(workflowsDir, 'check.yml'), 'utf8'))
  const secretWorkflow = structuredClone(workflow)
  secretWorkflow.jobs.approve.steps[0].env.GH_TOKEN = '${{ secrets.TRUSTED_WORKFLOW_ADMIN_TOKEN }}'
  const secretErrors = validateWorkflowSet(new Map([['check.yml', secretWorkflow]])).errors
  assert.ok(secretErrors.some((error) => error.includes('env 必须严格为')), secretErrors)

  const protectionWorkflow = structuredClone(workflow)
  protectionWorkflow.env.PREFLIGHT_SCRIPT += '\nInvoke-RestMethod -Uri "$api/repos/$repo/branches/main/protection"'
  const protectionErrors = validateWorkflowSet(new Map([['check.yml', protectionWorkflow]])).errors
  assert.ok(protectionErrors.some((error) => error.includes('不得读取主线保护 API')), protectionErrors)

  for (const doc of [
    readFileSync(join(root, 'README.md'), 'utf8'),
    readFileSync(join(root, 'docs/检查表.md'), 'utf8'),
    readFileSync(join(root, 'docs/项目协作.md'), 'utf8'),
  ]) {
    assert.match(doc, /总管在合入前/)
    assert.doesNotMatch(doc, /TRUSTED_WORKFLOW_ADMIN_TOKEN|Administration: read/)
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
      const allowedGuard = step.name === '将本次必要证据写入自托管 Runner 持久目录并记录摘要'
        || step.name === '从 RuntimeBundle 构建正式 Windows 安装器'
        || step.name === RELEASE_EVIDENCE_STEP
        || step.name === '清理本次预览副本'
      if (allowedGuard) continue
      assert.equal(hasOwn(step, 'if'), false, `${jobId} required step must not be conditional`)
      assert.equal(hasOwn(step, 'continue-on-error'), false, `${jobId} required step must not ignore failure`)
    }
    const releaseOnly = check.jobs[jobId].steps.filter(isReleaseOnlyStep)
    for (const step of releaseOnly) {
      assert.equal(step['continue-on-error'], true, `${jobId} release-only step must be isolated from the engineering gate`)
    }
  }
  assert.deepEqual(artifactUploads(check.jobs.windows), [], '受信工程门不得依赖 artifact 上传')
})

test('发布链与合入主门分离：release 专属安装器构建单独容错，失败写独立证据与恢复指引，工程门只由工程步骤决定', () => {
  const workflow = parseWorkflow(readFileSync(join(workflowsDir, 'check.yml'), 'utf8'))
  const windows = workflow.jobs.windows
  const installer = windows.steps[6]
  assert.equal(installer.name, '从 RuntimeBundle 构建正式 Windows 安装器')
  assert.equal(installer['continue-on-error'], true)
  const evidence = windows.steps[10]
  assert.equal(evidence.name, RELEASE_EVIDENCE_STEP)
  assert.equal(evidence.if, RELEASE_EVIDENCE_IF)
  assert.equal(hasOwn(evidence, 'continue-on-error'), false)
  assert.match(evidence.run, /RELEASE_FAILED candidate=/)
  assert.match(evidence.run, /steps\.installer_build\.outcome/)
  assert.match(evidence.run, /release-failure\.json/)
  assert.match(evidence.run, /恢复路径/)
  assert.match(evidence.run, /GITHUB_STEP_SUMMARY/)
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
    assert.ok(!runName.includes('主线发布'))
    for (const jobId of ['check', 'windows']) {
      const job = workflow.jobs[jobId]
      assert.equal(resolveExpressions(job.env.CANDIDATE_COMMIT, context), candidate)
      assert.equal(resolveExpressions(job.env.RULES_SHA, context), rules)
      assert.equal(resolveExpressions(job.env.RELEASE_MODE, context), 'false')
      const checkout = job.steps.find((step) => step.uses?.startsWith('actions/checkout@'))
      assert.equal(resolveExpressions(checkout.with.ref, context), candidate)
      const verify = job.steps.find((step) => step.name === '核对实际检出')
      assert.equal(resolveExpressions(verify.env.PR_NUMBER, context), '175')
      assert.match(verify.run, /candidate=\$head rules=\$env:RULES_SHA run=\$env:GITHUB_RUN_ID\/\$env:GITHUB_RUN_ATTEMPT/)
    }
    assert.equal(resolveExpressions(workflow.jobs.windows.env.PREVIEW_DIR, context), `target/preview-${runId}-${attempt}`)
    assert.deepEqual(artifactUploads(workflow.jobs.windows), [])
    assert.equal(resolveExpressions(workflow.jobs.windows.env.DELIVER_MODE, context), String(deliver))
    assert.equal(resolveExpressions(workflow.jobs.windows.env.EVIDENCE_ROOT, context), EVIDENCE_ROOT_CONST)
    const digest = workflow.jobs.windows.steps.find((step) => typeof step.run === 'string' && step.run.includes('studio-local candidate='))
    assert.match(digest.run, /studio-local candidate=\$env:CANDIDATE_COMMIT rules=\$env:RULES_SHA run=\$env:GITHUB_RUN_ID\/\$env:GITHUB_RUN_ATTEMPT \$target sha256=\$digest/)
  }
  const releaseCases = [
    { rules: '4'.repeat(40), runId: '601', attempt: '1', deliver: false },
    { rules: '5'.repeat(40), runId: '602', attempt: '3', deliver: true },
  ]
  for (const { rules, runId, attempt, deliver } of releaseCases) {
    const context = resolvedRunContext(rules, rules, runId, attempt, deliver, true)
    const runName = resolveExpressions(workflow['run-name'], context)
    assert.ok(runName.startsWith(`主线发布 ${rules} / 候选 ${rules} / 规则 ${rules} / 取件 ${deliver}`), runName)
    assert.ok(!runName.includes('PR #'))
    assert.ok(!runName.includes('受信复验'))
    for (const jobId of ['check', 'windows']) {
      const job = workflow.jobs[jobId]
      assert.equal(resolveExpressions(job.env.CANDIDATE_COMMIT, context), rules)
      assert.equal(resolveExpressions(job.env.RULES_SHA, context), rules)
      assert.equal(resolveExpressions(job.env.RELEASE_MODE, context), 'true')
      const checkout = job.steps.find((step) => step.uses?.startsWith('actions/checkout@'))
      assert.equal(resolveExpressions(checkout.with.ref, context), rules)
      const preflight = job.steps[0]
      assert.equal(resolveExpressions(preflight.env.RELEASE_MODE, context), 'true')
      assert.equal(resolveExpressions(preflight.env.PR_NUMBER, context), '')
      assert.equal(resolveExpressions(preflight.env.EXPECTED_COMMIT, context), '')
    }
    assert.equal(resolveExpressions(workflow.jobs.windows.env.PREVIEW_DIR, context), `target/preview-${runId}-${attempt}`)
    assert.deepEqual(artifactUploads(workflow.jobs.windows), [])
    assert.equal(resolveExpressions(workflow.jobs.windows.env.DELIVER_MODE, context), String(deliver))
    assert.equal(resolveExpressions(workflow.jobs.windows.env.RELEASE_MODE, context), 'true')
    const digest = workflow.jobs.windows.steps.find((step) => typeof step.run === 'string' && step.run.includes('studio-local candidate='))
    assert.match(digest.run, /studio-local candidate=\$env:CANDIDATE_COMMIT rules=\$env:RULES_SHA run=\$env:GITHUB_RUN_ID\/\$env:GITHUB_RUN_ATTEMPT \$target sha256=\$digest/)
  }
  const pullRequestCases = [
    { rules: '6'.repeat(40), candidate: 'c'.repeat(40), runId: '701', attempt: '1' },
    { rules: '7'.repeat(40), candidate: 'd'.repeat(40), runId: '702', attempt: '4' },
  ]
  for (const { rules, candidate, runId, attempt } of pullRequestCases) {
    const context = resolvedPullRequestContext(rules, candidate, runId, attempt)
    const runName = resolveExpressions(workflow['run-name'], context)
    assert.ok(runName.includes('受信复验 PR #175'), runName)
    assert.ok(runName.includes(candidate), runName)
    assert.ok(runName.includes(rules), runName)
    assert.ok(runName.includes('取件 false'), runName)
    assert.ok(!runName.includes('主线发布'), runName)
    for (const jobId of ['approve', 'check', 'windows']) {
      const job = workflow.jobs[jobId]
      const preflight = job.steps[0]
      assert.equal(resolveExpressions(preflight.env.PR_NUMBER, context), '175')
      assert.equal(resolveExpressions(preflight.env.EXPECTED_COMMIT, context), candidate)
      assert.equal(resolveExpressions(preflight.env.RELEASE_MODE, context), 'false')
    }
    for (const jobId of ['check', 'windows']) {
      const job = workflow.jobs[jobId]
      assert.equal(resolveExpressions(job.env.CANDIDATE_COMMIT, context), candidate)
      assert.equal(resolveExpressions(job.env.RULES_SHA, context), rules)
      assert.equal(resolveExpressions(job.env.RULES_SHA, context) !== context.github.sha, true)
      assert.equal(resolveExpressions(job.env.RELEASE_MODE, context), 'false')
      const checkout = job.steps.find((step) => step.uses?.startsWith('actions/checkout@'))
      assert.equal(resolveExpressions(checkout.with.ref, context), candidate)
      const verify = job.steps.find((step) => step.name === '核对实际检出')
      assert.equal(resolveExpressions(verify.env.PR_NUMBER, context), '175')
    }
    assert.equal(resolveExpressions(workflow.jobs.windows.env.PREVIEW_DIR, context), `target/preview-${runId}-${attempt}`)
    assert.deepEqual(artifactUploads(workflow.jobs.windows), [])
    assert.equal(resolveExpressions(workflow.jobs.windows.env.DELIVER_MODE, context), 'false')
  }
  const checklist = readFileSync(join(root, 'docs/检查表.md'), 'utf8')
  assert.ok(checklist.includes('runner-evidence.ps1'))
  assert.ok(checklist.includes('C:/runner-evidence/1214juben'))
  assert.ok(checklist.includes('studio-local candidate=<候选提交号> rules=<规则提交号> run=<运行编号>/<尝试编号>'))
  assert.ok(checklist.includes('pull_request_target'))
  assert.ok(checklist.includes('protected=true'))
  assert.ok(checklist.includes('保护 API HTTP 200'))
  assert.ok(checklist.includes('required checks 为 `approve`、`check`、`windows`'))
  assert.ok(checklist.includes('strict=true'))
  assert.ok(checklist.includes('enforce_admins=true'))
  assert.ok(checklist.includes('总管在合入前'))
  const readme = readFileSync(join(root, 'README.md'), 'utf8')
  const collaboration = readFileSync(join(root, 'docs/项目协作.md'), 'utf8')
  for (const doc of [checklist, readme]) {
    assert.ok(doc.includes('受信'))
    assert.ok(doc.includes('pull_request_target'))
    assert.ok(doc.includes('两种入口'))
    assert.ok(doc.includes('-f deliver=true'))
    assert.ok(doc.includes('protected=true'))
    assert.ok(doc.includes('保护 API HTTP 200'))
    assert.ok(doc.includes('required checks'))
    assert.ok(doc.includes('总管在合入前'))
    assert.ok(doc.includes('approve'))
    assert.ok(doc.includes('check'))
    assert.ok(doc.includes('windows'))
    assert.ok(!doc.includes('protected=false'))
    assert.ok(!doc.includes('TRUSTED_WORKFLOW_ADMIN_TOKEN'))
    assert.ok(!doc.includes('Administration: read'))
    assert.ok(!doc.includes('403'))
    assert.ok(!doc.includes('.github/workflows/windows.yml'))
    assert.ok(!doc.includes('当前主线仍部署旧入口'))
  }
  assert.ok(collaboration.includes('受信'))
  assert.ok(collaboration.includes('总管在合入前'))
  assert.ok(!collaboration.includes('TRUSTED_WORKFLOW_ADMIN_TOKEN'))
})

test('受信执行器与候选分列：规则基线在 main 历史，PR base 由 API 复核，手工派发只允许 main', { skip: process.platform !== 'win32' }, async () => {
  const workflow = parseWorkflow(readFileSync(join(workflowsDir, 'check.yml'), 'utf8'))
  const gateScript = workflow.env.PREFLIGHT_SCRIPT
  assert.equal(typeof gateScript, 'string')
  const approveRun = extractStepRun('approve', '校验受信执行器来源、候选提交、PR 头与原票')
  const checkRun = extractStepRun('check', '执行前重新核对受信执行器、候选与 PR 头')
  const windowsRun = extractStepRun('windows', '执行前重新核对受信执行器、候选与 PR 头')
  assert.equal(approveRun.trim(), PREFLIGHT_STEP_RUN)
  assert.equal(checkRun.trim(), PREFLIGHT_STEP_RUN)
  assert.equal(windowsRun.trim(), PREFLIGHT_STEP_RUN)
  const temp = createTempDirectory(root, 'workflow-test-')
  const scriptPath = join(temp, 'gate.ps1')
  writeFileSync(scriptPath, approveRun, 'utf8')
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
  const fixture = {
    status: 200,
    pull: freshPull(),
    issue: { state: 'open' },
    issueStatus: 200,
    compare: 'ahead',
    compareStatus: 200,
  }
  let lastAuthorization = ''
  let prIssueRequests = 0
  const server = createServer((request, response) => {
    const send = (status, body) => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(body))
    }
    lastAuthorization = request.headers.authorization || ''
    if (request.url === `/repos/bobie-labs/1214juben/compare/${rules}...main`) {
      if (fixture.compareStatus !== 200) return send(fixture.compareStatus, { message: 'fixture error' })
      return send(200, { status: fixture.compare })
    }
    if (request.url === `/repos/bobie-labs/1214juben/pulls/${prNumber}`) {
      prIssueRequests += 1
      if (fixture.status !== 200) return send(fixture.status, { message: 'fixture error' })
      return send(200, fixture.pull)
    }
    if (request.url === `/repos/bobie-labs/1214juben/issues/${issueNumber}`) {
      prIssueRequests += 1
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
    RELEASE_MODE: 'false',
    PR_NUMBER: prNumber,
    EXPECTED_COMMIT: candidate,
    CANDIDATE_COMMIT: candidate,
    GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_SHA: rules,
    GITHUB_WORKFLOW_SHA: rules,
    GITHUB_REF: 'refs/heads/main',
    GITHUB_REF_TYPE: 'branch',
    GITHUB_REF_NAME: 'main',
    GITHUB_ACTOR: 'original-dispatcher',
    GITHUB_TRIGGERING_ACTOR: 'rerun-actor',
    GITHUB_RUN_ID: '9001',
    GITHUB_RUN_ATTEMPT: '2',
    GITHUB_WORKFLOW_REF: TRUSTED_WORKFLOW_REF,
    PREFLIGHT_SCRIPT: gateScript,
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
    const noSecret = await run({ TRUSTED_WORKFLOW_ADMIN_TOKEN: '' })
    assert.equal(noSecret.ok, true, noSecret.stderr)
    assert.ok(noSecret.stdout.includes('Preflight PR #175:'), noSecret.stdout)
    const positive = await run()
    assert.equal(positive.ok, true, positive.stderr)
    assert.ok(positive.stdout.includes('Preflight PR #175:'), positive.stdout)
    assert.ok(positive.stdout.includes(`Preflight PR #175: candidate=${candidate} rules=${rules} workflow=${TRUSTED_WORKFLOW_REF}`), positive.stdout)
    assert.ok(positive.stdout.includes('dispatcher=original-dispatcher rerunner=rerun-actor'))
    assert.ok(positive.stdout.includes('run=9001/2'))
    assert.match(positive.stdout, /Refs #165 open/)
    assert.equal(lastAuthorization, 'Bearer test-token')
    const pullRequestMode = await run({
      GITHUB_EVENT_NAME: 'pull_request_target',
      GITHUB_REF: 'refs/heads/unrelated',
      GITHUB_REF_TYPE: 'tag',
      GITHUB_REF_NAME: 'unrelated',
    })
    assert.equal(pullRequestMode.ok, true, pullRequestMode.stderr)
    assert.ok(pullRequestMode.stdout.includes('Preflight PR #175:'), pullRequestMode.stdout)
    assert.ok(pullRequestMode.stdout.includes(`Preflight PR #175: candidate=${candidate} rules=${rules}`), pullRequestMode.stdout)
    fixture.pull.base.ref = 'develop'
    const wrongBase = await run({
      GITHUB_EVENT_NAME: 'pull_request_target',
      GITHUB_REF: 'refs/heads/unrelated',
      GITHUB_REF_TYPE: 'tag',
      GITHUB_REF_NAME: 'unrelated',
    })
    assert.equal(wrongBase.ok, false)
    assert.match(wrongBase.stderr, /PR must target main/)
    fixture.pull = freshPull()
    const ignoreMergeCommit = await run({ GITHUB_SHA: 'e'.repeat(40) })
    assert.equal(ignoreMergeCommit.ok, true, ignoreMergeCommit.stderr)
    const prIssueBefore = prIssueRequests
    const release = await run({ RELEASE_MODE: 'true', PR_NUMBER: '', EXPECTED_COMMIT: '', CANDIDATE_COMMIT: rules })
    assert.equal(release.ok, true, release.stderr)
    assert.ok(release.stdout.includes(`Preflight release: candidate=${rules} rules=${rules} workflow=${TRUSTED_WORKFLOW_REF}`), release.stdout)
    assert.ok(!release.stdout.includes('Preflight PR #'))
    assert.equal(prIssueRequests, prIssueBefore, '主线发布核准不得访问 PR/Issue API')
    const cases = [
      ['规则基线不在 main 历史', () => { fixture.compare = 'behind' }, {}, /Rules commit is not on main history/],
      ['规则基线与主线分叉', () => { fixture.compare = 'diverged' }, {}, /Rules commit is not on main history/],
      ['主线历史读不到', () => { fixture.compareStatus = 404 }, {}, /Cannot read main history for rules commit/],
      ['候选冒充规则基线', () => {}, { EXPECTED_COMMIT: rules, CANDIDATE_COMMIT: rules }, /Candidate commit must not be the rules commit/],
      ['base 伪装成候选', () => {}, { EXPECTED_COMMIT: 'd'.repeat(40), CANDIDATE_COMMIT: 'd'.repeat(40) }, /PR head commit does not match approved commit/],
      ['候选与检出模式不一致', () => {}, { CANDIDATE_COMMIT: rules }, /Candidate commit does not match checked mode/],
      ['候选 ref 派发', () => {}, { GITHUB_REF: 'refs/heads/issue-165-trusted-ci' }, /Trusted executor must be dispatched from main/],
      ['候选 ref 名称', () => {}, { GITHUB_REF_NAME: 'issue-165-trusted-ci' }, /Trusted executor must be dispatched from main/],
      ['非分支 ref', () => {}, { GITHUB_REF_TYPE: 'tag' }, /Trusted executor must be dispatched from main/],
      ['PR 自动复验走发布模式', () => {}, { GITHUB_EVENT_NAME: 'pull_request_target', GITHUB_REF: 'refs/pull/175/merge', GITHUB_REF_NAME: '175/merge', RELEASE_MODE: 'true' }, /Pull request target must not run in release mode/],
      ['未知触发事件', () => {}, { GITHUB_EVENT_NAME: 'push' }, /Unexpected trigger/],
      ['执行器来源工作流异源', () => {}, { GITHUB_WORKFLOW_REF: 'bobie-labs/1214juben/.github/workflows/check.yml@refs/heads/issue-165-trusted-ci' }, /Trusted executor must come from check\.yml on main/],
      ['缺来源工作流', () => {}, { GITHUB_WORKFLOW_REF: '' }, /Trusted executor must come from check\.yml on main/],
      ['错误仓库', () => {}, { REPOSITORY: 'other/repo' }, /Unexpected repository/],
      ['规则提交号非法', () => {}, { GITHUB_WORKFLOW_SHA: 'not-a-sha' }, /Invalid rules commit/],
      ['规则提交号缺失', () => {}, { GITHUB_WORKFLOW_SHA: '' }, /Invalid rules commit/],
      ['候选提交号非法', () => {}, { EXPECTED_COMMIT: 'ABC' }, /Invalid candidate commit/],
      ['PR 编号非法', () => {}, { PR_NUMBER: 'abc' }, /Invalid PR number/],
      ['非法发布模式', () => {}, { RELEASE_MODE: 'yes' }, /Invalid release mode/],
      ['发布模式带 PR 编号', () => {}, { RELEASE_MODE: 'true', PR_NUMBER: '175', EXPECTED_COMMIT: '', CANDIDATE_COMMIT: rules }, /Release mode must not include a PR number/],
      ['发布模式候选不等于执行器', () => {}, { RELEASE_MODE: 'true', PR_NUMBER: '', EXPECTED_COMMIT: '', CANDIDATE_COMMIT: candidate }, /Release candidate must equal workflow commit/],
      ['PR 已关闭', () => { fixture.pull.state = 'closed' }, {}, /PR must be open and unmerged/],
      ['PR 草稿', () => { fixture.pull.draft = true }, {}, /PR must not be a draft/],
      ['PR 已合并', () => { fixture.pull.merged_at = '2026-12-17T00:00:00Z' }, {}, /PR must be open and unmerged/],
      ['base 仓库不符', () => { fixture.pull.base.repo.full_name = 'elsewhere/repo' }, {}, /PR target repository mismatch/],
      ['base 分支不是 main', () => { fixture.pull.base.ref = 'develop' }, {}, /PR must target main/],
      ['分叉头', () => { fixture.pull.head.repo.full_name = 'elsewhere/repo' }, {}, /PR must come from a branch in this repository/],
      ['PR 头漂移', () => { fixture.pull.head.sha = 'c'.repeat(40) }, {}, /PR head commit does not match approved commit/],
      ['缺 Refs', () => { fixture.pull.body = 'no refs here' }, {}, /exactly one standalone Refs #<issue> line/],
      ['两条 Refs', () => { fixture.pull.body = 'Refs #165\nRefs #166\n' }, {}, /exactly one standalone Refs #<issue> line/],
      ['Refs 指向 PR', () => { fixture.issue.pull_request = {} }, {}, /points to a pull request/],
      ['Refs 票已关闭', () => { fixture.issue.state = 'closed' }, {}, /is not open/],
      ['PR API 报错', () => { fixture.status = 404 }, {}, /Cannot read PR #175/],
      ['Issue API 报错', () => { fixture.issueStatus = 404 }, {}, /Cannot read referenced issue #165/],
      ['缺原始派发人', () => {}, { GITHUB_ACTOR: '' }, /Missing original dispatcher/],
      ['缺重跑者', () => {}, { GITHUB_TRIGGERING_ACTOR: '' }, /Missing triggering actor/],
      ['缺受验脚本', () => {}, { PREFLIGHT_SCRIPT: '' }, /Missing preflight script/],
    ]
    for (const [name, mutateFixture, env, pattern] of cases) {
      fixture.status = 200
      fixture.issueStatus = 200
      fixture.compare = 'ahead'
      fixture.compareStatus = 200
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

test('核对实际检出同时核对候选、受信工作流副本与可合并性，候选漂移或改写执行器即拒绝', { skip: process.platform !== 'win32' }, async () => {
  const checkVerify = extractStepRun('check', '核对实际检出').trim()
  const windowsVerify = extractStepRun('windows', '核对实际检出').trim()
  assert.equal(checkVerify, windowsVerify)
  const temp = createTempDirectory(root, 'workflow-test-')
  const scriptPath = join(temp, 'verify-checkout.ps1')
  writeFileSync(scriptPath, checkVerify, 'utf8')
  const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' }
  const git = (...args) => execFileAsync('git', args, { cwd: temp, env: gitEnv, windowsHide: true })
  const commit = async (message) => {
    await git('-c', 'user.name=test', '-c', 'user.email=test@example.com', 'add', '-A')
    await git('-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', message)
  }
  await git('init', '-q')
  await git('checkout', '-q', '-b', 'main')
  mkdirSync(join(temp, '.github/workflows'), { recursive: true })
  writeFileSync(join(temp, '.github/workflows/check.yml'), 'name: trusted\non: workflow_dispatch\n', 'utf8')
  writeFileSync(join(temp, 'shared.txt'), 'base\n', 'utf8')
  await commit('shared base')
  const base = (await git('rev-parse', 'HEAD')).stdout.trim()
  await git('checkout', '-q', '-b', 'executor', base)
  writeFileSync(join(temp, 'shared.txt'), 'main side\n', 'utf8')
  await commit('executor side')
  const executor = (await git('rev-parse', 'HEAD')).stdout.trim()
  await git('checkout', '-q', '-b', 'candidate', base)
  writeFileSync(join(temp, '.github/workflows/check.yml'), 'name: candidate rewrite\non: workflow_dispatch\n', 'utf8')
  writeFileSync(join(temp, 'candidate.txt'), 'candidate\n', 'utf8')
  await commit('candidate head')
  const candidate = (await git('rev-parse', 'HEAD')).stdout.trim()
  await git('checkout', '-q', '-b', 'conflict', base)
  writeFileSync(join(temp, 'shared.txt'), 'candidate side\n', 'utf8')
  await commit('candidate conflict')
  const conflict = (await git('rev-parse', 'HEAD')).stdout.trim()
  await git('checkout', '-q', '-b', 'noworkflow', base)
  writeFileSync(join(temp, 'noworkflow.txt'), 'no workflow copy\n', 'utf8')
  await git('-c', 'user.name=test', '-c', 'user.email=test@example.com', 'rm', '-q', '.github/workflows/check.yml')
  await commit('candidate without workflow copy')
  const noWorkflow = (await git('rev-parse', 'HEAD')).stdout.trim()
  await git('checkout', '-q', candidate)
  const baseEnv = {
    ...process.env,
    CANDIDATE_COMMIT: candidate,
    RELEASE_MODE: 'false',
    GITHUB_SHA: executor,
    GITHUB_WORKFLOW_SHA: executor,
    RULES_SHA: executor,
    PR_NUMBER: '175',
    GITHUB_RUN_ID: '9001',
    GITHUB_RUN_ATTEMPT: '2',
    RUNNER_NAME: 'test-runner',
  }
  const run = async (overrides = {}) => {
    try {
      const result = await execFileAsync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath,
      ], { cwd: temp, env: { ...baseEnv, ...overrides }, encoding: 'utf8', windowsHide: true, timeout: 20000 })
      return { ok: true, ...result }
    } catch (error) {
      return { ok: false, code: error.code, stdout: error.stdout || '', stderr: error.stderr || error.message }
    }
  }
  try {
    const pr = await run()
    assert.equal(pr.ok, true, pr.stderr)
    assert.ok(pr.stdout.includes(`Testing PR #175 candidate=${candidate} rules=${executor} run=9001/2 on test-runner`), pr.stdout)
    assert.ok(pr.stdout.includes('the candidate copy is not a trusted entry'), pr.stdout)

    const drift = await run({ CANDIDATE_COMMIT: executor })
    assert.equal(drift.ok, false)
    assert.match(drift.stderr, /Checkout mismatch/)

    const missingExecutor = await run({ GITHUB_SHA: 'f'.repeat(40), RULES_SHA: 'f'.repeat(40) })
    assert.equal(missingExecutor.ok, false)
    assert.match(missingExecutor.stderr, /Cannot read the trusted workflow blob/)

    await git('checkout', '-q', 'conflict')
    const mergeConflict = await run({ CANDIDATE_COMMIT: conflict })
    assert.equal(mergeConflict.ok, false)
    assert.match(mergeConflict.stderr, /Candidate does not merge cleanly into the rules commit/)
    assert.match(mergeConflict.stderr, /CONFLICT|shared\.txt/, `git merge-tree detail must be preserved: ${mergeConflict.stderr}`)

    await git('checkout', '-q', 'noworkflow')
    const withoutWorkflow = await run({ CANDIDATE_COMMIT: noWorkflow })
    assert.equal(withoutWorkflow.ok, true, withoutWorkflow.stderr)
    assert.ok(withoutWorkflow.stdout.includes('Candidate has no workflow copy'), withoutWorkflow.stdout)

    await git('checkout', '-q', candidate)
    const realGit = (await execFileAsync('where.exe', ['git'], { windowsHide: true })).stdout
      .split(/\r?\n/).map((line) => line.trim()).find((line) => /git\.exe$/i.test(line))
    assert.ok(realGit, 'real git.exe must be resolvable to build the merge-tree shim')
    const shimDir = join(temp, 'gitshim')
    mkdirSync(shimDir, { recursive: true })
    writeFileSync(join(shimDir, 'git.cmd'), [
      '@echo off',
      'setlocal',
      'if "%1"=="merge-tree" goto missing',
      `"${realGit}" %*`,
      'exit /b %ERRORLEVEL%',
      ':missing',
      'echo error: unknown option `write-tree\' >&2',
      'echo usage: git merge-tree [^<options^>] ^<base^> ^<branch1^> ^<branch2^> >&2',
      'exit /b 129',
      '',
    ].join('\r\n'), 'utf8')
    const missingMergeTree = await run({ PATH: `${shimDir};${process.env.Path || process.env.PATH}` })
    assert.equal(missingMergeTree.ok, false, `missing merge-tree must be rejected: ${missingMergeTree.stdout}`)
    assert.match(missingMergeTree.stderr, /Trusted executor git lacks merge-tree support/)
    assert.match(missingMergeTree.stderr, /unknown option/, `git error text must be preserved: ${missingMergeTree.stderr}`)

    await git('checkout', '-q', 'executor')
    const release = await run({ RELEASE_MODE: 'true', CANDIDATE_COMMIT: executor, GITHUB_SHA: executor, RULES_SHA: executor, PR_NUMBER: '' })
    assert.equal(release.ok, true, release.stderr)
    assert.ok(release.stdout.includes(`Testing release candidate=${executor} rules=${executor} run=9001/2 on test-runner`), release.stdout)
    assert.ok(!release.stdout.includes('PR #'))
  } finally {
    removeTempDirectory(root, temp)
  }
})

test('Windows 摘要步骤校验上下文并写出同目录 build.json，字段与二进制摘要一致', { skip: process.platform !== 'win32' }, async () => {
  const digestRun = extractStepRun('windows', '验证离开工具链的作品库，记录摘要并写入 build.json').trim()
  const temp = createTempDirectory(root, 'workflow-test-')
  const scriptPath = join(temp, 'digest.ps1')
  writeFileSync(scriptPath, digestRun, 'utf8')
  mkdirSync(join(temp, 'ops/verify'), { recursive: true })
  writeFileSync(join(temp, 'ops/verify/portable.mjs'), 'process.exit(0)\n', 'utf8')
  const previewDir = 'target/preview-9001-2'
  const binary = Buffer.from('studio-local-fixture-binary', 'utf8')
  mkdirSync(join(temp, previewDir), { recursive: true })
  const binaryPath = join(temp, previewDir, 'studio-local.exe')
  writeFileSync(binaryPath, binary)
  const buildPath = join(temp, previewDir, 'build.json')
  const expectedSha256 = createHash('sha256').update(binary).digest('hex')
  const expectedUpper = expectedSha256.toUpperCase()
  const rules = 'd'.repeat(40)
  const candidate = 'e'.repeat(40)
  const cleanEnv = { ...process.env }
  delete cleanEnv.PSModulePath
  const baseEnv = {
    ...cleanEnv,
    CANDIDATE_COMMIT: rules,
    RULES_SHA: rules,
    GITHUB_SHA: rules,
    GITHUB_RUN_ID: '9001',
    GITHUB_RUN_ATTEMPT: '2',
    PREVIEW_DIR: previewDir,
    RELEASE_MODE: 'true',
    PR_NUMBER: '',
  }
  const run = async (overrides = {}) => {
    try {
      const result = await execFileAsync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath,
      ], { cwd: temp, env: { ...baseEnv, ...overrides }, encoding: 'utf8', windowsHide: true, timeout: 20000 })
      return { ok: true, ...result }
    } catch (error) {
      return { ok: false, code: error.code, stdout: error.stdout || '', stderr: error.stderr || error.message }
    }
  }
  const readManifest = () => {
    const raw = readFileSync(buildPath)
    assert.notDeepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'build.json 不得带 UTF-8 BOM')
    return JSON.parse(raw.toString('utf8'))
  }
  try {
    const release = await run()
    assert.equal(release.ok, true, release.stderr)
    assert.ok(release.stdout.includes(`studio-local candidate=${rules} rules=${rules} run=9001/2 release=true sha256=${expectedUpper}`), release.stdout)
    assert.deepEqual(readManifest(), {
      commit: rules,
      sha256: expectedSha256,
      run_id: '9001',
      run_attempt: '2',
      workflow_sha: rules,
    })

    const pr = await run({ RELEASE_MODE: 'false', CANDIDATE_COMMIT: candidate, PR_NUMBER: '175' })
    assert.equal(pr.ok, true, pr.stderr)
    assert.ok(pr.stdout.includes(`studio-local candidate=${candidate} rules=${rules} run=9001/2 pr=175 sha256=${expectedUpper}`), pr.stdout)
    assert.deepEqual(readManifest(), {
      commit: candidate,
      sha256: expectedSha256,
      run_id: '9001',
      run_attempt: '2',
      workflow_sha: rules,
    })

    writeFileSync(join(temp, 'ops/verify/portable.mjs'), 'process.exit(1)\n', 'utf8')
    writeFileSync(join(temp, previewDir, 'build.json'), 'stale', 'utf8')
    const broken = await run()
    assert.equal(broken.ok, false)
    assert.match(broken.stderr, /Standalone catalog failed/)
    assert.equal(readFileSync(buildPath, 'utf8'), 'stale', '作品库校验失败不得重写 build.json')
    writeFileSync(join(temp, 'ops/verify/portable.mjs'), 'process.exit(0)\n', 'utf8')

    const badCommit = await run({ CANDIDATE_COMMIT: 'not-a-sha' })
    assert.equal(badCommit.ok, false)
    assert.match(badCommit.stderr, /Unexpected commit context/)
    const badRun = await run({ GITHUB_RUN_ID: 'abc' })
    assert.equal(badRun.ok, false)
    assert.match(badRun.stderr, /Unexpected run context/)
  } finally {
    removeTempDirectory(root, temp)
  }
})

test('Runner 持久证据只落指定目录，manifest 记录 SHA、命令、结果、UTC 时间与保留期', { skip: process.platform !== 'win32' }, async () => {
  const script = join(root, 'ops/verify/runner-evidence.ps1')
  const temp = createTempDirectory(root, 'workflow-test-')
  const owner = 'a'.repeat(32)
  const candidate = 'c'.repeat(40)
  const rules = 'd'.repeat(40)
  const cleanEnv = { ...process.env }
  delete cleanEnv.PSModulePath
  const baseEnv = {
    ...cleanEnv,
    GITHUB_WORKSPACE: join(temp, 'workspace'),
    EVIDENCE_ROOT: join(temp, 'evidence'),
    GITHUB_RUN_ID: '9001',
    GITHUB_RUN_ATTEMPT: '2',
    CANDIDATE_COMMIT: candidate,
    RULES_SHA: rules,
    RELEASE_MODE: 'false',
    DELIVER_MODE: 'false',
    JOURNEY_SEASON_200: 'false',
    EVIDENCE_RESULT: 'success',
    WINDOWS_OUTCOME: 'success',
    PORTABLE_OUTCOME: 'success',
    INSTALLER_OUTCOME: 'skipped',
    JOURNEYS_OUTCOME: 'success',
    PR_NUMBER: '175',
    PREVIEW_DIR: 'target/preview-9001-2',
    PREVIEW_OWNER: owner,
  }
  const run = async (overrides = {}) => {
    try {
      const result = await execFileAsync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script,
      ], { env: { ...baseEnv, ...overrides }, encoding: 'utf8', windowsHide: true, timeout: 20000 })
      return { ok: true, ...result }
    } catch (error) {
      return { ok: false, code: error.code, stdout: error.stdout || '', stderr: error.stderr || error.message }
    }
  }
  const buildWorkspace = () => {
    const workspace = join(temp, 'workspace')
    const preview = join(workspace, 'target', 'preview-9001-2')
    mkdirSync(join(preview, 'screens'), { recursive: true })
    writeFileSync(join(preview, '.preview-owner'), owner)
    writeFileSync(join(preview, 'studio-local.exe'), 'program-fixture')
    writeFileSync(join(preview, 'build.json'), '{"commit":"' + candidate + '"}')
    writeFileSync(join(preview, 'screens', 'home.png'), 'png-fixture')
    return preview
  }
  const buildBarePreview = (runId, attempt) => {
    const preview = join(temp, 'workspace', 'target', `preview-${runId}-${attempt}`)
    mkdirSync(preview, { recursive: true })
    writeFileSync(join(preview, '.preview-owner'), owner)
    return preview
  }
  try {
    buildWorkspace()
    const success = await run()
    assert.equal(success.ok, true, success.stderr)
    const runDir = join(temp, 'evidence', 'run-9001-2')
    const manifestRaw = readFileSync(join(runDir, 'manifest.json'))
    assert.notDeepEqual([...manifestRaw.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'manifest 不得带 UTF-8 BOM')
    const manifest = JSON.parse(manifestRaw.toString('utf8'))
    assert.equal(manifest.candidate_commit, candidate)
    assert.equal(manifest.rules_sha, rules)
    assert.equal(manifest.run_id, '9001')
    assert.equal(manifest.run_attempt, '2')
    assert.equal(manifest.result, 'success')
    assert.equal(manifest.release, false)
    assert.equal(manifest.deliver, false)
    assert.equal(manifest.retention_days, 3)
    assert.match(manifest.recorded_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
    assert.match(manifest.expires_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
    assert.deepEqual(manifest.commands.map((command) => command.name), ['windows', 'portable', 'journeys'])
    assert.ok(manifest.commands.every((command) => command.outcome === 'success' && command.command))
    assert.deepEqual(manifest.missing, [])
    const program = manifest.files.find((file) => file.source === 'studio-local.exe')
    assert.match(program.sha256, /^[0-9a-f]{64}$/)
    assert.equal(program.bytes, 'program-fixture'.length)
    const sidecar = readFileSync(join(runDir, 'manifest.sha256'), 'utf8')
    const manifestHash = createHash('sha256').update(manifestRaw).digest('hex')
    assert.ok(sidecar.includes(manifestHash), sidecar)
    assert.ok(success.stdout.includes(`sha256=${manifestHash}`), success.stdout)
    assert.ok(success.stdout.includes('retention_days=3'), success.stdout)

    const repeat = await run()
    assert.equal(repeat.ok, false)
    assert.match(repeat.stderr, /Runner evidence directory already exists/)

    const insideWorkspace = await run({ EVIDENCE_ROOT: join(temp, 'workspace', 'evidence') })
    assert.equal(insideWorkspace.ok, false)
    assert.match(insideWorkspace.stderr, /Evidence root must be outside the checked-out workspace/)

    buildBarePreview('9006', '1')
    const wrongOwner = await run({ GITHUB_RUN_ID: '9006', GITHUB_RUN_ATTEMPT: '1', PREVIEW_DIR: 'target/preview-9006-1', PREVIEW_OWNER: 'b'.repeat(32), EVIDENCE_RESULT: 'failure' })
    assert.equal(wrongOwner.ok, true, wrongOwner.stderr)
    const rejected = JSON.parse(readFileSync(join(temp, 'evidence', 'run-9006-1', 'manifest.json'), 'utf8'))
    assert.equal(rejected.preview_present, false)
    assert.ok(rejected.notes.some((note) => note.includes('Unexpected preview owner')), JSON.stringify(rejected.notes))
    assert.deepEqual(rejected.files, [])

    buildBarePreview('9003', '1')
    const missingProgram = await run({ GITHUB_RUN_ID: '9003', GITHUB_RUN_ATTEMPT: '1', PREVIEW_DIR: 'target/preview-9003-1' })
    assert.equal(missingProgram.ok, false)
    assert.match(missingProgram.stderr, /Missing required evidence/)

    buildBarePreview('9004', '1')
    const failed = await run({ GITHUB_RUN_ID: '9004', GITHUB_RUN_ATTEMPT: '1', PREVIEW_DIR: 'target/preview-9004-1', EVIDENCE_RESULT: 'failure' })
    assert.equal(failed.ok, true, failed.stderr)
    const failedManifest = JSON.parse(readFileSync(join(temp, 'evidence', 'run-9004-1', 'manifest.json'), 'utf8'))
    assert.equal(failedManifest.result, 'failure')
    assert.ok(failedManifest.missing.includes('studio-local.exe'))
    assert.deepEqual(failedManifest.files, [])

    const withoutOwner = await run({ GITHUB_RUN_ID: '9005', GITHUB_RUN_ATTEMPT: '1', PREVIEW_DIR: 'target/preview-9005-1', PREVIEW_OWNER: '', EVIDENCE_RESULT: 'failure' })
    assert.equal(withoutOwner.ok, true, withoutOwner.stderr)
    const ownerlessManifest = JSON.parse(readFileSync(join(temp, 'evidence', 'run-9005-1', 'manifest.json'), 'utf8'))
    assert.equal(ownerlessManifest.preview_present, false)
    assert.ok(ownerlessManifest.notes.some((note) => note.includes('not owned by this run')))
    assert.ok(ownerlessManifest.missing.includes('build.json'))
  } finally {
    removeTempDirectory(root, temp)
  }
})
