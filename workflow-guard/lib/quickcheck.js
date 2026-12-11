// 编辑后的语法快检：只做最便宜、最确定的一步，避免把错误留到测试阶段。
// 注意：检查器是子进程，在受限沙箱里可能起不来；起不来时按“跳过”处理，
// 绝不能把环境问题误报成语法错误，也绝不能因为检查器异常而卡住工作流。
import { execFile } from 'node:child_process'
import { extname } from 'node:path'

/** 支持的扩展名里是否包含该文件；不做内容嗅探。 */
export function supportsQuickCheck(extensions, filePath) {
  if (typeof filePath !== 'string' || filePath === '') return false
  const ext = extname(filePath).toLowerCase()
  return Array.isArray(extensions) && extensions.includes(ext)
}

/** 读取 JSON 的小脚本，避免 Windows 下引号转义问题。 */
const JSON_CHECK = 'const fs=require("node:fs");JSON.parse(fs.readFileSync(process.argv[1],"utf8"))'

/**
 * 对单个文件跑语法检查。
 * @returns {Promise<{ok: boolean, output?: string, skipped?: string}>}
 *   ok=true 表示“没有反对意见”；skipped 非空表示检查器未能运行（按不打扰处理）。
 */
export function quickCheck(filePath, { timeoutMs = 8000, nodePath = process.execPath } = {}) {
  const ext = extname(filePath).toLowerCase()
  const argv = ext === '.json' ? ['-e', JSON_CHECK, filePath] : ['--check', filePath]
  return new Promise(resolve => {
    let settled = false
    const done = value => {
      if (settled) return
      settled = true
      resolve(value)
    }
    try {
      // execFile 的“起不来”是同步 throw 或异步 error（syscall=spawn），两条路都要接住。
      execFile(
        nodePath,
        argv,
        { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024, encoding: 'utf8' },
        (error, stdout, stderr) => {
          if (!error) {
            done({ ok: true })
            return
          }
          if (error.syscall === 'spawn') {
            done({ ok: true, skipped: `检查器无法启动（${error.code ?? 'spawn failed'}）` })
            return
          }
          if (error.killed === true) {
            done({ ok: true, skipped: `检查器超时（${timeoutMs}ms）` })
            return
          }
          const text = [stderr, stdout].filter(Boolean).join('\n').trim()
          done({ ok: false, output: text === '' ? String(error.message) : text.slice(0, 4000) })
        },
      )
    } catch (error) {
      done({ ok: true, skipped: `检查器无法启动（${error instanceof Error ? error.message : String(error)}）` })
    }
  })
}
