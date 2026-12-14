import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const cwd = fileURLToPath(new URL('../../', import.meta.url))
const run = (command, args) => execFileSync(command, args, { cwd, stdio: 'inherit' })

run(process.execPath, ['ops/verify/repository.mjs'])
run(process.execPath, ['--import', './ops/verify/boundaries.mjs', '--test', '--test-concurrency=1', 'ops/verify/repository.test.mjs', 'tests/contract/studio.test.mjs'])
run('cargo', ['test', '--offline', '--locked', '--jobs', '1', '--manifest-path', 'apps/desktop/src-tauri/Cargo.toml'])
