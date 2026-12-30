import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const repositoryRoot = process.argv[2] ? path.resolve(process.argv[2]) : process.cwd()
const outputDir = process.argv[3] ? path.resolve(process.argv[3]) : null
const canonicalRelativePath = 'docs/日常和校准/质量主验收/《潮汐档案》1-100集-canonical清单.md'
const baselineCommit = '98a7b4928d57cab53122c478877a554e9ae39906'
const fixedHead = '33fae95b63f811f0d47d4c72f13d5aa4e3c16610'
const round = 'round-1'
const layers = ['layer-1-episode', 'layer-2-continuity', 'layer-3-arc', 'layer-4-chief', 'judge']

function runGit(args) {
  const result = spawnSync('git', ['-C', repositoryRoot, ...args], { encoding: 'utf8' })
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`)
  }
  return result.stdout.trim()
}

function runGitBuffer(args) {
  const result = spawnSync('git', ['-C', repositoryRoot, ...args], { encoding: null })
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr?.toString('utf8') || result.stdout?.toString('utf8')}`)
  }
  return result.stdout
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex')
}

function gitBlobHash(buffer) {
  return crypto.createHash('sha1').update(`blob ${buffer.length}\0`).update(buffer).digest('hex')
}

function countHan(text) {
  return [...text].filter((character) => /\p{Script=Han}/u.test(character)).length
}

