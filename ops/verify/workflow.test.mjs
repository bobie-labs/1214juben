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
const REPOSITORY = 'bobie-labs/1214juben'
const CANDIDATE_BRANCH = 'issue-165-trusted-ci'
const TRUSTED_WORKFLOW_REF = `${REPOSITORY}/.github/workflows/check.yml@refs/heads/${CANDIDATE_BRANCH}`
const TRUSTED_BRANCH_GUARD = "github.repository == 'bobie-labs/1214juben' && github.ref_type == 'branch'"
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
const ALLOWED_STEP_KEYS = ['name', 'uses', 'with', 'env', 'run', 'if', 'id']
const PREFLIGHT_STEP_RUN = "$ErrorActionPreference = 'Stop'\nif ([string]::IsNullOrWhiteSpace($env:PREFLIGHT_SCRIPT)) { throw 'Missing preflight script' }\n& ([scriptblock]::Create($env:PREFLIGHT_SCRIPT))"
const GATE_ENV = {
  GH_TOKEN: '${{ github.token }}',
  REPOSITORY: '${{ github.repository }}',
  RELEASE_MODE: '${{ inputs.release }}',
  PR_NUMBER: '${{ inputs.pr }}',
  EXPECTED_COMMIT: '${{ inputs.commit }}',
  RULES_COMMIT: '${{ inputs.rules }}',
}
const APPROVE_GATE_ENV = { ...GATE_ENV, GATE_PHASE: 'approve' }
const PREFLIGHT_GATE_ENV = { ...GATE_ENV, GATE_PHASE: 'preflight' }
const REQUIRED_GATE_CHECKS = [
  'Run head SHA does not match the candidate commit',
  'Base ref must not masquerade as the candidate run',
  'Rules baseline must differ from the candidate commit',
  'Rules baseline is not on the main branch',
  'Trusted workflow text differs from the rules baseline',
  'Dispatched branch is not the PR head branch',
  'PR head commit does not match the candidate commit',
  'PR body must contain exactly one standalone Refs #<issue> line',
  'PR must target main',
  'PR must come from a branch in this repository',
  'Untrusted source workflow',
]
const SCREENSHOT_UPLOAD_IF = "${{ inputs.deliver == true && !cancelled() && env.PREVIEW_OWNER != '' }}"
const PROGRAM_UPLOAD_IF = "${{ inputs.release == false && inputs.deliver == true && success() }}"
const RUNTIME_UPLOAD_IF = "${{ inputs.release == true && success() && env.PREVIEW_OWNER != '' }}"
const INSTALLER_UPLOAD_IF = RUNTIME_UPLOAD_IF
const CLEANUP_IF = "${{ always() && env.PREVIEW_OWNER != '' }}"
const RUN_CANDIDATE = '${{ github.sha }}'
const RUNTIME_PATH = '${{ env.PREVIEW_DIR }}/studio-local.exe\n${{ env.PREVIEW_DIR }}/build.json\n'
const isArtifactUpload = (step) => typeof step?.uses === 'string' && step.uses.startsWith('actions/upload-artifact@')
const isArtifactUploadNamed = (step, prefix) => isArtifactUpload(step) && typeof step.with?.name === 'string' && step.with.name.startsWith(prefix)
const isScreenshotUpload = (step) => isArtifactUploadNamed(step, 'studio-screens-')
const isProgramUpload = (step) => isArtifactUploadNamed(step, 'studio-local-')
const isRuntimeUpload = (step) => isArtifactUploadNamed(step, 'RuntimeBundle-')
const isInstallerUpload = (step) => isArtifactUploadNamed(step, 'WindowsInstaller-')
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
  const isGuardedStep = isScreenshotUpload(step) || isProgramUpload(step) || isRuntimeUpload(step) || isInstallerUpload(step)
    || step.name === '从 RuntimeBundle 构建正式 Windows 安装器'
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
  if (step.id !== 'gate') errors.push(`${label}: 核准步骤必须登记 id: gate`)
  if (step.name !== '校验受信候选、规则基线、PR 头与原票') errors.push(`${label}: 未识别核准步骤名称`)
  expectEnv(errors, label, step, APPROVE_GATE_ENV)
  expectRun(errors, label, step, { equals: PREFLIGHT_STEP_RUN })
}

