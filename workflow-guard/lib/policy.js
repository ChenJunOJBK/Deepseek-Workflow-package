// 命令与工具调用的确定性判定：不依赖提示词，纯函数，便于单测。
// 设计原则：宁可少拦，不可误拦；每条规则都有 id，便于日志与文档对照。

/** 默认拒绝规则：灾难性、不可逆，且几乎总是误操作。 */
export const DEFAULT_DENY = [
  {
    id: 'rm-rf-root',
    pattern: String.raw`\brm\s+(?:-[A-Za-z]+\s+)*-[A-Za-z]*(?:rf|fr)[A-Za-z]*\s+(?:--[\w-]+\s+)*(?:\/(?:\s|$|\*)|~(?:\s|$)|(?:\$HOME|\$\{HOME\})(?:\s|$)|[A-Za-z]:[\\/](?:\s|$|\*))`,
    reason: {
      zh: '递归强删根目录/家目录/盘符根，几乎必然造成不可恢复的数据丢失',
      en: 'Recursive force-delete of a filesystem root, home directory or drive root',
    },
  },
  {
    id: 'powershell-remove-root',
    pattern: String.raw`\bRemove-Item\b[^\n]*-Recurse\b[^\n]*(?:[A-Za-z]:[\\/](?:\s|\*|$)|~[\\/]?(?:\s|$)|(?:\/)(?:\s|\*|$))`,
    reason: {
      zh: 'PowerShell 递归删除根目录/家目录/盘符根',
      en: 'PowerShell recursive delete of a filesystem root, home directory or drive root',
    },
  },
  {
    id: 'cmd-rmdir-root',
    pattern: String.raw`\b(?:rd|rmdir)\s+(?:\/[a-zA-Z]\s+)*[a-zA-Z]:[\\/]?(?:\s|$|\*)`,
    reason: { zh: 'cmd 递归删除盘符根目录', en: 'cmd recursive delete of a drive root' },
  },
  {
    id: 'format-drive',
    pattern: String.raw`\bformat(?:\.com)?\s+[A-Za-z]:`,
    reason: { zh: '格式化磁盘', en: 'Formats a drive' },
  },
  {
    id: 'mkfs',
    pattern: String.raw`\bmkfs(?:\.\w+)?\s`,
    reason: { zh: '创建文件系统会清空目标设备', en: 'Creating a filesystem wipes the target device' },
  },
  {
    id: 'dd-device',
    pattern: String.raw`\bdd\b[^\n]*of=\\\\?\.?PhysicalDrive|\bdd\b[^\n]*of=\/dev\/[sh]d[a-z]`,
    reason: { zh: '直接写裸磁盘设备，会破坏分区与数据', en: 'Writes a raw disk device directly' },
  },
  {
    id: 'bcdedit',
    pattern: String.raw`\bbcdedit(?:\.exe)?\b`,
    reason: { zh: '改动引导配置可能导致系统无法启动', en: 'Editing boot configuration can make the system unbootable' },
  },
  {
    id: 'cipher-wipe',
    pattern: String.raw`\bcipher(?:\.exe)?\s+\/w`,
    reason: { zh: '擦除磁盘空闲区，数据无法恢复', en: 'Wipes free disk space; data cannot be recovered' },
  },
  {
    id: 'fork-bomb',
    pattern: String.raw`:\(\)\s*\{\s*:\|:&\s*\}\s*;\s*:`,
    reason: { zh: 'fork 炸弹会耗尽进程表', en: 'Fork bomb exhausts the process table' },
  },
  {
    id: 'chmod-root',
    pattern: String.raw`\bchmod\s+-R\s+777\s+\/(?:\s|$)`,
    reason: { zh: '把根目录权限改为全局可写', en: 'Makes the filesystem root world-writable' },
  },
]

/** 默认询问规则：可逆但有代价，交给用户当场拍板。 */
export const DEFAULT_ASK = [
  {
    id: 'git-push-force',
    pattern: String.raw`\bgit\s+push\b[^\n]*(?:\s--force(?![\w-])|\s-f(?![\w-]))`,
    reason: {
      zh: '强推会改写远端历史（--force-with-lease 不在此列）',
      en: 'Force-push rewrites remote history (--force-with-lease is exempt)',
    },
  },
  {
    id: 'git-reset-hard',
    pattern: String.raw`\bgit\s+reset\s+--hard\b`,
    reason: { zh: '硬重置会丢弃未提交改动', en: 'Hard reset discards uncommitted changes' },
  },
  {
    id: 'git-clean',
    pattern: String.raw`\bgit\s+clean\s+-[A-Za-z]*[fdx]`,
    reason: { zh: 'git clean 会删除未跟踪文件', en: 'git clean deletes untracked files' },
  },
  {
    id: 'git-branch-delete',
    pattern: String.raw`\bgit\s+branch\s+-D\b`,
    reason: { zh: '强制删除本地分支', en: 'Force-deletes a local branch' },
  },
  {
    id: 'package-publish',
    pattern: String.raw`\b(?:npm|pnpm|yarn|bun)\s+publish\b`,
    reason: { zh: '发布会把包推到 registry，难以撤回', en: 'Publishing pushes a package to the registry and is hard to undo' },
  },
  {
    id: 'sql-destructive',
    pattern: String.raw`\b(?:drop|truncate)\s+(?:table|database|schema)\b`,
    reason: { zh: '删表/删库/清空表', en: 'Drops or truncates a table, schema or database' },
  },
  {
    id: 'power-state',
    pattern: String.raw`\bshutdown\b|\breboot\b|\bRestart-Computer\b|\bStop-Computer\b`,
    reason: { zh: '重启或关机', en: 'Reboots or shuts down the machine' },
  },
  {
    id: 'diskpart',
    pattern: String.raw`\bdiskpart(?:\.exe)?\b`,
    reason: { zh: 'diskpart 的后续交互可能清空磁盘', en: 'A diskpart session can wipe a disk' },
  },
  {
    id: 'global-install',
    pattern: String.raw`\b(?:npm|pnpm|yarn)\s+(?:install|i|add)\s+(?:-g|--global)\b`,
    reason: { zh: '全局安装会改动共享环境', en: 'Global install mutates the shared environment' },
  },
]

