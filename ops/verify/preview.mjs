// Handwritten source-package preview must not inherit local model or credit configuration.
if (process.argv.length !== 4) throw new Error('手写预览只接受已核验的作品库程序和新建空作品目录。')
delete process.env.STUDIO_MODELS_FILE
delete process.env.STUDIO_CREDITS_DIR
await import('../preview/studio.mjs')
