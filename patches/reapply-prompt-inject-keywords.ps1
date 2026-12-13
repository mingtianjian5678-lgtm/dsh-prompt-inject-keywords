# reapply-prompt-inject-keywords.ps1
#
# 给 dsh-prompt-inject 打「关键词条件触发」补丁 —— 幂等，可重复跑。
#
# 为什么需要它：这是对第三方包的本地改动，npm 一升级整包覆盖，补丁全没了。
# 每次升级完 dsh-prompt-inject，跑一遍这个脚本就能恢复。
#
# 补丁五处（缺任何一处，功能都会静默退化）：
#   ① groupConfig.js     —— normalizeGroups 保留 keywords（读盘时不被规整掉）
#   ② configValidation.js —— validateGroups 保留 keywords + 校验
#                            **这处最容易漏**：用上游设置页保存一次，走的就是这个函数，
#                            它也白名单重建，漏了就等于「保存一次，条件触发变无条件」
#   ③ groupResolver.js   —— 新增 resolveSlotWithKeywords()，按本轮用户文本过滤
#   ④ sessionInjector.js —— import 新函数 + 在 agent/pre-step 里取最后一条 user 消息传进去
#   ⑤ client.js          —— sanitizeGroups 保留 keywords
#                            **这处最隐蔽**：官方设置页读数据先过 sanitizeGroups，它重建时不带
#                            keywords，保存时自然也不发出去 —— 服务端 validateGroups 再完整也救不回来。
#
# 只作用于 user.prefix / user.suffix：system 段在「组装 system → agent/pre-step」里
# 更早求值，拿不到当轮用户消息，这在官方 agent loop 顺序上做不到。
#
# 安全策略（本版新增）：
#   · 动手前把要改的文件原样备份到 <包目录>\_orig-<时间戳>\
#   · 所有替换先在内存里做完，逐个校验，**全部成功才落盘**（不留半套修改）
#   · 已打过的文件跳过，不重复叠加
#   · 有任何一处结构失配 → 报出来，一个文件都不写
#
# 用法：
#   pwsh -File reapply-prompt-inject-keywords.ps1
#   pwsh -File reapply-prompt-inject-keywords.ps1 -Dir "C:\path\to\dsh-prompt-inject"