/** 视为 shell 执行工具的常见名字。 */
const SHELL_TOOL_NAMES = new Set(['pwsh', 'bash', 'shell', 'terminal', 'ops_bash', 'bash_local', 'pwsh_persistent'])

/** 视为文件编辑工具的常见名字。 */
const EDIT_TOOL_NAMES = new Set([
  'edit', 'write', 'apply_patch', 'str_replace_editor', 'create_file', 'multi_edit',
  'ops_write_file', 'ops_edit_file', 'ops_replace', 'ops_write', 'ops_edit',
])

/** 从工具参数里取出 shell 命令文本；只认 command，script_path 无法在调用时读到内容。 */
export function extractCommand(exec) {
  const args = exec?.arguments
  if (args === null || typeof args !== 'object') return null
  const command = args.command
  if (typeof command !== 'string' || command.trim() === '') return null
  return command
}

/** 判断一次调用是不是 shell 工具；名字与参数形状都算证据，避免工具名漂移直接失效。 */
export function isShellTool(name, args) {
  if (typeof name === 'string' && SHELL_TOOL_NAMES.has(name)) return true
  if (typeof name === 'string' && /(?:^|_)(?:bash|shell|pwsh|terminal)$/.test(name)) return true
  return Boolean(args) && typeof args === 'object' && typeof args.command === 'string' && !('file_path' in args) && !('content' in args)
}

/** 判断一次调用是不是文件编辑工具。 */
export function isEditTool(name, args) {
  if (typeof name === 'string' && EDIT_TOOL_NAMES.has(name)) return true
  if (typeof name === 'string' && /(?:^|_)(?:write|edit|replace)$/.test(name)) return true
  if (args === null || typeof args !== 'object') return false
  const hasPath = ['file_path', 'filePath', 'path'].some(key => typeof args[key] === 'string')
  const hasBody = ['content', 'old_string', 'new_string', 'patch', 'text'].some(key => typeof args[key] === 'string')
  return hasPath && hasBody
}

/** 从编辑工具参数里取出文件路径。 */
export function extractFilePath(args) {
  if (args === null || typeof args !== 'object') return null
  for (const key of ['file_path', 'filePath', 'path', 'notebook_path']) {
    if (typeof args[key] === 'string' && args[key].trim() !== '') return args[key]
  }
  return null
}

/** 是否为“跑测试”的命令，用于把测试通过视为验证完成。 */
export function isTestCommand(command) {
  if (typeof command !== 'string') return false
  return /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|\bnode\s+--test\b|\b(?:vitest|jest|pytest|mocha|ava)\b|\bgo\s+test\b|\bcargo\s+test\b|\bmvn\s+test\b|\bdotnet\s+test\b/.test(command)
}

/** 把配置里的规则编译成正则；非法正则只告警并丢弃，不让插件整体失效。 */
export function compileRules(rules, warn = () => {}) {
  const compile = (list, kind) => {
    const out = []
    for (const rule of Array.isArray(list) ? list : []) {
      if (!rule || typeof rule !== 'object' || typeof rule.pattern !== 'string') continue
      try {
        out.push({
          id: typeof rule.id === 'string' && rule.id !== '' ? rule.id : `${kind}-${out.length + 1}`,
          regex: new RegExp(rule.pattern, 'i'),
          reason: normalizeReason(rule.reason),
        })
      } catch (error) {
        warn(`workflow-guard: 规则 ${String(rule.id)} 的正则无效，已忽略：${String(error)}`)
      }
    }
    return out
  }
  return {
    deny: compile(rules?.deny, 'deny'),
    ask: compile(rules?.ask, 'ask'),
  }
}

function normalizeReason(reason) {
  if (typeof reason === 'string') return { zh: reason, en: reason }
  const zh = typeof reason?.zh === 'string' && reason.zh !== '' ? reason.zh : '命中护栏规则'
  const en = typeof reason?.en === 'string' && reason.en !== '' ? reason.en : 'Matched a guard rule'
  return { zh, en }
}

/** 判定一条 shell 命令：返回命中的拒绝/询问规则，未命中返回 null。 */
export function judgeCommand(command, compiled) {
  if (typeof command !== 'string' || command.trim() === '') return null
  for (const rule of compiled?.deny ?? []) {
    if (rule.regex.test(command)) return { kind: 'deny', ruleId: rule.id, reason: rule.reason }
  }
  for (const rule of compiled?.ask ?? []) {
    if (rule.regex.test(command)) return { kind: 'ask', ruleId: rule.id, reason: rule.reason }
  }
  return null
}

/** 路径是否落在排障目录（构建产物、依赖、临时目录）里；这些目录的编辑不做快检。 */
export function isExcludedPath(filePath, excludeGlobs = []) {
  const normalized = String(filePath).replace(/\\/g, '/').toLowerCase()
  for (const glob of excludeGlobs) {
    if (typeof glob !== 'string') continue
    const segment = glob.replace(/^\*\*\//, '').replace(/\/\*\*$/, '').toLowerCase()
    if (segment !== '' && normalized.includes(segment)) return true
  }
  return false
}
