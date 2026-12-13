# reapply-prompt-inject-keywords.ps1
#
# 给 dsh-prompt-inject 打「关键词条件触发」补丁 —— 幂等，可重复跑。
#
# 为什么需要它：这是对第三方包的本地改动，npm 一升级整包覆盖，补丁全没了。
# 每次升级完 dsh-prompt-inject，跑一遍这个脚本就能恢复。
#
# 补丁三处：
#   ① groupConfig.js    —— normalizeGroups 保留 keywords 字段（否则写进 rules.json 会被规整掉）
#   ② groupResolver.js  —— 新增 resolveSlotWithKeywords()，按本轮用户文本过滤
#   ③ sessionInjector.js —— import 新函数 + 在 agent/pre-step 里取最后一条 user 消息传进去
#
# 只作用于 user.prefix / user.suffix：system 段在「组装 system → agent/pre-step」里更早求值，
# 拿不到当轮用户消息，这在官方 agent loop 顺序上做不到。
#
# 用法：
#   pwsh -File reapply-prompt-inject-keywords.ps1
#   pwsh -File reapply-prompt-inject-keywords.ps1 -Dir "C:\path\to\dsh-prompt-inject"

param(
  [string]$Dir = ""
)

$ErrorActionPreference = 'Stop'

if (-not $Dir) {
  # 没给就试着从当前 profile 的 node_modules 里找一遍
  $dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
  foreach ($prof in @('desktop', 'web', 'cli')) {
    $guess = Join-Path $dshHome "profiles\$prof\node_modules\@xuezuoys\dsh-prompt-inject"
    if (Test-Path $guess) { $Dir = (Get-Item $guess).Target; if (-not $Dir) { $Dir = $guess }; break }
  }
}
if (-not $Dir) {
  Write-Host "用法：pwsh -File reapply-prompt-inject-keywords.ps1 -Dir <dsh-prompt-inject 目录>" -ForegroundColor Yellow
  Write-Host "例：  pwsh -File .\reapply-prompt-inject-keywords.ps1 -Dir .\node_modules\@xuezuoys\dsh-prompt-inject" -ForegroundColor DarkGray
  exit 1
}

$lib = Join-Path $Dir 'lib'
if (-not (Test-Path $lib)) { Write-Host "找不到 $lib" -ForegroundColor Red; exit 1 }

$utf8 = New-Object System.Text.UTF8Encoding($false)
function Read-Text($p) { [System.IO.File]::ReadAllText($p, [System.Text.Encoding]::UTF8) }
function Write-Text($p, $t) { [System.IO.File]::WriteAllText($p, $t, $utf8) }

$report = @()

