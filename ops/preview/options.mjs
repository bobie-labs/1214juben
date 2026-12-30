export function parsePreviewArgs(argv) {
  const positional = []
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg.startsWith('--')) {
      throw new RangeError('无法识别的启动参数。')
    } else {
      positional.push(arg)
    }
  }
  if (positional.length < 2 || positional.length > 3 || !positional[0] || !positional[1]) {
    throw new RangeError('请指定受验作品库程序和已有的本机作品目录。')
  }
  const [bin, root, researchDir] = positional
  return { bin, root, researchDir }
}