function validateHeavySteps(errors, workflow, jobId) {
  const job = workflow.jobs[jobId]
  if (!job || !Array.isArray(job.steps)) return
  const prefix = `check.yml:${jobId}`
  const expectedCount = jobId === 'check' ? 6 : 13
  if (job.steps.length !== expectedCount) errors.push(`${prefix}: 步骤数量必须为 ${expectedCount}，禁止新增或遗漏步骤`)
  const steps = job.steps
  const preflightEnv = {
    ...PREFLIGHT_GATE_ENV,
  }
  const verifyEnv = { PR_NUMBER: '${{ inputs.pr }}', RULES_BLOB: '${{ steps.gate.outputs.rules_blob }}' }
  const checkoutWith = { ref: RUN_CANDIDATE, 'persist-credentials': false }
  const nodeWith = { 'node-version': '24', 'package-manager-cache': false }
  const preflightIndex = steps.findIndex((step) => step?.name === '执行前重新核对候选、规则基线与 PR 头' || (typeof step?.run === 'string' && step.run.includes('PREFLIGHT_SCRIPT')))
  if (preflightIndex !== 0) errors.push(`${prefix}: 执行前复核必须在检出前作为第一步`)
  const preflight = steps[0]
  if (preflight) {
    const label = `${prefix} 步骤 0 执行前复核`
    if (preflight.name !== '执行前重新核对候选、规则基线与 PR 头') errors.push(`${label}: 未识别执行前复核步骤`)
    if (preflight.uses !== undefined) errors.push(`${label}: 执行前复核不得调用动作`)
    if (preflight.id !== 'gate') errors.push(`${label}: 执行前复核必须登记 id: gate`)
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
    const label = `${prefix} 步骤 2 核对实际检出与受信工作流`
    if (verify.name !== '核对实际检出与受信工作流') errors.push(`${label}: 未识别核对步骤`)
    if (verify.uses !== undefined) errors.push(`${label}: 核对步骤不得调用动作`)
    expectEnv(errors, label, verify, verifyEnv)
    expectRun(errors, label, verify, {
      includes: [
        'git rev-parse HEAD',
        '$env:CANDIDATE_COMMIT',
        'Checkout mismatch',
        'Checkout must match the run head SHA',
        'git rev-parse HEAD:.github/workflows/check.yml',
        '$env:RULES_BLOB',
        'Trusted workflow blob mismatch',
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
    expectEnv(errors, label, script, null)
    expectRun(errors, label, script, { equals: './ops/verify/windows.ps1' })
  }
  const digest = steps[5]
  if (digest) {
    const label = `${prefix} 步骤 5 摘要与 build.json`
    if (digest.name !== '验证离开工具链的作品库，记录摘要并写入 build.json') errors.push(`${label}: 未识别摘要步骤`)
    expectEnv(errors, label, digest, { PR_NUMBER: '${{ inputs.pr }}' })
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
    expectEnv(errors, label, buildInstaller, null)
    expectRun(errors, label, buildInstaller, { includes: ['ops/release/release.mjs build-installer', '$env:PREVIEW_DIR', '$env:CANDIDATE_COMMIT'] })
  }
  const journeys = steps[7]
  if (journeys) {
    const label = `${prefix} 步骤 6 窗口旅程`
    if (journeys.name !== '独立浏览器从空作品库到跨季重开') errors.push(`${label}: 未识别窗口旅程步骤`)
    expectEnv(errors, label, journeys, { JOURNEY_SEASON_200: '${{ inputs.season200 }}' })
    expectRun(errors, label, journeys, { equals: './ops/verify/journeys.ps1' })
  }
  const screens = steps[8]
  if (screens) {
    const label = `${prefix} 步骤 7 截图产物`
    if (!screens.uses?.startsWith('actions/upload-artifact@')) errors.push(`${label}: 必须使用已登记产物上传`)
    expectEnv(errors, label, screens, null)
    expectWith(errors, label, screens, {
      name: 'studio-screens-${{ github.sha }}-${{ github.run_id }}-${{ github.run_attempt }}',
      path: '${{ env.PREVIEW_DIR }}/screens/*.png',
      'if-no-files-found': 'error',
      'retention-days': '3',
    })
    if (screens.with?.['if-no-files-found'] !== 'error') errors.push(`${label}: 显式取件缺截图必须报错`)
    if (screens.if !== SCREENSHOT_UPLOAD_IF) errors.push(`${label}: 截图上传必须显式取件 deliver == true，并保留原 !cancelled 与本次预览归属守卫`)
  }
  const local = steps[9]
  if (local) {
    const label = `${prefix} 步骤 8 程序产物`
    if (!local.uses?.startsWith('actions/upload-artifact@')) errors.push(`${label}: 必须使用已登记产物上传`)
    expectEnv(errors, label, local, null)
    expectWith(errors, label, local, {
      name: 'studio-local-${{ github.sha }}-${{ github.run_id }}-${{ github.run_attempt }}',
      path: '${{ env.PREVIEW_DIR }}/studio-local.exe',
      'if-no-files-found': 'error',
      'retention-days': '3',
    })
    if (local.with?.['if-no-files-found'] !== 'error') errors.push(`${label}: 显式取件缺程序必须报错`)
    if (local.if !== PROGRAM_UPLOAD_IF) errors.push(`${label}: 程序产物上传必须仅在 PR 模式且显式取件 deliver == true 与 success()`)
  }
  const runtime = steps[10]
  if (runtime) {
    const label = `${prefix} 步骤 9 RuntimeBundle 产物`
    if (!runtime.uses?.startsWith('actions/upload-artifact@')) errors.push(`${label}: 必须使用已登记产物上传`)
    expectEnv(errors, label, runtime, null)
    expectWith(errors, label, runtime, {
      name: 'RuntimeBundle-${{ github.sha }}-${{ github.run_id }}-${{ github.run_attempt }}',
      path: RUNTIME_PATH,
      'if-no-files-found': 'error',
      'retention-days': '3',
    })
    if (runtime.with?.['if-no-files-found'] !== 'error') errors.push(`${label}: 主线发布缺程序或 build.json 必须报错`)
    if (runtime.if !== RUNTIME_UPLOAD_IF) errors.push(`${label}: RuntimeBundle 上传必须仅在主线发布模式 success() 且预览归属存在时进入`)
  }
  const installer = steps[11]
  if (installer) {
    const label = `${prefix} 步骤 10 WindowsInstaller 产物`
    if (!installer.uses?.startsWith('actions/upload-artifact@')) errors.push(`${label}: 必须使用已登记产物上传`)
    expectEnv(errors, label, installer, null)
    expectWith(errors, label, installer, {
      name: 'WindowsInstaller-${{ github.sha }}-${{ github.run_id }}-${{ github.run_attempt }}',
      path: '${{ env.PREVIEW_DIR }}/*-Setup.zip',
      'if-no-files-found': 'error',
      'retention-days': '3',
    })
    if (installer.if !== INSTALLER_UPLOAD_IF) errors.push(`${label}: WindowsInstaller 上传必须仅在主线发布模式 success() 且预览归属存在时进入`)
  }
  const cleanup = steps[12]
  if (cleanup) {
    const label = `${prefix} 步骤 10 清理`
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
    if (typeof workflow['run-name'] === 'string' && (!workflow['run-name'].includes('inputs.release') || !workflow['run-name'].includes('主线发布'))) {
      errors.push(`${file}: run-name 必须记录主线发布模式 inputs.release`)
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
    } else {
      for (const check of REQUIRED_GATE_CHECKS) {
        if (!workflowEnv.PREFLIGHT_SCRIPT.includes(check)) errors.push(`check.yml: PREFLIGHT_SCRIPT 缺少受验项 ${check}`)
      }
    }
    const triggers = workflow.on && typeof workflow.on === 'object' && !Array.isArray(workflow.on) ? Object.keys(workflow.on) : []
    if (triggers.length !== 1 || triggers[0] !== 'workflow_dispatch') {
      errors.push(`${file}: 只允许 workflow_dispatch 触发，禁止 workflow_call/pull_request 等入口`)
    }
    const inputs = workflow.on?.workflow_dispatch?.inputs
    if (!inputs || typeof inputs !== 'object' || Object.keys(inputs).sort().join(',') !== 'commit,deliver,pr,release,rules,season200') {
      errors.push('check.yml: workflow_dispatch 只允许 release/pr/commit/rules/season200/deliver 输入')
    } else {
      if (inputs.release?.type !== 'boolean' || inputs.release?.default !== false) errors.push('check.yml: release 必须为默认 false 的布尔输入')
      if (inputs.release?.required !== undefined && inputs.release.required !== false) {
        errors.push('check.yml: release 必须为可选输入，required 只能省略或为 false')
      }
      if (inputs.pr?.type !== 'string' || inputs.commit?.type !== 'string' || inputs.rules?.type !== 'string') {
        errors.push('check.yml: pr、commit 与 rules 必须为字符串输入')
      }
      if (inputs.pr?.required === true) errors.push('check.yml: pr 必须可选，由各模式脚本校验')
      if (inputs.commit?.required !== true) errors.push('check.yml: commit 必须必填，受信候选不得留空')
      if (inputs.rules?.required !== true) errors.push('check.yml: rules 必须必填，规则基线不得留空')
      if (hasOwn(inputs.pr, 'default') || hasOwn(inputs.commit, 'default') || hasOwn(inputs.rules, 'default')) {
        errors.push('check.yml: pr/commit/rules 不得设置默认值')
      }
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
      if (job.if !== TRUSTED_BRANCH_GUARD) errors.push(`${key}: if 必须严格等于受信分支守卫，不允许恒真或其他表达式`)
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
      CANDIDATE_COMMIT: RUN_CANDIDATE,
      RULES_SHA: '${{ inputs.rules }}',
      RELEASE_MODE: '${{ inputs.release }}',
    }
    if (!sameFlatMap(checkEnv, expectedCheckEnv)) {
      errors.push('check.yml:check: env 必须严格固定 CANDIDATE_COMMIT、RULES_SHA 与 RELEASE_MODE')
    }
    const windowsEnv = workflow.jobs?.windows?.env
    if (!sameFlatMap(windowsEnv, {
      ...expectedCheckEnv,
      PREVIEW_DIR: 'target/preview-${{ github.run_id }}-${{ github.run_attempt }}',
      RELEASE_VERSION: 'v0.0.0-ci.${{ github.run_number }}',
    })) {
      errors.push('check.yml:windows: env 必须严格固定 CANDIDATE_COMMIT、RULES_SHA、RELEASE_MODE、PREVIEW_DIR 与 RELEASE_VERSION')
    }
    const checkPreflight = workflow.jobs?.check?.steps?.[0]?.run
    const windowsPreflight = workflow.jobs?.windows?.steps?.[0]?.run
    const approvePreflight = workflow.jobs?.approve?.steps?.[0]?.run
    if (typeof approvePreflight === 'string' && approvePreflight !== checkPreflight) {
      errors.push('check.yml: approve 的受验脚本必须与执行前复核脚本完全一致')
    }
    if (typeof checkPreflight === 'string' && typeof windowsPreflight === 'string' && checkPreflight !== windowsPreflight) {
      errors.push('check.yml: check 与 windows 的执行前复核脚本必须完全一致')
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
  const branch = release ? 'main' : CANDIDATE_BRANCH
  return {
    inputs: { release, pr: release ? '' : '175', commit: candidate, rules: release ? candidate : rules, season200: false, deliver },
    github: {
      sha: candidate,
      ref: `refs/heads/${branch}`,
      ref_type: 'branch',
      ref_name: branch,
      repository: REPOSITORY,
      run_id: runId,
      run_attempt: attempt,
      actor: 'original-dispatcher',
      triggering_actor: 'rerun-actor',
      workflow_ref: `${REPOSITORY}/.github/workflows/check.yml@refs/heads/${branch}`,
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
    ['缺受信分支守卫', () => mutate((workflow) => { workflow.jobs.approve.if = "github.repository == 'bobie-labs/1214juben'" }), /受信分支守卫/],
    ['守卫恒真但保留原比较字样', () => mutate((workflow) => { workflow.jobs.approve.if = `true || (${TRUSTED_BRANCH_GUARD})` }), /受信分支守卫/],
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
    ['deliver 改为必填', () => mutate((workflow) => { workflow.on.workflow_dispatch.inputs.deliver.required = true }), /deliver 必须为可选/],
    ['缺少 deliver 输入', () => mutate((workflow) => { delete workflow.on.workflow_dispatch.inputs.deliver }), /workflow_dispatch 只允许/],
    ['release 默认改为 true', () => mutate((workflow) => { workflow.on.workflow_dispatch.inputs.release.default = true }), /release 必须为默认 false/],
    ['release 改为必填', () => mutate((workflow) => { workflow.on.workflow_dispatch.inputs.release.required = true }), /release 必须为可选/],
    ['缺少 release 输入', () => mutate((workflow) => { delete workflow.on.workflow_dispatch.inputs.release }), /workflow_dispatch 只允许/],
    ['pr 改为必填', () => mutate((workflow) => { workflow.on.workflow_dispatch.inputs.pr.required = true }), /pr 必须可选/],
    ['commit 改为可选', () => mutate((workflow) => { workflow.on.workflow_dispatch.inputs.commit.required = false }), /commit 必须必填/],
    ['rules 改为可选', () => mutate((workflow) => { workflow.on.workflow_dispatch.inputs.rules.required = false }), /rules 必须必填/],
    ['缺少 rules 输入', () => mutate((workflow) => { delete workflow.on.workflow_dispatch.inputs.rules }), /workflow_dispatch 只允许/],
    ['rules 设置默认值', () => mutate((workflow) => { workflow.on.workflow_dispatch.inputs.rules.default = 'abc' }), /pr\/commit\/rules 不得设置默认值/],
    ['pr 设置默认值', () => mutate((workflow) => { workflow.on.workflow_dispatch.inputs.pr.default = '1' }), /pr\/commit\/rules 不得设置默认值/],
    ['commit 设置默认值', () => mutate((workflow) => { workflow.on.workflow_dispatch.inputs.commit.default = 'abc' }), /pr\/commit\/rules 不得设置默认值/],
    ['run-name 不记录取件选择', () => mutate((workflow) => {
      workflow['run-name'] = workflow['run-name'].replace(' / 取件 ${{ inputs.deliver }}', '')
    }), /run-name 必须记录取件/],
    ['run-name 不记录主线发布模式', () => mutate((workflow) => {
      workflow['run-name'] = '受信复验 PR #${{ inputs.pr }} / 候选 ${{ github.sha }} / 规则 ${{ inputs.rules }} / 取件 ${{ inputs.deliver }}'
    }), /run-name 必须记录主线发布模式/],
    ['check 检出 ref 绕开 run headSha', () => mutate((workflow) => {
      const checkout = workflow.jobs.check.steps.find((step) => step.uses?.startsWith('actions/checkout@'))
      checkout.with.ref = '${{ inputs.commit }}'
    }), /检出/],
    ['windows 检出 ref 绕开 run headSha', () => mutate((workflow) => {
      const checkout = workflow.jobs.windows.steps.find((step) => step.uses?.startsWith('actions/checkout@'))
      checkout.with.ref = '${{ inputs.commit }}'
    }), /检出/],
    ['check 作业 CANDIDATE_COMMIT 绕开 run headSha', () => mutate((workflow) => {
      workflow.jobs.check.env.CANDIDATE_COMMIT = '${{ inputs.commit }}'
    }), /check: env 必须严格固定/],
    ['windows 作业 CANDIDATE_COMMIT 绕开 run headSha', () => mutate((workflow) => {
      workflow.jobs.windows.env.CANDIDATE_COMMIT = '${{ inputs.commit }}'
    }), /windows: env 必须严格固定/],
    ['check 作业 RULES_SHA 冒充候选', () => mutate((workflow) => {
      workflow.jobs.check.env.RULES_SHA = '${{ github.sha }}'
    }), /check: env 必须严格固定/],
    ['windows 作业 RULES_SHA 冒充候选', () => mutate((workflow) => {
      workflow.jobs.windows.env.RULES_SHA = '${{ github.sha }}'
    }), /windows: env 必须严格固定/],
    ['执行前复核步骤缺少 RULES_COMMIT', () => mutate((workflow) => {
      delete workflow.jobs.check.steps[0].env.RULES_COMMIT
    }), /env 必须严格为/],
    ['核准步骤缺少 RULES_COMMIT', () => mutate((workflow) => {
      delete workflow.jobs.approve.steps[0].env.RULES_COMMIT
    }), /env 必须严格为/],
    ['核准脚本与执行前复核不一致', () => mutate((workflow) => {
      workflow.jobs.approve.steps[0].run = "Write-Output 'bypass'"
    }), /approve 的受验脚本必须与执行前复核脚本完全一致|run 必须为/],
    ['受验脚本缺少候选与 headSha 绑定', () => mutate((workflow) => {
      workflow.env.PREFLIGHT_SCRIPT = workflow.env.PREFLIGHT_SCRIPT.replace('Run head SHA does not match the candidate commit', '')
    }), /PREFLIGHT_SCRIPT 缺少受验项/],
    ['受验脚本缺少 base 伪装拒绝', () => mutate((workflow) => {
      workflow.env.PREFLIGHT_SCRIPT = workflow.env.PREFLIGHT_SCRIPT.replace('Base ref must not masquerade as the candidate run', '')
    }), /PREFLIGHT_SCRIPT 缺少受验项/],
    ['受验脚本缺少规则基线校验', () => mutate((workflow) => {
      workflow.env.PREFLIGHT_SCRIPT = workflow.env.PREFLIGHT_SCRIPT.replace('Rules baseline is not on the main branch', '')
    }), /PREFLIGHT_SCRIPT 缺少受验项/],
    ['受验脚本缺少受信工作流文本比对', () => mutate((workflow) => {
      workflow.env.PREFLIGHT_SCRIPT = workflow.env.PREFLIGHT_SCRIPT.replace('Trusted workflow text differs from the rules baseline', '')
    }), /PREFLIGHT_SCRIPT 缺少受验项/],
    ['受验脚本缺少派发分支与 PR 头绑定', () => mutate((workflow) => {
      workflow.env.PREFLIGHT_SCRIPT = workflow.env.PREFLIGHT_SCRIPT.replace('Dispatched branch is not the PR head branch', '')
    }), /PREFLIGHT_SCRIPT 缺少受验项/],
    ['check 作业缺少 RELEASE_MODE', () => mutate((workflow) => {
      delete workflow.jobs.check.env.RELEASE_MODE
    }), /check: env 必须严格固定/],
    ['windows 作业缺少 RELEASE_MODE', () => mutate((workflow) => {
      delete workflow.jobs.windows.env.RELEASE_MODE
    }), /windows: env 必须严格固定/],
    ['执行前复核步骤缺少 RELEASE_MODE', () => mutate((workflow) => {
      delete workflow.jobs.check.steps[0].env.RELEASE_MODE
    }), /env 必须严格为/],
    ['核对实际检出缺少 run headSha 复核', () => mutate((workflow) => {
      workflow.jobs.check.steps[2].run = workflow.jobs.check.steps[2].run.replace("if ($head -cne $env:GITHUB_SHA) { throw 'Checkout must match the run head SHA' }", '')
    }), /Checkout must match the run head SHA/],
    ['核对实际检出缺少受信工作流 blob 比对', () => mutate((workflow) => {
      workflow.jobs.windows.steps[2].run = workflow.jobs.windows.steps[2].run.replace("if ($LASTEXITCODE -ne 0 -or $workflowBlob -cne $env:RULES_BLOB) { throw 'Trusted workflow blob mismatch' }", '')
    }), /Trusted workflow blob mismatch/],
    ['摘要步骤不写 build.json', () => mutate((workflow) => {
      workflow.jobs.windows.steps[5].run = workflow.jobs.windows.steps[5].run.replace("[IO.File]::WriteAllText((Join-Path $env:PREVIEW_DIR 'build.json'), ($manifest | ConvertTo-Json), [Text.UTF8Encoding]::new($false))", '')
    }), /build\.json/],
    ['RuntimeBundle 缺少 build.json', () => mutate((workflow) => {
      artifactUploads(workflow.jobs.windows)[2].with.path = '${{ env.PREVIEW_DIR }}/studio-local.exe'
    }), /RuntimeBundle/],
    ['RuntimeBundle 按取件跳过', () => mutate((workflow) => {
      artifactUploads(workflow.jobs.windows)[2].if = "${{ inputs.release == true && inputs.deliver == true && success() && env.PREVIEW_OWNER != '' }}"
    }), /RuntimeBundle/],
    ['RuntimeBundle 不用 run headSha 命名', () => mutate((workflow) => {
      artifactUploads(workflow.jobs.windows)[2].with.name = 'RuntimeBundle-${{ inputs.commit }}-${{ github.run_id }}-${{ github.run_attempt }}'
    }), /RuntimeBundle/],
    ['程序产物上传在主线发布模式也进入', () => mutate((workflow) => {
      artifactUploads(workflow.jobs.windows)[1].if = "${{ inputs.deliver == true && success() }}"
    }), /程序产物上传必须仅在 PR 模式/],
    ['截图上传在主线发布模式也进入', () => mutate((workflow) => {
      artifactUploads(workflow.jobs.windows)[0].if = "${{ inputs.release == false && inputs.deliver == true && !cancelled() && env.PREVIEW_OWNER != '' }}"
    }), /截图上传必须显式取件/],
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
    ['产物用规则基线而非 run headSha 命名', () => mutate((workflow) => {
      const upload = artifactUploads(workflow.jobs.windows)[1]
      upload.with.name = 'studio-local-${{ inputs.rules }}-${{ github.run_id }}-${{ github.run_attempt }}'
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
    }), /程序产物上传必须仅在 PR 模式/],
    ['截图上传取件条件反向', () => mutate((workflow) => {
      artifactUploads(workflow.jobs.windows)[0].if = "${{ inputs.deliver != true && !cancelled() && env.PREVIEW_OWNER != '' }}"
    }), /截图上传必须显式取件/],
    ['程序上传取件条件反向', () => mutate((workflow) => {
      artifactUploads(workflow.jobs.windows)[1].if = "${{ inputs.deliver != true && success() }}"
    }), /程序产物上传必须仅在 PR 模式/],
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
      workflow.jobs.windows.if = `${TRUSTED_BRANCH_GUARD} && inputs.deliver == true`
    }), /受信分支守卫/],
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
        || isRuntimeUpload(step) || isInstallerUpload(step)
        || step.name === '从 RuntimeBundle 构建正式 Windows 安装器'
        || step.name === '清理本次预览副本'
      if (allowedGuard) continue
      assert.equal(hasOwn(step, 'if'), false, `${jobId} required step must not be conditional`)
      assert.equal(hasOwn(step, 'continue-on-error'), false, `${jobId} required step must not ignore failure`)
    }
  }
})

test('run 的 headSha 就是候选，规则基线单独记录，检出、产物和消费端只用候选', () => {
  const workflow = parseWorkflow(readFileSync(join(workflowsDir, 'check.yml'), 'utf8'))
  const cases = [
    { rules: '1'.repeat(40), candidate: 'a'.repeat(40), runId: '501', attempt: '2', deliver: false },
    { rules: '3'.repeat(40), candidate: 'b'.repeat(40), runId: '502', attempt: '7', deliver: true },
  ]
  for (const { rules, candidate, runId, attempt, deliver } of cases) {
    const context = resolvedRunContext(rules, candidate, runId, attempt, deliver)
    assert.notEqual(rules, candidate)
    assert.equal(context.github.sha, candidate)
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
      assert.notEqual(job.env.CANDIDATE_COMMIT, job.env.RULES_SHA)
      assert.equal(resolveExpressions(job.env.RELEASE_MODE, context), 'false')
      const checkout = job.steps.find((step) => step.uses?.startsWith('actions/checkout@'))
      assert.equal(resolveExpressions(checkout.with.ref, context), candidate)
      const verify = job.steps.find((step) => step.name === '核对实际检出与受信工作流')
      assert.equal(resolveExpressions(verify.env.PR_NUMBER, context), '175')
      assert.equal(verify.env.RULES_BLOB, '${{ steps.gate.outputs.rules_blob }}')
      assert.match(verify.run, /candidate=\$head rules=\$env:RULES_SHA run=\$env:GITHUB_RUN_ID\/\$env:GITHUB_RUN_ATTEMPT/)
    }
    assert.equal(resolveExpressions(workflow.jobs.windows.env.PREVIEW_DIR, context), `target/preview-${runId}-${attempt}`)
    const uploads = artifactUploads(workflow.jobs.windows)
    assert.deepEqual(uploads.map((step) => resolveExpressions(step.with.name, context)), [
      `studio-screens-${candidate}-${runId}-${attempt}`,
      `studio-local-${candidate}-${runId}-${attempt}`,
      `RuntimeBundle-${candidate}-${runId}-${attempt}`,
      `WindowsInstaller-${candidate}-${runId}-${attempt}`,
    ])
    assert.equal(uploads[0].if, SCREENSHOT_UPLOAD_IF)
    assert.equal(uploads[1].if, PROGRAM_UPLOAD_IF)
    assert.equal(uploads[2].if, RUNTIME_UPLOAD_IF)
    assert.equal(uploads[3].if, INSTALLER_UPLOAD_IF)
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
    assert.ok(runName.startsWith(`主线发布 / 候选 ${rules} / 规则 ${rules} / 取件 ${deliver}`), runName)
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
      assert.equal(resolveExpressions(preflight.env.EXPECTED_COMMIT, context), rules)
      assert.equal(resolveExpressions(preflight.env.RULES_COMMIT, context), rules)
    }
    assert.equal(resolveExpressions(workflow.jobs.windows.env.PREVIEW_DIR, context), `target/preview-${runId}-${attempt}`)
    const uploads = artifactUploads(workflow.jobs.windows)
    assert.deepEqual(uploads.map((step) => resolveExpressions(step.with.name, context)), [
      `studio-screens-${rules}-${runId}-${attempt}`,
      `studio-local-${rules}-${runId}-${attempt}`,
      `RuntimeBundle-${rules}-${runId}-${attempt}`,
      `WindowsInstaller-${rules}-${runId}-${attempt}`,
    ])
    assert.equal(uploads[0].if, SCREENSHOT_UPLOAD_IF)
    assert.equal(uploads[1].if, PROGRAM_UPLOAD_IF)
    assert.equal(uploads[2].if, RUNTIME_UPLOAD_IF)
    assert.equal(uploads[3].if, INSTALLER_UPLOAD_IF)
    const digest = workflow.jobs.windows.steps.find((step) => typeof step.run === 'string' && step.run.includes('studio-local candidate='))
    assert.match(digest.run, /studio-local candidate=\$env:CANDIDATE_COMMIT rules=\$env:RULES_SHA run=\$env:GITHUB_RUN_ID\/\$env:GITHUB_RUN_ATTEMPT \$target sha256=\$digest/)
  }
  const checklist = readFileSync(join(root, 'docs/检查表.md'), 'utf8')
  assert.ok(checklist.includes('studio-local-候选完整提交号-运行编号-尝试编号'))
  assert.ok(checklist.includes('studio-screens-候选完整提交号-运行编号-尝试编号'))
  assert.ok(checklist.includes('studio-local candidate=<候选提交号> rules=<规则提交号> run=<运行编号>/<尝试编号>'))
  assert.ok(checklist.includes('本仓已停用所有托管计算'))
  assert.ok(checklist.includes('后续正常 PR 直接沿用受信入口'))
  const readme = readFileSync(join(root, 'README.md'), 'utf8')
  const collaboration = readFileSync(join(root, 'docs/项目协作.md'), 'utf8')
  for (const doc of [checklist, readme, collaboration]) {
    assert.ok(doc.includes('受信'))
    assert.ok(doc.includes('-f deliver=true'))
    assert.ok(!doc.includes('.github/workflows/windows.yml'))
    assert.ok(!doc.includes('当前主线仍部署旧入口'))
  }
})

