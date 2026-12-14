import { execFileSync } from 'node:child_process'
import { posix } from 'node:path'
import { pathToFileURL } from 'node:url'

const entry = 'AGENTS.md'
const required = ['docs/PRD.md', 'spec/产品行为.md', 'docs/设计/架构与目录.md',
  'docs/项目协作.md', 'docs/总计划.md', 'docs/检查表.md']
const privatePath = /^(?:private|data|tmp|\.worktrees)\/|(?:^|\/)(?:\.env(?!\.example$)(?:\..*)?|[^/]+\.(?:pem|key|p12|pfx))$/i

export function inspect(files) {
  const problems = []
  const seen = new Set()
  const report = (file, code, message) => problems.push(code + ' ' + file + ' ' + message)
  for (const path of [entry, 'README.md', ...required]) {
    if (!files.get(path)?.trim()) report(path, 'G01', '缺少有效原件')
  }
  const links = new Set()
  for (const [path, body] of files) {
    if (privatePath.test(path)) report(path, 'G02', '本机资料、临时产物或凭据不能入仓')
    const key = path.normalize('NFC').toLowerCase()
    if (seen.has(key)) report(path, 'G02', '路径在大小写不敏感的系统中重名')
    seen.add(key)
    if (!path.endsWith('.md')) continue
    if (/(?:[A-Z]:[\\/]Users[\\/]|\/Users\/[^/]+\/)/i.test(body)) report(path, 'G02', '请隐去个人目录')
    const prose = body.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, '')
    for (const [, ref] of prose.matchAll(/\]\(([^)]+)\)/g)) {
      if (/^https?:\/\//.test(ref)) {
        if (!path.startsWith('docs/依据/') && /^https?:\/\/github\.com\/bobie-labs\/agentxinjuben(?:[\/#]|$)/i.test(ref)) {
          report(path, 'G01', '历史仓链接只能放在依据目录 ' + ref)
        }
        continue
      }
      const [file, anchor] = ref.split('#', 2)
      const dest = file ? posix.normalize(posix.join(posix.dirname(path), file)) : path
      if (path === entry) links.add(dest)
      if (!files.has(dest) || (anchor && !files.get(dest).includes('id="' + anchor + '"'))) {
        report(path, 'G01', '缺少引用目标 ' + ref)
      }
    }
  }
  for (const path of required) {
    if (!links.has(path)) report(entry, 'G01', '缺少到现行原件的入口 ' + path)
  }
  return problems
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' })
  const files = new Map()
  for (const path of git('ls-files', '-z').split('\0').filter(Boolean)) {
    files.set(path, path.endsWith('.md') ? git('cat-file', 'blob', ':' + path) : '')
  }
  const issues = inspect(files)
  if (issues.length) {
    console.error(issues.join('\n'))
    process.exitCode = 1
  } else {
    console.log('G01 G02 OK · checked staged paths and documentation:', files.size)
  }
}
