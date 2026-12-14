import { execFile } from 'node:child_process'
import { realpath, stat } from 'node:fs/promises'
import { dirname } from 'node:path'

// Only the parent process chooses paths. No shell and no model credentials.
export async function openShelf(executable, folder) {
  const bin = await realpath(executable)
  const root = await realpath(folder)
  if (!(await stat(bin)).isFile() || !(await stat(root)).isDirectory()) throw new Error('请检查作品库路径')
  const options = {
    cwd: dirname(bin), windowsHide: true, timeout: 15000, maxBuffer: 16 * 1024 ** 2,
    env: { SystemRoot: process.env.SystemRoot }, encoding: 'utf8',
  }
  return request => new Promise((resolve, reject) => {
    const child = execFile(bin, [root], options, (error, result) => {
      if (error && error.code !== 1) return reject(error)
      try {
        const value = JSON.parse(result)
        if (!error) return resolve({ ok:true, value })
        const messages = {
          empty:'没有用空白内容覆盖原稿。', title:'请填写作品名称。',
          edited:'这份稿件已有更新。你的改动已另存，当前版本未被覆盖。',
          stale_inputs:'写作时用到的前文已有修改。保留了这版草稿，尚未替换正文。',
          unknown:'没有找到这个版本，请重新打开稿件核对。',
          verify:'还不能确认保存结果，请保留文字，再次保存会核对同一次操作。',
          format:'作品格式无法识别。请保留原文件，核对作品库版本。',
          integrity:'正文与保存时不一致，原件已保留。请在历史版本中核对。',
        }
        const message = messages[value.code] ?? '未能完成操作，请保留文字并检查本机作品库。'
        resolve({ ok:false, value:{ code:value.code, message } })
      } catch (e) { reject(e) }
    })
    child.stdin.on('error', reject)
    child.stdin.end(JSON.stringify(request))
  })
}