test('受信派发与执行前复核共用一份受验脚本：候选通过，base 伪装与各类漂移失败', { skip: process.platform !== 'win32' }, async () => {
  const workflow = parseWorkflow(readFileSync(join(workflowsDir, 'check.yml'), 'utf8'))
  const preflightScript = workflow.env.PREFLIGHT_SCRIPT
  assert.equal(typeof preflightScript, 'string')
  const approveStep = extractStepRun('approve', '校验受信候选、规则基线、PR 头与原票')
  const checkStep = extractStepRun('check', '执行前重新核对候选、规则基线与 PR 头')
  const windowsStep = extractStepRun('windows', '执行前重新核对候选、规则基线与 PR 头')
  assert.equal(approveStep.trim(), checkStep.trim())
  assert.equal(checkStep.trim(), windowsStep.trim())
  assert.equal(approveStep.trim(), PREFLIGHT_STEP_RUN)
  const temp = createTempDirectory(root, 'workflow-test-')
  const scriptPath = join(temp, 'gate.ps1')
  writeFileSync(scriptPath, approveStep, 'utf8')
  const candidate = 'a'.repeat(40)
  const rules = 'b'.repeat(40)
  const base = 'c'.repeat(40)
  const prNumber = '175'
  const issueNumber = '165'
  const rulesBlob = 'd'.repeat(40)
  const driftedBlob = 'e'.repeat(40)
  const freshPull = () => ({
    state: 'open',
    draft: false,
    merged_at: null,
    body: `Refs #${issueNumber}\n`,
    base: { ref: 'main', repo: { full_name: REPOSITORY } },
    head: { ref: CANDIDATE_BRANCH, sha: candidate, repo: { full_name: REPOSITORY } },
  })
  const fixture = {
    status: 200,
    pull: freshPull(),
    issue: { state: 'open' },
    issueStatus: 200,
    compareStatus: 200,
    compare: 'ahead',
    blobStatus: 200,
    candidateBlob: rulesBlob,
    rulesBlob,
  }
  const requestedPaths = []
  let lastAuthorization = ''
  const server = createServer((request, response) => {
    const send = (status, body) => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(body))
    }
    const url = new URL(request.url, 'http://127.0.0.1')
    requestedPaths.push(url.pathname)
    lastAuthorization = request.headers.authorization || ''
    if (url.pathname === `/repos/${REPOSITORY}/pulls/${prNumber}`) {
      if (fixture.status !== 200) return send(fixture.status, { message: 'fixture error' })
      return send(200, fixture.pull)
    }
    if (url.pathname === `/repos/${REPOSITORY}/issues/${issueNumber}`) {
      if (fixture.issueStatus !== 200) return send(fixture.issueStatus, { message: 'fixture error' })
      return send(200, fixture.issue)
    }
    if (url.pathname === `/repos/${REPOSITORY}/compare/${rules}...main`) {
      if (fixture.compareStatus !== 200) return send(fixture.compareStatus, { message: 'fixture error' })
      return send(200, { status: fixture.compare })
    }
    if (url.pathname === `/repos/${REPOSITORY}/contents/.github/workflows/check.yml`) {
      if (fixture.blobStatus !== 200) return send(fixture.blobStatus, { message: 'fixture error' })
      const ref = url.searchParams.get('ref')
      return send(200, { sha: ref === rules ? fixture.rulesBlob : fixture.candidateBlob })
    }
    send(404, { message: 'not found' })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const outputPath = join(temp, 'gate-output.txt')
  const baseEnv = {
    ...process.env,
    GH_TOKEN: 'test-token',
    REPOSITORY,
    RELEASE_MODE: 'false',
    PR_NUMBER: prNumber,
    EXPECTED_COMMIT: candidate,
    RULES_COMMIT: rules,
    GATE_PHASE: 'approve',
    GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
    GITHUB_SHA: candidate,
    GITHUB_REF: `refs/heads/${CANDIDATE_BRANCH}`,
    GITHUB_REF_TYPE: 'branch',
    GITHUB_REF_NAME: CANDIDATE_BRANCH,
    GITHUB_ACTOR: 'original-dispatcher',
    GITHUB_TRIGGERING_ACTOR: 'rerun-actor',
    GITHUB_RUN_ID: '9001',
    GITHUB_RUN_ATTEMPT: '2',
    GITHUB_WORKFLOW_REF: TRUSTED_WORKFLOW_REF,
    GITHUB_OUTPUT: outputPath,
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
    assert.match(positive.stdout, /Approved PR #175/)
    assert.ok(positive.stdout.includes(`@ ${candidate};`))
    assert.ok(positive.stdout.includes(`rules=${rules}`))
    assert.ok(positive.stdout.includes(`run_sha=${candidate}`))
    assert.ok(positive.stdout.includes(`ref=refs/heads/${CANDIDATE_BRANCH}`))
    assert.ok(positive.stdout.includes(`workflow=${TRUSTED_WORKFLOW_REF}`))
    assert.ok(positive.stdout.includes('dispatcher=original-dispatcher rerunner=rerun-actor'))
    assert.ok(positive.stdout.includes('run=9001/2'))
    assert.match(positive.stdout, /Refs #165 open/)
    assert.equal(lastAuthorization, 'Bearer test-token')
    const outputs = readFileSync(outputPath, 'utf8')
    assert.ok(outputs.includes(`candidate=${candidate}`))
    assert.ok(outputs.includes(`rules=${rules}`))
    assert.ok(outputs.includes(`rules_blob=${rulesBlob}`))
    assert.ok(outputs.includes(`pr=${prNumber}`))
    assert.ok(outputs.includes(`issue=${issueNumber}`))

    const preflight = await run({ GATE_PHASE: 'preflight' })
    assert.equal(preflight.ok, true, preflight.stderr)
    assert.match(preflight.stdout, /Preflight PR #175/)

    requestedPaths.length = 0
    const release = await run({
      RELEASE_MODE: 'true',
      PR_NUMBER: '',
      EXPECTED_COMMIT: rules,
      RULES_COMMIT: rules,
      GITHUB_SHA: rules,
      GITHUB_REF: 'refs/heads/main',
      GITHUB_REF_NAME: 'main',
      GITHUB_WORKFLOW_REF: `${REPOSITORY}/.github/workflows/check.yml@refs/heads/main`,
    })
    assert.equal(release.ok, true, release.stderr)
    assert.ok(release.stdout.includes(`Approved release: ${REPOSITORY} main @ ${rules};`), release.stdout)
    assert.ok(release.stdout.includes(`rules=${rules}`))
    assert.ok(release.stdout.includes('run=9001/2'))
    assert.ok(!release.stdout.includes('Approved PR #'))
    assert.ok(!requestedPaths.some((path) => path.includes('/pulls/') || path.includes('/issues/')), '主线发布核准不得访问 PR/Issue API')

    const cases = [
      ['base ref 伪装候选', () => {}, { GITHUB_REF: 'refs/heads/main', GITHUB_REF_NAME: 'main', GITHUB_SHA: base, GITHUB_WORKFLOW_REF: `${REPOSITORY}/.github/workflows/check.yml@refs/heads/main` }, /Base ref must not masquerade as the candidate run/],
      ['候选与 run headSha 漂移', () => {}, { GITHUB_SHA: base }, /Run head SHA does not match the candidate commit/],
      ['候选格式非法', () => {}, { EXPECTED_COMMIT: 'ABC' }, /Invalid candidate commit/],
      ['run headSha 格式非法', () => {}, { GITHUB_SHA: 'not-a-sha' }, /Invalid run head SHA/],
      ['规则基线格式非法', () => {}, { RULES_COMMIT: 'not-a-sha' }, /Invalid rules commit/],
      ['规则基线冒充候选', () => {}, { RULES_COMMIT: candidate }, /Rules baseline must differ from the candidate commit/],
      ['规则基线漂移出主线', () => { fixture.compare = 'diverged' }, {}, /Rules baseline is not on the main branch/],
      ['规则基线接口失败', () => { fixture.compareStatus = 404 }, {}, /Cannot compare the rules baseline with main/],
      ['候选工作流文本被改', () => { fixture.candidateBlob = driftedBlob }, {}, /Trusted workflow text differs from the rules baseline/],
      ['工作流 blob 接口失败', () => { fixture.blobStatus = 404 }, {}, /Cannot read the trusted workflow blob/],
      ['派发分支不是 PR 头分支', () => { fixture.pull.head.ref = 'other-branch' }, {}, /Dispatched branch is not the PR head branch/],
      ['PR 头漂移', () => { fixture.pull.head.sha = base }, {}, /PR head commit does not match the candidate commit/],
      ['PR 关闭', () => { fixture.pull.state = 'closed' }, {}, /PR must be open and unmerged/],
      ['PR 草稿', () => { fixture.pull.draft = true }, {}, /PR must not be a draft/],
      ['PR 已合并', () => { fixture.pull.merged_at = '2026-12-17T00:00:00Z' }, {}, /PR must be open and unmerged/],
      ['PR 目标仓库不符', () => { fixture.pull.base.repo.full_name = 'elsewhere/repo' }, {}, /PR target repository mismatch/],
      ['PR 目标分支不是 main', () => { fixture.pull.base.ref = 'develop' }, {}, /PR must target main/],
      ['fork 头', () => { fixture.pull.head.repo.full_name = 'elsewhere/repo' }, {}, /PR must come from a branch in this repository/],
      ['缺 Refs', () => { fixture.pull.body = 'no refs here' }, {}, /exactly one standalone Refs #<issue> line/],
      ['多条 Refs', () => { fixture.pull.body = 'Refs #165\nRefs #166\n' }, {}, /exactly one standalone Refs #<issue> line/],
      ['Refs 指向 PR', () => { fixture.issue.pull_request = {} }, {}, /points to a pull request/],
      ['Refs 票已关闭', () => { fixture.issue.state = 'closed' }, {}, /is not open/],
      ['PR 接口失败', () => { fixture.status = 404 }, {}, /Cannot read PR #175/],
      ['票接口失败', () => { fixture.issueStatus = 404 }, {}, /Cannot read referenced issue #165/],
      ['PR 号非法', () => {}, { PR_NUMBER: 'abc' }, /Invalid PR number/],
      ['仓库不符', () => {}, { REPOSITORY: 'other/repo' }, /Unexpected repository/],
      ['发布模式非法', () => {}, { RELEASE_MODE: 'yes' }, /Invalid release mode/],
      ['来源工作流异源', () => {}, { GITHUB_WORKFLOW_REF: 'other/repo/.github/workflows/check.yml@refs/heads/issue-165-trusted-ci' }, /Untrusted source workflow/],
      ['来源工作流缺失', () => {}, { GITHUB_WORKFLOW_REF: '' }, /Untrusted source workflow/],
      ['来源工作流指向别的 ref', () => {}, { GITHUB_WORKFLOW_REF: `${REPOSITORY}/.github/workflows/check.yml@refs/heads/other` }, /Untrusted source workflow/],
      ['缺原始派发人', () => {}, { GITHUB_ACTOR: '' }, /Missing original dispatcher/],
      ['缺重跑者', () => {}, { GITHUB_TRIGGERING_ACTOR: '' }, /Missing triggering actor/],
      ['不是分支派发', () => {}, { GITHUB_REF_TYPE: 'tag' }, /Trusted run must be dispatched from a branch/],
      ['发布模式跑在候选分支', () => {}, { RELEASE_MODE: 'true', PR_NUMBER: '', EXPECTED_COMMIT: rules, RULES_COMMIT: rules }, /Release run must be dispatched from main/],
      ['发布模式带 PR 号', () => {}, { RELEASE_MODE: 'true', PR_NUMBER: '175', EXPECTED_COMMIT: rules, RULES_COMMIT: rules, GITHUB_SHA: rules, GITHUB_REF: 'refs/heads/main', GITHUB_REF_NAME: 'main', GITHUB_WORKFLOW_REF: `${REPOSITORY}/.github/workflows/check.yml@refs/heads/main` }, /Release mode must not include a PR number/],
      ['发布模式规则基线不等于发布提交', () => {}, { RELEASE_MODE: 'true', PR_NUMBER: '', EXPECTED_COMMIT: rules, RULES_COMMIT: candidate, GITHUB_SHA: rules, GITHUB_REF: 'refs/heads/main', GITHUB_REF_NAME: 'main', GITHUB_WORKFLOW_REF: `${REPOSITORY}/.github/workflows/check.yml@refs/heads/main` }, /Release rules baseline must equal the released commit/],
    ]
    for (const [name, mutateFixture, env, pattern] of cases) {
      fixture.status = 200
      fixture.issueStatus = 200
      fixture.compareStatus = 200
      fixture.compare = 'ahead'
      fixture.blobStatus = 200
      fixture.candidateBlob = rulesBlob
      fixture.rulesBlob = rulesBlob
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
test('核对实际检出同时核对 run headSha 与受信工作流 blob，两种模式输出目标清晰', { skip: process.platform !== 'win32' }, async () => {
  const checkVerify = extractStepRun('check', '核对实际检出与受信工作流').trim()
  const windowsVerify = extractStepRun('windows', '核对实际检出与受信工作流').trim()
  assert.equal(checkVerify, windowsVerify)
  const temp = createTempDirectory(root, 'workflow-test-')
  const scriptPath = join(temp, 'verify-checkout.ps1')
  writeFileSync(scriptPath, checkVerify, 'utf8')
  const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' }
  await execFileAsync('git', ['init', '-q'], { cwd: temp, env: gitEnv, windowsHide: true })
  mkdirSync(join(temp, '.github/workflows'), { recursive: true })
  writeFileSync(join(temp, '.github/workflows/check.yml'), 'name: fixture\n', 'utf8')
  await execFileAsync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', 'add', '-A'], { cwd: temp, env: gitEnv, windowsHide: true })
  await execFileAsync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'fixture'], { cwd: temp, env: gitEnv, windowsHide: true })
  const { stdout: headOutput } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: temp, env: gitEnv, windowsHide: true })
  const head = headOutput.trim()
  const { stdout: blobOutput } = await execFileAsync('git', ['rev-parse', 'HEAD:.github/workflows/check.yml'], { cwd: temp, env: gitEnv, windowsHide: true })
  const rulesBlob = blobOutput.trim()
  const rules = 'b'.repeat(40)
  assert.match(head, /^[0-9a-f]{40}$/)
  assert.match(rulesBlob, /^[0-9a-f]{40}$/)
  assert.notEqual(head, rules)
  const baseEnv = {
    ...process.env,
    CANDIDATE_COMMIT: head,
    RELEASE_MODE: 'false',
    GITHUB_SHA: head,
    RULES_SHA: rules,
    RULES_BLOB: rulesBlob,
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
    assert.ok(pr.stdout.includes(`Testing PR #175 candidate=${head} rules=${rules} run=9001/2 on test-runner`), pr.stdout)

    const prMismatch = await run({ CANDIDATE_COMMIT: rules })
    assert.equal(prMismatch.ok, false)
    assert.match(prMismatch.stderr, /Checkout mismatch/)

    const runShaMismatch = await run({ GITHUB_SHA: rules })
    assert.equal(runShaMismatch.ok, false)
    assert.match(runShaMismatch.stderr, /Checkout must match the run head SHA/)

    const blobMismatch = await run({ RULES_BLOB: 'f'.repeat(40) })
    assert.equal(blobMismatch.ok, false)
    assert.match(blobMismatch.stderr, /Trusted workflow blob mismatch/)

    const release = await run({ RELEASE_MODE: 'true', CANDIDATE_COMMIT: head, GITHUB_SHA: head, RULES_SHA: head, PR_NUMBER: '' })
    assert.equal(release.ok, true, release.stderr)
    assert.ok(release.stdout.includes(`Testing release candidate=${head} rules=${head} run=9001/2 on test-runner`), release.stdout)
    assert.ok(!release.stdout.includes('PR #'))

    const releaseCandidateMismatch = await run({ RELEASE_MODE: 'true', CANDIDATE_COMMIT: rules, GITHUB_SHA: head, RULES_SHA: head, PR_NUMBER: '' })
    assert.equal(releaseCandidateMismatch.ok, false)
    assert.match(releaseCandidateMismatch.stderr, /Checkout mismatch/)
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
