import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const repositoryRoot = process.argv[2] ? path.resolve(process.argv[2]) : process.cwd();
const outputPath = process.argv[3] ? path.resolve(process.argv[3]) : null;
const canonicalRelativePath = 'docs/日常和校准/质量主验收/《潮汐档案》1-100集-canonical清单.md';
const baselineCommit = '98a7b4928d57cab53122c478877a554e9ae39906';
const episodeRange = { first: 1, last: 10 };

function runGit(args) {
  const result = spawnSync('git', ['-C', repositoryRoot, ...args], { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
}

function runGitBuffer(args) {
  const result = spawnSync('git', ['-C', repositoryRoot, ...args], { encoding: null });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr?.toString('utf8') || result.stdout?.toString('utf8')}`);
  }
  return result.stdout;
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function countHan(text) {
  return [...text].filter((character) => /\p{Script=Han}/u.test(character)).length;
}

function parseCanonical(canonicalText) {
  const entries = new Map();
  const sections = canonicalText.split(/^### 第(\d+)集\s*$/mu);
  for (let index = 1; index < sections.length; index += 2) {
    const episode = Number(sections[index]);
    const body = sections[index + 1] || '';
    const match = body.match(/^- 正式正文：`([^`]+)`$/mu);
    if (!match) {
      throw new Error(`canonical entry ${episode} has no formal正文 path`);
    }
    entries.set(episode, match[1]);
  }
  return entries;
}

const canonicalBuffer = runGitBuffer(['show', `${baselineCommit}:${canonicalRelativePath}`]);
const canonicalText = canonicalBuffer.toString('utf8');
const canonicalEntries = parseCanonical(canonicalText);
const episodes = [];

for (let episode = episodeRange.first; episode <= episodeRange.last; episode += 1) {
  const relativePath = canonicalEntries.get(episode);
  if (!relativePath) {
    throw new Error(`missing canonical episode ${episode}`);
  }
  const absolutePath = path.join(repositoryRoot, relativePath);
  const workingTreeBuffer = fs.readFileSync(absolutePath);
  const buffer = runGitBuffer(['show', `${baselineCommit}:${relativePath}`]);
  if (sha256(workingTreeBuffer) !== sha256(buffer)) {
    throw new Error(`working tree drift for V1 input ${relativePath}`);
  }
  const text = buffer.toString('utf8');
  const stat = fs.statSync(absolutePath);
  episodes.push({
    episode,
    relativePath,
    fileSha256: sha256(buffer),
    bytes: buffer.length,
    lfLines: text.split('\n').length - 1,
    cjkHan: countHan(text),
    lastWriteTime: stat.mtime.toISOString(),
    latestCommit: runGit(['log', '-1', '--format=%H', '--', relativePath]),
    sourceCommit: baselineCommit,
    role: 'canonical-v1-input',
    qualityJudgment: 'unobserved',
  });
}

const manifest = {
  schema: '377-stage-b-input-manifest/v2',
  generatedAt: new Date().toISOString(),
  sourceRepositoryHead: runGit(['rev-parse', 'HEAD']),
  baseline: {
    v1MergeCommit: baselineCommit,
    canonicalRelativePath,
    canonicalSha256: sha256(canonicalBuffer),
  },
  range: episodeRange,
  episodes,
  boundaries: [
    '只固定第一层第1–10集的输入，不代表任何层级质量通过。',
    '不修改V1正文，不把失败候选或未接受候选写入正式状态。',
    '真实模型调用、usage、余额和作品库写回均未在此脚本中执行。',
  ],
};

const output = `${JSON.stringify(manifest, null, 2)}\n`;
if (outputPath) {
  fs.writeFileSync(outputPath, output, 'utf8');
} else {
  process.stdout.write(output);
}