param(
  [string]$Dir = "",
  # 只检查五处补丁的状态，不改任何文件。上游升级后先用这个看现状。
  [switch]$Check,
  # 列出可用的 _orig-* 备份，不动文件。
  [switch]$Status,
  # 从最新的 _orig-* 备份还原被补丁改过的文件。
  [switch]$Restore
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

# ---------- 只读模式：-Check / -Status ----------
# 这三种模式都不写文件，可以随时安全地跑。
$allFiles = @('groupConfig.js', 'configValidation.js', 'groupResolver.js', 'sessionInjector.js', 'client.js')

if ($Status -or $Check) {
  if ($Check) {
    Write-Host ""
    Write-Host "补丁状态（$Dir）" -ForegroundColor Cyan
    $marks = @{
      'groupConfig.js'      = 'keywords,'
      'configValidation.js' = 'validateKeywords'
      'groupResolver.js'    = 'resolveSlotWithKeywords'
      'sessionInjector.js'  = 'resolveSlotWithKeywords'
      'client.js'           = 'const sourceKeywords = Array.isArray'
    }
    $done = 0
    foreach ($name in $allFiles) {
      $path = Join-Path $lib $name
      if (-not (Test-Path $path)) {
        Write-Host ("  {0,-22} 缺文件" -f $name) -ForegroundColor Red
        continue
      }
      $text = [System.IO.File]::ReadAllText($path, [System.Text.Encoding]::UTF8)
      $ok = $text -match [regex]::Escape($marks[$name])
      if ($ok) { $done += 1 }
      Write-Host ("  {0,-22} {1}" -f $name, $(if ($ok) { '已打补丁' } else { '未打补丁' })) -ForegroundColor $(if ($ok) { 'Green' } else { 'Yellow' })
    }
    Write-Host ""
    Write-Host ("{0} / {1} 处已就位。" -f $done, $allFiles.Count) -ForegroundColor $(if ($done -eq $allFiles.Count) { 'Green' } else { 'Yellow' })
    if ($done -lt $allFiles.Count) {
      Write-Host "补全：pwsh -File $($MyInvocation.MyCommand.Name) -Dir `"$Dir`"" -ForegroundColor DarkGray
    }
  }

  $backups = @(Get-ChildItem $Dir -Directory -Filter '_orig-*' -ErrorAction SilentlyContinue | Sort-Object Name -Descending)
  Write-Host ""
  if ($backups.Count -eq 0) {
    Write-Host "没有备份目录（从未打过补丁，或备份被手动清掉了）。" -ForegroundColor DarkGray
  } else {
    Write-Host "可用备份（新 → 旧）：" -ForegroundColor Cyan
    foreach ($b in $backups) {
      $files = @(Get-ChildItem $b.FullName -File | Select-Object -ExpandProperty Name)
      Write-Host ("  {0}  [{1} 个文件] {2}" -f $b.Name, $files.Count, ($files -join ', ')) -ForegroundColor DarkGray
    }
    Write-Host ""
    Write-Host "还原最新一份：pwsh -File $($MyInvocation.MyCommand.Name) -Dir `"$Dir`" -Restore" -ForegroundColor DarkGray
  }
  exit 0
}

# ---------- 还原：-Restore ----------
if ($Restore) {
  $backups = @(Get-ChildItem $Dir -Directory -Filter '_orig-*' -ErrorAction SilentlyContinue | Sort-Object Name -Descending)
  if ($backups.Count -eq 0) {
    Write-Host "没有可用的 _orig-* 备份，无从还原。" -ForegroundColor Red
    exit 1
  }
  $latest = $backups[0]
  $files = @(Get-ChildItem $latest.FullName -File)
  if ($files.Count -eq 0) {
    Write-Host "备份目录是空的：$($latest.FullName)" -ForegroundColor Red
    exit 1
  }

  # 备份可能不全（早期版本只备份了三个文件）。不全时说清楚，别让人以为还原干净了。
  $missing = @($allFiles | Where-Object { $files.Name -notcontains $_ })
  if ($missing.Count -gt 0) {
    Write-Host ""
    Write-Host "注意：$($latest.Name) 只含 $($files.Count) 个文件，缺 $($missing.Count) 个：" -ForegroundColor Yellow
    Write-Host ("  {0}" -f ($missing -join ', ')) -ForegroundColor Yellow
    Write-Host "还原后这些文件仍带着补丁（它们没有可还原的原始副本）。" -ForegroundColor Yellow
  }

  Write-Host ""
  Write-Host "从 $($latest.Name) 还原：$($files.Count) 个文件" -ForegroundColor Cyan
  foreach ($f in $files) {
    $target = Join-Path $lib $f.Name
    [System.IO.File]::WriteAllText($target, [System.IO.File]::ReadAllText($f.FullName, [System.Text.Encoding]::UTF8), (New-Object System.Text.UTF8Encoding($false)))
    Write-Host ("  已还原 {0}" -f $f.Name) -ForegroundColor Green
  }
  Write-Host ""
  Write-Host "还原完成。需要重启 DSH 生效；想重新打补丁就再跑一次本脚本（不带 -Restore）。" -ForegroundColor Yellow

  # 备份不全时返回非零：让调用方（install.ps1 -Uninstall 等）知道「这不是干净的还原」。
  # 早期版本这里照样 exit 0，于是整条链都报成功，而实际还有两处补丁留在文件里。
  if ($missing.Count -gt 0) {
    Write-Host ""
    Write-Host "这次还原是不完整的：$($missing.Count) 个文件没有原始副本，仍带着补丁。" -ForegroundColor Red
    Write-Host "彻底恢复的办法：重装一次上游包，再决定要不要重新打补丁。" -ForegroundColor Yellow
    Write-Host "  dsh plugin install @xuezuoys/dsh-prompt-inject@0.3.3" -ForegroundColor DarkGray
    exit 2
  }
  exit 0
}

$utf8 = New-Object System.Text.UTF8Encoding($false)
function Read-Text($p) { [System.IO.File]::ReadAllText($p, [System.Text.Encoding]::UTF8) }
function Write-Text($p, $t) { [System.IO.File]::WriteAllText($p, $t, $utf8) }

# ---------- 先记下上游版本，方便判断补丁是针对哪版的 ----------
$pkgPath = Join-Path $Dir 'package.json'
$upstreamVersion = if (Test-Path $pkgPath) { (Read-Text $pkgPath | ConvertFrom-Json).version } else { '未知' }

$targets = @('groupConfig.js', 'configValidation.js', 'groupResolver.js', 'sessionInjector.js', 'client.js')
$originals = @{}
$patched = @{}
$actions = @()
$failures = @()

foreach ($name in $targets) {
  $path = Join-Path $lib $name
  if (-not (Test-Path $path)) { $failures += "缺少文件 $name"; continue }
  $originals[$name] = Read-Text $path
  $patched[$name] = $originals[$name]
}

if ($failures.Count -gt 0) {
  Write-Host "上游结构与预期不符：" -ForegroundColor Red
  $failures | ForEach-Object { Write-Host "  $_" -ForegroundColor Red }
  Write-Host "（一个文件都没动）" -ForegroundColor DarkGray
  exit 1
}

# ---------- ① groupConfig.js：normalizeGroups 保留 keywords ----------
if ($patched['groupConfig.js'] -match 'keywords,') {
  $actions += "① groupConfig.js  已打过，跳过"
} else {
  $pattern = '(?s)    const models = source\.models[^\n]*\n    result\.push\(\{\s*\n      id,\s*\n      name:[^\n]*\n      enabled: source\.enabled !== false,'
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
  $next = [regex]::Replace($patched['groupConfig.js'], $pattern, $inject.TrimEnd())
  if ($next -eq $patched['groupConfig.js']) { $failures += "① groupConfig.js 替换点没匹配上" }
  else { $patched['groupConfig.js'] = $next; $actions += "① groupConfig.js  已打补丁" }
}

# ---------- ② configValidation.js：validateGroups 保留 keywords + 校验 ----------
# 判定要分两处独立看：函数在不在、组对象里有没有 keywords 字段。
# 只看函数名会漏 —— 字段被单独删掉时（或上游改结构只丢了那一行）会误报「已打过」。
$cvHasFn = $patched['configValidation.js'] -match 'function validateKeywords'
$cvHasField = $patched['configValidation.js'] -match '(?m)^\s+keywords,\s*$'
if ($cvHasFn -and $cvHasField) {
  $actions += "② configValidation.js 已打过，跳过"
} else {
  $cv = $patched['configValidation.js']
  $okCv = $true

  # 2a. 加两个上限常量
  if ($cv -notmatch 'MAX_KEYWORDS') {
    if ($cv -match 'export const MAX_GROUP_NAME_LENGTH') {
      $cv = [regex]::Replace($cv, '(export const MAX_GROUP_NAME_LENGTH[^\n]*\n)', @'
$1
/** 本机补丁：单组关键词的数量上限，防止误传超大数组。 */
export const MAX_KEYWORDS = 50

/** 本机补丁：单个关键词的长度上限。 */
export const MAX_KEYWORD_LENGTH = 64
'@)
    } else { $okCv = $false; $failures += "② configValidation.js 找不到 MAX_GROUP_NAME_LENGTH" }
  }

  # 2b. 插入 validateKeywords 函数（只在缺的时候）
  if (-not $cvHasFn) {
    if ($cv -match 'function validateModels') {
      $cv = [regex]::Replace($cv, 'function validateModels', @'
/**
 * 本机补丁：校验组的关键词列表。
 *
 * 策略与 positions 一致——宽容：非数组当没配、非字符串元素丢掉、超长截断、超出数量上限截断，
 * 都不让保存失败。理由：客户端与服务端版本可能短暂错位，因为一个用不上的字段让用户
 * 「保存失败」是最糟的结果。
 */
function validateKeywords(value, path, issues, dropped) {
  if (!Array.isArray(value)) return []
  const out = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (trimmed === '') continue
    const clipped = trimmed.length > MAX_KEYWORD_LENGTH ? trimmed.slice(0, MAX_KEYWORD_LENGTH) : trimmed
    if (out.includes(clipped)) continue
    out.push(clipped)
    if (out.length >= MAX_KEYWORDS) break
  }
  return out
}

function validateModels
'@, 1)
    } else { $okCv = $false; $failures += "② configValidation.js 找不到 validateModels" }
  }

  # 2c. 组对象里带上 keywords —— 调用行和字段行分别判断
  #     只删了字段行、调用行还在的情况（手工改过、或上游改结构）必须能识别，
  #     否则会重复声明 const keywords，直接语法错。
  if (-not $cvHasField) {
    if ($cv -notmatch 'const keywords = validateKeywords\(') {
      if ($cv -match 'const positions = validatePositions') {
        # 注意末尾的 `n：pattern 把 validatePositions 那行的换行一起吃掉了，
        # 注入内容必须自己把它带回来，否则会和下一行 if (...) return null 拼成一行。
        $kwLine = @'
$1  const keywords = validateKeywords(value.keywords, `${path}.keywords`, issues, dropped)
'@ + "`n"
        $cv = [regex]::Replace($cv, '(?s)(const positions = validatePositions\([^\n]*\n)', $kwLine, 1)
      } else { $okCv = $false; $failures += "② configValidation.js 找不到 validatePositions 调用" }
    }
    if ($cv -match '(?s)    enabled: value\.enabled === true,\n    models,') {
      $cv = [regex]::Replace($cv, '(?s)(    enabled: value\.enabled === true,\n)(    models,)', "`$1    keywords,`n`$2", 1)
    } else { $okCv = $false; $failures += "② configValidation.js 找不到模型字段那个位置" }
    if ($cv -notmatch '(?m)^\s+keywords,\s*$') { $okCv = $false; $failures += "② configValidation.js 加了 keywords 字段但没落到位" }
  }

  if ($okCv) { $patched['configValidation.js'] = $cv; $actions += "② configValidation.js 已打补丁" }
}

# ---------- ③ groupResolver.js：追加 resolveSlotWithKeywords ----------
# 判定要连匹配逻辑一起看：只查函数名的话，早期版本的「纯 includes」会一直留着，
# 全角英文、install/reinstall 这类边界问题就不会消失。
if (($patched['groupResolver.js'] -match 'resolveSlotWithKeywords') -and ($patched['groupResolver.js'] -match 'keywordMatches')) {
  $actions += "③ groupResolver.js 已打过，跳过"
} else {
  $gr = $patched['groupResolver.js']
  # 早期版本只有 resolveSlotWithKeywords、没有 keywordMatches —— 先摘掉旧实现再追加新的
  if ($gr -match 'export function resolveSlotWithKeywords') {
    $gr = [regex]::Replace($gr, '(?s)\r?\n/\*\*\r?\n \* 本机补丁：带关键词条件的 resolve.*(\r?\n)+(\s*)$', "`n")
    if ($gr -notmatch 'export function resolveSlotWithKeywords') {
      $actions += "③ groupResolver.js 旧实现已摘除，准备重装"
    }
  }
  $append = @'

/**
 * 本机补丁：匹配前的归一。
 *
 * NFKC：全角英文（ｉｎｓｔａｌｌ）与半角（install）折成同一个，
 * 否则按输入法习惯打出来的全角词永远匹配不上。
 */
function normalizeForMatch(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase()
}

/**
 * 本机补丁：单个关键词是否命中。
 *
 * 纯 ASCII 词要求词边界，避免 install 命中 reinstall；
 * 中文（及其他非 ASCII）仍走子串包含 —— 中文没有词边界。
 */
function keywordMatches(haystack, keyword) {
  const needle = normalizeForMatch(keyword)
  if (!needle) return false
  if (/^[a-z0-9][a-z0-9 _-]*$/.test(needle)) {
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp('(^|[^a-z0-9])' + escaped + '([^a-z0-9]|$)').test(haystack)
  }
  return haystack.includes(needle)
}

/**
 * 本机补丁：带关键词条件的 resolve，只用于 user.prefix / user.suffix。
 *
 * 官方 agent loop 顺序是「组装 system → agent/pre-step → agent/request」，
 * system 段在用户消息进入处理流程之前就求值完毕，拿不到本轮说了什么；
 * 只有 pre-step 里的前后缀注入看得到消息。
 *
 * 组的 keywords 为空时无条件生效（与上游一致）；配了则只在本轮用户文本
 * 命中任一关键词时才注入。
 */
export function resolveSlotWithKeywords(groups, slotKey, modelKey, userText) {
  if (!INJECT_POINTS.some((point) => point.key === slotKey)) return ''
  if (!Array.isArray(groups)) return ''
  const haystack = normalizeForMatch(userText)
  const parts = []
  for (const group of groups) {
    if (!groupApplies(group, modelKey)) continue
    const keywords = Array.isArray(group?.keywords) ? group.keywords : []
    if (keywords.length > 0) {
      const hit = keywords.some((key) => typeof key === 'string' && keywordMatches(haystack, key))
      if (!hit) continue
    }
    const block = group?.positions?.[slotKey]
    if (!positionParticipates(block)) continue
    parts.push(block.text)
  }
  return parts.join('\n\n')
}
'@
  $patched['groupResolver.js'] = $gr.TrimEnd() + $append
  $actions += "③ groupResolver.js 已追加 resolveSlotWithKeywords（含 NFKC + 词边界）"
}

# ---------- ④ sessionInjector.js：import + 调用 ----------
if ($patched['sessionInjector.js'] -match 'resolveSlotWithKeywords') {
  $actions += "④ sessionInjector.js 已打过，跳过"
} else {
  $si = $patched['sessionInjector.js']
  $okSi = $true

  if ($si -match "import \{ resolveSlot \} from './groupResolver\.js'") {
    $si = $si -replace "import \{ resolveSlot \} from './groupResolver\.js'", "import { resolveSlot, resolveSlotWithKeywords } from './groupResolver.js'"
  } else { $okSi = $false; $failures += "④ sessionInjector.js 找不到 resolveSlot 的 import" }

  if ($si -match "const prefix = renderTemplate\(resolveSlot\(groups, 'user\.prefix', modelKey\), values\)") {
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
    $si = [regex]::Replace($si, "(?m)^\s*const prefix = renderTemplate\(resolveSlot\(groups, 'user\.prefix', modelKey\), values\)\r?\n\s*const suffix = renderTemplate\(resolveSlot\(groups, 'user\.suffix', modelKey\), values\)", $call.TrimEnd())
  } else { $okSi = $false; $failures += "④ sessionInjector.js 找不到 prefix/suffix 那两行" }

  if ($okSi) { $patched['sessionInjector.js'] = $si; $actions += "④ sessionInjector.js 已打补丁" }
}

# ---------- ⑤ client.js：sanitizeGroups 保留 keywords ----------
# 官方设置页读数据先过 sanitizeGroups，它重建组对象时不含 keywords；
# 保存时自然也不会把关键词发出去，服务端 validateGroups 再完整也救不回来。
if ($patched['client.js'] -match 'const sourceKeywords = Array\.isArray') {
  $actions += "⑤ client.js        已打过，跳过"
} else {
  $cl = $patched['client.js']
  $okCl = $true

  # 5a. 在 sourceModels 之后插入 keywords 规整
  if ($cl -notmatch 'const sourceKeywords = Array\.isArray') {
    # 末尾 `n 必须带：pattern 吃掉了换行，不补会和下一行拼起来
    $kwCalc = @'
    const sourceModels = source.models !== null && typeof source.models === 'object' && !Array.isArray(source.models) ? source.models : {}
    // 本机补丁：keywords 是条件触发字段，sanitizeGroups 重建时必须一起带出去。
    // 不加这里，官方设置页读一次再保存，关键词就静默消失了。
    const sourceKeywords = Array.isArray(source.keywords) ? source.keywords : []
    const keywords = []
    for (const item of sourceKeywords) {
      if (typeof item !== 'string') continue
      const trimmed = item.trim()
      if (trimmed === '' || keywords.includes(trimmed)) continue
      keywords.push(trimmed)
      if (keywords.length >= 50) break
    }
'@ + "`n"
    $next = [regex]::Replace($cl, '(?m)^\s*const sourceModels = source\.models[^\n]*\n', $kwCalc, 1)
    if ($next -eq $cl) { $okCl = $false; $failures += "⑤ client.js 找不到 sourceModels 锚点" } else { $cl = $next }
  }

  # 5b. 组对象里带上 keywords（沿用 enabled 那行的缩进）
  if ($cl -notmatch '(?m)^\s+keywords,\s*$') {
    $next = [regex]::Replace($cl, '(?m)^(\s*)(enabled: source\.enabled !== false,)[ \t]*\n', "`$1`$2`n`$1keywords,`n", 1)
    if ($next -eq $cl) { $okCl = $false; $failures += "⑤ client.js 找不到 enabled 锚点" } else { $cl = $next }
  }

  if ($okCl -and $cl -notmatch '(?m)^\s+keywords,\s*$') {
    $okCl = $false
    $failures += "⑤ client.js 加了 keywords 字段但没落到位"
  }

  if ($okCl) { $patched['client.js'] = $cl; $actions += "⑤ client.js        已打补丁" }
}

# ---------- 有任何失配就整体放弃 ----------
if ($failures.Count -gt 0) {  Write-Host "上游结构与预期不符，未写入任何文件：" -ForegroundColor Red
  $failures | ForEach-Object { Write-Host "  $_" -ForegroundColor Red }
  Write-Host ""
  Write-Host "上游版本：$upstreamVersion。补丁是按 0.3.3 的结构写的；结构变了需要人工核对。" -ForegroundColor DarkGray
  exit 1
}

# ---------- 只把真正变了的文件写盘，写前先备份 ----------
$changed = @($targets | Where-Object { $patched[$_] -ne $originals[$_] })

if ($changed.Count -eq 0) {
  Write-Host ""
  $actions | ForEach-Object { Write-Host "  $_" }
  Write-Host ""
  Write-Host "五处补丁都已就位，无需改动（上游版本 $upstreamVersion）。" -ForegroundColor Green
  exit 0
}

# 备份目录：真实创建（早期版本只在文档里说备份、实际没建）
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backupDir = Join-Path $Dir "_orig-$stamp"
New-Item -ItemType Directory -Path $backupDir -Force | Out-Null
foreach ($name in $changed) {
  Write-Text (Join-Path $backupDir $name) $originals[$name]
}

# 统一落盘
foreach ($name in $changed) {
  Write-Text (Join-Path $lib $name) $patched[$name]
}

# ---------- 语法校验；失败就从备份回滚 ----------
$bad = @()
$node = Get-Command node -ErrorAction SilentlyContinue
if ($node) {
  foreach ($name in $changed) {
    if ($name -notmatch '\.js$') { continue }
    $out = & node --check (Join-Path $lib $name) 2>&1
    if ($LASTEXITCODE -ne 0) { $bad += "$name : $out" }
  }
}

Write-Host ""
$actions | ForEach-Object { Write-Host "  $_" }
Write-Host ""
Write-Host "改动的文件：$($changed -join ', ')" -ForegroundColor Cyan
Write-Host "原始备份：$backupDir" -ForegroundColor Cyan

if ($bad.Count -gt 0) {
  Write-Host ""
  Write-Host "语法校验失败，正在从备份回滚…" -ForegroundColor Red
  foreach ($name in $changed) { Write-Text (Join-Path $lib $name) $originals[$name] }
  $bad | ForEach-Object { Write-Host "  $_" -ForegroundColor Red }
  Write-Host "已回滚到原始文件。" -ForegroundColor Yellow
  exit 1
}

Write-Host ""
Write-Host "五处补丁就位，语法通过（上游版本 $upstreamVersion）。" -ForegroundColor Green
Write-Host "生效需要重启 DSH；rules.json 里带 keywords 的组会按本轮用户消息决定是否注入。" -ForegroundColor DarkGray