function parseCanonical(canonicalText) {
  const entries = new Map()
  const sections = canonicalText.split(/^### 第(\d+)集\s*$/mu)
  for (let index = 1; index < sections.length; index += 2) {
    const episode = Number(sections[index])
    const body = sections[index + 1] || ''
    const match = body.match(/^- 正式正文：`([^`]+)`$/mu)
    if (!match) throw new Error(`canonical entry ${episode} has no formal正文 path`)
    entries.set(episode, match[1])
  }
  return entries
}

function extractBody(text) {
  const marker = /^## 正文\s*$/mu
  const found = marker.exec(text)
  if (!found) throw new Error('canonical body has no ## 正文 section')
  const body = text.slice(found.index + found[0].length).replace(/^\s*\n/, '').replace(/\s+$/, '') + '\n'
  if (!body.trim()) throw new Error('canonical body empty')
  return body
}

const canonicalBuffer = runGitBuffer(['show', `${baselineCommit}:${canonicalRelativePath}`])
const canonicalText = canonicalBuffer.toString('utf8')
const canonicalEntries = parseCanonical(canonicalText)
if (canonicalEntries.size !== 100) throw new Error(`canonical entries expected 100, got ${canonicalEntries.size}`)

const treeLines = runGit(['ls-tree', '-r', baselineCommit, 'docs/日常和校准/质量主验收']).split('\n').filter(Boolean)
const treeHashes = new Map(treeLines.map(line => {
  const [object, filePath] = line.split('\t')
  const [mode, type, blob] = object.split(' ')
  return [filePath, { mode, type, blob }]
}))

const episodes = []
for (let episode = 1; episode <= 100; episode += 1) {
  const relativePath = canonicalEntries.get(episode)
  if (!relativePath) throw new Error(`missing canonical episode ${episode}`)
  const workingBuffer = fs.readFileSync(path.join(repositoryRoot, relativePath))
  const buffer = runGitBuffer(['show', `${baselineCommit}:${relativePath}`])
  const fileSha = sha256(buffer)
  if (sha256(workingBuffer) !== fileSha) throw new Error(`working tree drift for V1 input ${relativePath}`)
  const treeEntry = treeHashes.get(relativePath)
  if (!treeEntry || treeEntry.type !== 'blob' || treeEntry.blob !== gitBlobHash(buffer)) {
    throw new Error(`git tree drift for V1 input ${relativePath}`)
  }
  const text = buffer.toString('utf8')
  if (text.includes('\r') || text.charCodeAt(0) === 0xfeff) throw new Error(`non-LF or BOM in ${relativePath}`)
  const body = extractBody(text)
  if (body.length > 48_000) throw new Error(`episode ${episode} exceeds 48,000 UTF-16 units`)
  const stat = fs.statSync(path.join(repositoryRoot, relativePath))
  episodes.push({
    episode,
    relativePath,
    fileSha256: fileSha,
    bodySha256: sha256(Buffer.from(body, 'utf8')),
    gitBlob: treeEntry.blob,
    bytes: buffer.length,
    bodyBytes: Buffer.byteLength(body, 'utf8'),
    lfLines: text.split('\n').length - 1,
    cjkHan: countHan(text),
    bodyCjkHan: countHan(body),
    lastWriteTime: stat.mtime.toISOString(),
    latestCommit: runGit(['log', '-1', '--format=%H', '--', relativePath]),
    sourceCommit: baselineCommit,
    role: 'canonical-v1-input',
    qualityJudgment: 'unobserved',
  })
}

const manifest = {
  schema: '377-round1-canonical-manifest/v1',
  generatedAt: new Date().toISOString(),
  round,
  fixedHead,
  baseline: {
    v1MergeCommit: baselineCommit,
    canonicalRelativePath,
    canonicalSha256: sha256(canonicalBuffer),
    canonicalGitBlob: runGit(['rev-parse', `${baselineCommit}:${canonicalRelativePath}`]),
  },
  range: { first: 1, last: 100 },
  count: episodes.length,
  totalBytes: episodes.reduce((sum, item) => sum + item.bytes, 0),
  totalBodyBytes: episodes.reduce((sum, item) => sum + item.bodyBytes, 0),
  totalCjkHan: episodes.reduce((sum, item) => sum + item.cjkHan, 0),
  totalBodyCjkHan: episodes.reduce((sum, item) => sum + item.bodyCjkHan, 0),
  revisionSource: 'canonical-v1-readonly-implementation-pending',
  canonicalText,
  episodes,
  boundaries: [
    'V1 1–100 集正文只读，不在本清单或后续改稿中覆盖。',
    '本清单固定完整 100 集唯一输入和来源 SHA；不代表任何层级质量通过或模型调用发生。',
    '正式作品库 revision 与真实作者入口读回尚待真实写作链验证；当前不伪造 revision、usage、实际模型或候选。',
  ],
}

const layerInput = (layer) => ({
  schema: '377-round1-layer-input/v1',
  generatedAt: manifest.generatedAt,
  round,
  layer,
  fixedHead,
  baseline: manifest.baseline,
  upstreamAcceptedVersion: baselineCommit,
  upstreamAcceptedRevision: 'canonical-v1-readonly-implementation-pending',
  status: 'ready-frozen-input-no-model-call',
  coverage: { first: 1, last: 100, count: 100 },
  episodes: episodes.map(item => ({
    episode: item.episode,
    relativePath: item.relativePath,
    sourceCommit: item.sourceCommit,
    fileSha256: item.fileSha256,
    bodySha256: item.bodySha256,
    gitBlob: item.gitBlob,
    role: item.role,
  })),
  requiredEvidenceFields: [
    'input', 'sourceVersion', 'sourceRevision', 'candidate', 'acceptedVersion', 'failedCandidates',
    'diff', 'prompt', 'skillVersion', 'requestedModel', 'actualModel', 'usage', 'balance', 'errors',
    'judgeLocation', 'rollback', 'readback',
  ],
  requestedModel: 'deepseek-v4.1-flash-eco-1214',
  actualModel: null,
  usage: null,
  balance: null,
  candidate: null,
  acceptedVersion: null,
  failedCandidates: [],
  judgeLocation: null,
  rollback: null,
  readback: null,
})

const output = {
  manifest,
  layerInputs: Object.fromEntries(layers.map(layer => [layer, layerInput(layer)])),
}

if (outputDir) {
  fs.mkdirSync(outputDir, { recursive: true })
  fs.writeFileSync(path.join(outputDir, '《潮汐档案》1-100集-V1-canonical清单.json'),
    `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  for (const layer of layers) {
    fs.writeFileSync(path.join(outputDir, `${layer}-输入包.json`),
      `${JSON.stringify(layerInput(layer), null, 2)}\n`, 'utf8')
  }
  console.log(JSON.stringify({
    episodes: episodes.length,
    totalBytes: manifest.totalBytes,
    totalBodyBytes: manifest.totalBodyBytes,
    canonicalSha256: manifest.baseline.canonicalSha256,
    outputDir,
  }, null, 2))
} else {
  process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`)
}