# ---------- ① groupConfig.js：保留 keywords ----------
$p = Join-Path $lib 'groupConfig.js'
$t = Read-Text $p
if ($t -match 'keywords,') {
  $report += "① groupConfig.js 已打过"
} elseif ($t -match '(?s)const models = source\.models.*?result\.push\(\{\s*id,\s*name:[^\n]*\n\s*enabled: source\.enabled !== false,') {
  $inject = @'
    const models = source.models !== null && typeof source.models === 'object' && !Array.isArray(source.models) ? source.models : {}
    // keywords 是本机补丁加的条件触发字段（重新应用见 reapply-prompt-inject-keywords.ps1）。
    const keywords = Array.isArray(source.keywords)
      ? source.keywords.filter((key) => typeof key === 'string' && key !== '')
      : []
    result.push({
      id,
      name: typeof source.name === 'string' ? source.name : `组 ${index + 1}`,
      enabled: source.enabled !== false,
      keywords,
'@
  $t2 = [regex]::Replace($t, '(?s)    const models = source\.models[^\n]*\n    result\.push\(\{\s*\n      id,\s*\n      name:[^\n]*\n      enabled: source\.enabled !== false,', $inject.TrimEnd())
  if ($t2 -eq $t) { $report += "① groupConfig.js 替换点没匹配上（上游改了？手动看）" }
  else { Write-Text $p $t2; $report += "① groupConfig.js 已打补丁" }
} else {
  $report += "① groupConfig.js 结构变了，跳过（手动核对）"
}

# ---------- ② groupResolver.js：追加新函数 ----------
$p = Join-Path $lib 'groupResolver.js'
$t = Read-Text $p
if ($t -match 'resolveSlotWithKeywords') {
  $report += "② groupResolver.js 已打过"
} else {
  $append = @'

/**
 * 本机补丁：带关键词条件的 resolve，只用于 `user.prefix` / `user.suffix`。
 *
 * 官方 agent loop 顺序是「组装 system → agent/pre-step → agent/request」，
 * system 段在用户消息进入处理流程之前就求值完毕，拿不到本轮说了什么；
 * 只有 pre-step 里的前后缀注入看得到消息。
 *
 * 组的 keywords 为空时无条件生效（与上游一致）；配了则只在本轮用户文本
 * 「小写包含」任一关键词时才注入。中英文通用，不分词。
 */
export function resolveSlotWithKeywords(groups, slotKey, modelKey, userText) {
  if (!INJECT_POINTS.some((point) => point.key === slotKey)) return ''
  if (!Array.isArray(groups)) return ''
  const haystack = String(userText ?? '').toLowerCase()
  const parts = []
  for (const group of groups) {
    if (!groupApplies(group, modelKey)) continue
    const keywords = Array.isArray(group?.keywords) ? group.keywords : []
    if (keywords.length > 0) {
      const hit = keywords.some((key) => typeof key === 'string' && key !== '' && haystack.includes(key.toLowerCase()))
      if (!hit) continue
    }
    const block = group?.positions?.[slotKey]
    if (!positionParticipates(block)) continue
    parts.push(block.text)
  }
  return parts.join('\n\n')
}
'@
  Write-Text $p ($t.TrimEnd() + $append)
  $report += "② groupResolver.js 已追加 resolveSlotWithKeywords"
}

# ---------- ③ sessionInjector.js：import + 调用 ----------
$p = Join-Path $lib 'sessionInjector.js'
$t = Read-Text $p
$changed = $false

if ($t -notmatch 'resolveSlotWithKeywords') {
  $t = $t -replace "import \{ resolveSlot \} from './groupResolver\.js'", "import { resolveSlot, resolveSlotWithKeywords } from './groupResolver.js'"
  $changed = $true
}

if ($t -match "resolveSlot\(groups, 'user\.prefix', modelKey\)") {
  $call = @'
    // 本机补丁：前后缀支持组级 keywords 条件触发（见 reapply-prompt-inject-keywords.ps1）。
    const latestUserText = (() => {
      const list = decision.messages
      if (!Array.isArray(list)) return ''
      for (let i = list.length - 1; i >= 0; i -= 1) {
        const item = list[i]
        if (item && item.source && item.source.kind === 'user') return textOf(item)
      }
      return ''
    })()
    const prefix = renderTemplate(resolveSlotWithKeywords(groups, 'user.prefix', modelKey, latestUserText), values)
    const suffix = renderTemplate(resolveSlotWithKeywords(groups, 'user.suffix', modelKey, latestUserText), values)
'@
  $t = [regex]::Replace($t, "(?m)^\s*const prefix = renderTemplate\(resolveSlot\(groups, 'user\.prefix', modelKey\), values\)\r?\n\s*const suffix = renderTemplate\(resolveSlot\(groups, 'user\.suffix', modelKey\), values\)", $call.TrimEnd())
  $changed = $true
}

if ($changed) { Write-Text $p $t; $report += "③ sessionInjector.js 已打补丁" }
else { $report += "③ sessionInjector.js 已打过" }

# ---------- 语法校验 ----------
$bad = @()
foreach ($n in @('groupConfig.js', 'groupResolver.js', 'sessionInjector.js')) {
  $f = Join-Path $lib $n
  $out = & node --check $f 2>&1
  if ($LASTEXITCODE -ne 0) { $bad += "$n : $out" }
}

Write-Host ""
$report | ForEach-Object { Write-Host "  $_" }
if ($bad.Count -gt 0) {
  Write-Host ""
  Write-Host "语法检查失败：" -ForegroundColor Red
  $bad | ForEach-Object { Write-Host "  $_" -ForegroundColor Red }
  exit 1
}
Write-Host ""
Write-Host "三个文件语法通过。" -ForegroundColor Green
Write-Host "生效需要重启 DSH；rules.json 里带 keywords 的组会按本轮用户消息决定是否注入。" -ForegroundColor DarkGray
