import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createTempDirectory, removeTempDirectory } from './temp.mjs'

const execFileAsync = promisify(execFile)

const root = fileURLToPath(new URL('../../', import.meta.url))
const checkWorkflow = readFileSync(join(root, '.github/workflows/check.yml'), 'utf8').replace(/\r\n/g, '\n')
const windowsWorkflow = readFileSync(join(root, '.github/workflows/windows.yml'), 'utf8').replace(/\r\n/g, '\n')
const sourceCheck = readFileSync(join(root, 'ops/verify/source-check.ps1'), 'utf8').replace(/\r\n/g, '\n')

test('受信工作流只走共享 Runner，保留必验项且不再触发托管计算', () => {
  for (const workflow of [checkWorkflow, windowsWorkflow]) {
    assert.doesNotMatch(workflow, /^\s*(pull_request|pull_request_target):/m)
    assert.doesNotMatch(workflow, /runs-on:\s*(ubuntu|windows|macos)-/i)
    assert.doesNotMatch(workflow, /\bwrite\b/)
    for (const match of workflow.matchAll(/runs-on:\s*(.+)/g)) {
      assert.match(match[1], /self-hosted/, 'only the existing self-hosted runner is allowed')
    }
  }
  assert.match(checkWorkflow, /^\s*workflow_dispatch:/m)
  assert.match(checkWorkflow, /^\s*approve:/m)
  assert.match(checkWorkflow, /^\s*check:/m)
  assert.match(checkWorkflow, /^\s*windows:/m)
  assert.match(checkWorkflow, /needs: approve/)
  assert.match(checkWorkflow, /uses: \.\/\.github\/workflows\/windows\.yml/)
  assert.match(checkWorkflow, /source-check\.ps1/)
  assert.match(checkWorkflow, /repository\.mjs/)
  assert.match(windowsWorkflow, /^\s*workflow_call:/m)
  assert.doesNotMatch(windowsWorkflow, /^\s*workflow_dispatch:/m)
  assert.match(windowsWorkflow, /windows\.ps1/)
  assert.match(windowsWorkflow, /portable\.mjs/)
  assert.match(windowsWorkflow, /journeys\.ps1/)
  for (const workflow of [checkWorkflow, windowsWorkflow]) {
    for (const match of workflow.matchAll(/uses: actions\/checkout@[0-9a-f]+\n\s+with:\n((?:\s{10}.+\n)+)/g)) {
      assert.match(match[1], /persist-credentials: false/)
    }
  }
  assert.match(checkWorkflow, /ref: \$\{\{ inputs\.commit \}\}/)
  assert.match(windowsWorkflow, /ref: \$\{\{ inputs\.commit \}\}/)
  assert.doesNotMatch(checkWorkflow.split('  check:')[0], /actions\/checkout/)
  assert.match(windowsWorkflow, /studio-screens-\$\{\{ github\.sha \}\}-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/)
  assert.match(windowsWorkflow, /studio-local-\$\{\{ github\.sha \}\}-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/)
  assert.match(sourceCheck, /git archive --format=zip/)
  assert.match(sourceCheck, /Expand-Archive/)
  assert.doesNotMatch(sourceCheck, /tar\.exe/)
})

test('受信调度先校验 PR、分支、完整提交和开放原票，再允许检出', { skip: process.platform !== 'win32' }, async () => {
  const lines = checkWorkflow.split(/\r?\n/)
  const begin = lines.findIndex((line) => line.includes('# BEGIN APPROVAL'))
  const end = lines.findIndex((line) => line.includes('# END APPROVAL'))
  assert.ok(begin > 0 && end > begin)
  const script = lines.slice(begin + 1, end).join('\n')
  const temp = createTempDirectory(root, 'workflow-test-')
  const scriptPath = join(temp, 'approval.ps1')
  writeFileSync(scriptPath, script, 'utf8')
  const commit = 'a'.repeat(40)
  const fixture = {
    status: 200,
    pull: {
      state: 'open',
      draft: false,
      merged_at: null,
      body: 'Refs #165\n',
      base: { ref: 'main', repo: { full_name: 'bobie-labs/1214juben' } },
      head: { ref: 'issue-165-trusted-ci', sha: commit, repo: { full_name: 'bobie-labs/1214juben' } },
    },
    issue: { state: 'open' },
    issueStatus: 200,
  }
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
    EXPECTED_COMMIT: commit,
    GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
    GITHUB_SHA: commit,
    GITHUB_REF_TYPE: 'branch',
    GITHUB_REF_NAME: 'issue-165-trusted-ci',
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
    assert.equal(lastAuthorization, 'Bearer test-token')
    const cases = [
      ['bad commit format', () => {}, { EXPECTED_COMMIT: 'ABC', GITHUB_SHA: 'ABC' }],
      ['wrong dispatch sha', () => {}, { GITHUB_SHA: 'b'.repeat(40) }],
      ['wrong ref type', () => {}, { GITHUB_REF_TYPE: 'tag' }],
      ['branch drift', () => {}, { GITHUB_REF_NAME: 'other-branch' }],
      ['pr closed', () => { fixture.pull.state = 'closed' }, {}],
      ['pr draft', () => { fixture.pull.draft = true }, {}],
      ['fork head', () => { fixture.pull.head.repo.full_name = 'elsewhere/repo' }, {}],
      ['base branch wrong', () => { fixture.pull.base.ref = 'develop' }, {}],
      ['head sha moved', () => { fixture.pull.head.sha = 'c'.repeat(40) }, {}],
      ['missing refs', () => { fixture.pull.body = 'no refs here' }, {}],
      ['two refs', () => { fixture.pull.body = 'Refs #165\nRefs #166\n' }, {}],
      ['refs points to pr', () => { fixture.issue.pull_request = {} }, {}],
      ['refs issue closed', () => { fixture.issue.state = 'closed' }, {}],
      ['pr api error', () => { fixture.status = 404 }, {}],
      ['issue api error', () => { fixture.issueStatus = 404 }, {}],
    ]
    for (const [name, mutate, env] of cases) {
      fixture.status = 200
      fixture.issueStatus = 200
      fixture.pull.state = 'open'
      fixture.pull.draft = false
      fixture.pull.body = 'Refs #165\n'
      fixture.pull.base.ref = 'main'
      fixture.pull.head.repo.full_name = 'bobie-labs/1214juben'
      fixture.pull.head.sha = commit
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