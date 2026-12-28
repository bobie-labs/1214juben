import { execFile } from 'node:child_process'
import { realpath, stat } from 'node:fs/promises'
import { dirname } from 'node:path'

// Only the parent process chooses paths. No shell and no model credentials.
const establishes = new Set(['create','import_copy','import_drafts','import_exact'])

export function shelfFailure(action, value) {
  const messages = {
    empty:'没有用空白内容覆盖原稿。', title:'请填写作品名称。',
    backup:'备份文件不完整或有变化，请重新选取。原作品没有改动。',
    edited:'原稿已经更新。本次文字另存为待对照副本，当前正式稿未被覆盖。',
    stale_inputs:'写作时用到的前文已有修改。保留了这版草稿，尚未替换正文。',
    different_entry:'作品、季或集不匹配。',
    unknown:'没有找到这个版本，请重新打开稿件核对。',
    verify:establishes.has(action)
      ? '新作品可能已创建，尚不能确认。请先回首页核对是否已出现，不要重复提交。'
      : '还不能确认保存结果，请保留文字，再次保存会核对同一次操作。',
    format:'作品格式无法识别。请保留原文件，核对作品库版本。',
    integrity:'正文与保存时不一致，原件已保留。请在历史版本中核对。',
    drafts:'散稿内容不符合导入要求，请重新选择文件；没有创建新作品。',
  }
  const message = value.code === 'drafts' && value.message
    ? value.message + ' 没有创建新作品。'
    : messages[value.code] ?? '未能完成操作，请保留文字并检查本机作品库。'
  return { code:value.code, message }
}

export async function openShelf(executable, folder, { exec = execFile } = {}) {
  const bin = await realpath(executable)
  const root = await realpath(folder)
  if (!(await stat(bin)).isFile() || !(await stat(root)).isDirectory()) throw new Error('请检查作品库路径')
  const options = {
    cwd: dirname(bin), windowsHide: true, timeout: 15000, maxBuffer: 16 * 1024 ** 2,
    env: { SystemRoot: process.env.SystemRoot }, encoding: 'utf8',
  }
  return request => new Promise((resolve, reject) => {
    const archive = ['backup','inspect_backup','import_copy','import_drafts','import_exact'].includes(request.action)
    const limits = archive ? {...options, timeout:120000, maxBuffer:64 * 1024 ** 2} : options
    const child = exec(bin, [root], limits, (error, result) => {
      if (error?.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER' && archive) {
        return resolve({ok:false, value:{code:'too_large',message:'作品超过本机版的 64 MiB 备份大小。请保留完整的作品文件夹。'}})
      }
      if (error && error.code !== 1) return reject(error)
      try {
        const value = JSON.parse(result)
        if (!error) return resolve({ ok:true, value })
        resolve({ ok:false, value:shelfFailure(request.action, value) })
      } catch (e) { reject(e) }
    })
    child.stdin.on('error', reject)
    child.stdin.end(JSON.stringify(request))
  })
}
