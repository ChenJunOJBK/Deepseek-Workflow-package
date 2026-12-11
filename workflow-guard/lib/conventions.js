// 通用协作约定注入：把“该怎么干活”的默认规矩随插件带进每个会话，
// 由 index.js 在 agent/created 时作为 model-facing 上下文注入。
// 默认文本刻意保持短小（约 500 字），可由 conventions.text 整体覆盖。

/** 默认约定：通用、与具体项目无关；与项目 AGENTS.md 冲突时以项目文件为准。 */
export const DEFAULT_CONVENTIONS = [
  '以下是本机 workflow-guard 插件注入的通用协作约定。它与项目自带的 AGENTS.md / CLAUDE.md 同时生效；两者冲突时，以项目文件为准。',
  '1. 先计划后动手：多步骤任务或任何改代码，先说明现状、方法、影响点、验证方式，等用户确认。',
  '2. 改动最小化：只改与任务直接相关的文件，不顺手重构，不批量格式化。',
  '3. 注释用中文：文件头写职责与边界，不直观的分支写“为什么”，不复述代码字面。',
  '4. 改完必须验证：跑项目已有的测试或检查命令，确认退出码与输出；没跑要说明原因。',
  '5. 不伪造通过：测试失败、命令报错、超时都如实报告原始错误，不声称“已验证”。',
  '6. 危险命令先确认：rm -rf、格式化、强推、发布、删库等，先说明影响并等用户确认。',
  '7. 失败如实报告：找不到原因就写“未定位”，给出已排除项与下一步，不编造结论。',
  '8. 全程用用户的语言回复（默认中文），界面与日志文案保持中英双语成对维护。',
  '9. 不擅自执行 git 操作：不提交、不推送、不改写历史，除非用户明确要求。',
  '10. 不删除用户的文件与证据（备份、日志、截图）；清理临时文件前先确认。',
].join('\n')

const TRUNCATED_MARK = '\n…（约定文本过长，已截断）'

/**
 * 生成注入文本：text 非空则整体覆盖默认值；超过 maxChars 时截断并加提示。
 * @param {{ text?: string, maxChars?: number }} config - 归一化后的 conventions 配置
 * @returns {string} 注入文本；空字符串表示不注入
 */
export function buildConventionsText(config = {}) {
  const custom = typeof config.text === 'string' ? config.text.trim() : ''
  const source = custom !== '' ? custom : DEFAULT_CONVENTIONS
  const maxChars = Number.isInteger(config.maxChars) && config.maxChars > 0 ? config.maxChars : 6000
  if (source.length <= maxChars) return source
  return `${source.slice(0, maxChars)}${TRUNCATED_MARK}`
}
