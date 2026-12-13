# 规则开关 —— 切换 dsh-prompt-inject 里每条规则的启停
#
# 规则文件：$DSH_HOME/dsh-prompt-inject/rules.json
# 改完下一轮 system prompt 生效（不用重启 DSH）。
#
# 用法：
#   .\dsh-rules.ps1                      列出所有规则和状态
#   .\dsh-rules.ps1 -Off project-first   关掉一条
#   .\dsh-rules.ps1 -On plugin-install   打开一条
#   .\dsh-rules.ps1 -Only project-first  只留这一条，其余全关
#   .\dsh-rules.ps1 -OffAll              全关（规则层清空）
#   .\dsh-rules.ps1 -OnAll               全开
#   .\dsh-rules.ps1 -Why "帮我装个插件"   诊断这句话会命中哪些规则、为什么
#
# -Why 的意义：关键词规则出问题时，原本只能重启 DSH、发一条消息、再凭感觉判断。
# 它不发送任何消息，按与 groupResolver 同一套语义（NFKC 归一 + 英文词边界）静态推演一遍。

param(
  [string]$On,
  [string]$Off,
  [string]$Only,
  [switch]$OnAll,
  [switch]$OffAll,
  [string]$Why,
  # 可选：-Why 时按某个 provider/model 判断模型作用域。不给就跳过并说明「未检查」。
  [string]$Model
)

$ErrorActionPreference = 'Stop'

$dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$file = Join-Path $dshHome 'dsh-prompt-inject\rules.json'

if (-not (Test-Path $file)) {
  Write-Host "规则文件不存在: $file" -ForegroundColor Red
  exit 1
}

function Load-Rules {
  $raw = Get-Content $file -Raw
  return $raw | ConvertFrom-Json
}

function Save-Rules($obj) {
  # revision 递增：插件写入时会比对，外部改完给个新值更稳
  $obj.revision = [int]$obj.revision + 1
  $json = $obj | ConvertTo-Json -Depth 20

  # 原子落盘：先写同目录临时文件，再整份替换。
  # rules.json 是唯一真源，插件/命令行/上游设置页三方都写；
  # 直接覆盖时进程中断会留下半截 JSON，而 File.Move(..., overwrite) 在同一个卷上是原子的。
  $dir = Split-Path $file
  $tmp = Join-Path $dir (".rules.$PID." + [guid]::NewGuid().ToString('N').Substring(0,8) + ".tmp")
  $utf8 = New-Object System.Text.UTF8Encoding($false)
  try {
    [System.IO.File]::WriteAllText($tmp, $json, $utf8)
    [System.IO.File]::Move($tmp, $file, $true)
  } catch {
    if (Test-Path $tmp) { Remove-Item $tmp -Force -ErrorAction SilentlyContinue }
    throw
  }
}

function Show-Rules($obj) {
  # 口径与设置页一致，按【注入点】粒度拆，不是按组：
  #   · 关着的注入点不计入（它不会被注入）
  #   · 配了 keywords 的组里，user.* 属于「命中时才追加」，system.* 仍是无条件常驻
  #     （关键词只对 user.prefix / user.suffix 生效，这点必须体现在数字里）
  $i = 0
  $sumAlways = 0
  $sumCond = 0
  $rows = foreach ($g in $obj.groups) {
    $i++
    $pos = ($g.positions.PSObject.Properties | ForEach-Object { $_.Name }) -join ','
    $groupOn = ($g.enabled -ne $false)
    $kws = @()
    if ($g.PSObject.Properties.Name -contains 'keywords') {
      $kws = @($g.keywords | Where-Object { $_ -is [string] -and $_ -ne '' })
    }
    $hasKw = $kws.Count -gt 0

    $always = 0
    $cond = 0
    foreach ($p in $g.positions.PSObject.Properties) {
      $block = $p.Value
      if ($block.enabled -eq $false) { continue }        # 注入点关着 → 不计
      if (-not $block.text) { continue }
      $len = ([string]$block.text).Length
      $isUserPoint = ($p.Name -eq 'user.prefix') -or ($p.Name -eq 'user.suffix')
      if ($isUserPoint -and $hasKw) { $cond += $len } else { $always += $len }
    }
    if ($groupOn) { $sumAlways += $always; $sumCond += $cond }

    [pscustomobject]@{
      '#'    = $i
      ID     = $g.id
      名称   = $g.name
      状态   = if ($groupOn) { '开' } else { '关' }
      注入点 = $pos
      关键词 = if ($hasKw) { $kws.Count } else { '-' }
      常驻   = if (-not $groupOn) { '-' } elseif ($always) { $always } else { '-' }
      命中时 = if (-not $groupOn) { '-' } elseif ($cond) { $cond } else { '-' }
    }
  }
  $rows | Format-Table -AutoSize | Out-String | Write-Host

  $on = @($obj.groups | Where-Object { $_.enabled -ne $false })
  Write-Host ("开 {0} / 共 {1} 条 · 常驻 {2} 字符（约 {3} token/轮）" -f `
    $on.Count, $obj.groups.Count, $sumAlways, [math]::Round($sumAlways * 1.4, 0)) -ForegroundColor DarkGray
  if ($sumCond -gt 0) {
    Write-Host ("                 · 命中关键词时追加 {0} 字符 · 最大 {1} 字符（约 {2} token）" -f `
      $sumCond, ($sumAlways + $sumCond), [math]::Round(($sumAlways + $sumCond) * 1.4, 0)) -ForegroundColor DarkGray
  }
  Write-Host "文件: $file" -ForegroundColor DarkGray
}

function Find-Group($obj, $id) {
  $g = $obj.groups | Where-Object { $_.id -eq $id } | Select-Object -First 1
  if (-not $g) {
    $avail = ($obj.groups | ForEach-Object { $_.id }) -join ', '
    throw "没有这个规则组: $id（可用: $avail）"
  }
  return $g
}

# ---------- 文件锁 ----------
# rules.json 是唯一真源：本脚本、设置页插件、上游设置页三方都会写。
# 原子写（临时文件 + rename）只保证文件不会写坏，**不防丢更新** ——
# 两方同时「读-改-写」时，后写的会把先写的整份覆盖掉。
# 所以整段读改写要持锁。用 CreateNew 建锁文件（等价 O_EXCL），stale 锁靠超时兜底。

$LockFile = "$file.lock"
$LockTimeoutSec = 3

function Acquire-RulesLock {
  $deadline = (Get-Date).AddSeconds($LockTimeoutSec)
  while ($true) {
    try {
      return [System.IO.File]::Open($LockFile, 'CreateNew', 'ReadWrite', 'None')
    } catch [System.IO.IOException] {
      # 超过 10 秒没动的锁当它 stale，清一次
      if (Test-Path $LockFile) {
        try {
          if (((Get-Date) - (Get-Item $LockFile).LastWriteTime).TotalSeconds -gt 10) {
            Remove-Item $LockFile -Force -ErrorAction Stop
            continue
          }
        } catch { }
      }
      if ((Get-Date) -gt $deadline) {
        throw "rules.json 被占用（等锁超过 $LockTimeoutSec 秒），稍后重试"
      }
      Start-Sleep -Milliseconds 50
    }
  }
}

function Release-RulesLock($handle) {
  if ($handle) { try { $handle.Close() } catch { } }
  try { if (Test-Path $LockFile) { Remove-Item $LockFile -Force -ErrorAction Stop } } catch { }
}

$lock = Acquire-RulesLock
try {

$rules = Load-Rules

# ---------- 关键词匹配：必须与 groupResolver.js 的 keywordMatches 完全一致 ----------
# 诊断工具一旦和真实注入器口径不同，就会在「会不会注入」上给出错误答案 ——
# 那比没有诊断更糟，因为人会拿它判断规则安不安全。
# 这三处（groupResolver.js / 本脚本 / 设置页试句框）跨语言，没法共享代码，
# 只能靠 tests/matcher-parity.test.mjs 保证结果一致。

function Convert-MatchText {
  param([string]$Value)
  if (-not $Value) { return '' }
  # NFKC：全角 ｉｎｓｔａｌｌ 与半角 install 折成同一个
  return $Value.Normalize([System.Text.NormalizationForm]::FormKC).ToLowerInvariant()
}

function Test-KeywordMatch {
  param([string]$Haystack, [string]$Keyword)
  $needle = Convert-MatchText $Keyword
  if (-not $needle) { return $false }
  # 纯 ASCII 词要求词边界：install 不该命中 reinstall / uninstall / installer
  if ($needle -cmatch '^[a-z0-9][a-z0-9 _-]*$') {
    $escaped = [regex]::Escape($needle)
    return [regex]::IsMatch($Haystack, '(^|[^a-z0-9])' + $escaped + '([^a-z0-9]|$)')
  }
  return $Haystack.Contains($needle)
}

# 模型作用域判断。三处都要用（组循环、混合注入点警告），必须同源，
# 否则主结论按模型过滤了、警告却还按全量算，两处说法会打架。
function Test-ModelApplies {
  param($Group, [string]$ModelKey)
  if (-not $ModelKey) { return $true }          # 没给 -Model 就不判
  $all = $false
  $list = @()
  if ($Group.PSObject.Properties.Name -contains 'models' -and $Group.models) {
    $all = ($Group.models.all -eq $true)
    if ($Group.models.PSObject.Properties.Name -contains 'list') { $list = @($Group.models.list) }
  }
  if ($all) { return $true }
  return ($list -contains $ModelKey)
}

# ---------- -Why：静态推演「这句话会触发哪些规则」 ----------
# 不发送任何消息，按与 groupResolver 相同的匹配语义（NFKC + 词边界）跑一遍。
# 注意两件事：
#   · 关键词只作用在 user.* 上，system.* 永远无条件注入 —— 混合注入点要分开算
#   · 模型作用域没有检查（见下面输出的说明）
if ($Why) {
  $text = Convert-MatchText $Why
  Write-Host "诊断：" -NoNewline
  Write-Host $Why -ForegroundColor White
  Write-Host ""

  $injecting = @()
  foreach ($g in $rules.groups) {
    $gid = [string]$g.id
    if ($g.enabled -eq $false) {
      Write-Host ("  [{0}] 关着 -> 不注入" -f $gid) -ForegroundColor DarkGray
      continue
    }

    # 模型作用域：只有给了 -Model 才判
    if (-not (Test-ModelApplies -Group $g -ModelKey $Model)) {
      $mList = @()
      if ($g.PSObject.Properties.Name -contains 'models' -and $g.models -and ($g.models.PSObject.Properties.Name -contains 'list')) {
        $mList = @($g.models.list)
      }
      Write-Host ("  [{0}] 不在模型 {1} 的作用范围内 -> 不注入" -f $gid, $Model) -ForegroundColor DarkGray
      Write-Host ("       该组限定: {1}" -f $gid, $(if ($mList.Count) { $mList -join ', ' } else { '（空列表 = 不适用任何模型）' })) -ForegroundColor DarkGray
      continue
    }

    $kws = @()
    if ($g.PSObject.Properties.Name -contains 'keywords') {
      $kws = @($g.keywords | Where-Object { $_ -is [string] -and $_ -ne '' })
    }
    $hasKw = $kws.Count -gt 0
    $hit = $null
    if ($hasKw) {
      $hit = $kws | Where-Object { Test-KeywordMatch -Haystack $text -Keyword $_ } | Select-Object -First 1
    }

    # 关键词只作用在 user.prefix / user.suffix 上。
    # system.* 是【无条件】每轮都注入的 —— 所以「关键词没命中」不等于「整组不注入」。
    # 早期版本在这里直接 continue，于是混合注入点的组会被误报成「注入 0 字符」，
    # 而后面的警告又说它无条件注入，前后自相矛盾。
    $points = @()
    $chars = 0
    $userBlocked = 0          # 因为关键词没命中而跳过的 user.* 字符数
    foreach ($pt in $g.positions.PSObject.Properties) {
      $b = $pt.Value
      if ($b.enabled -eq $false) { continue }
      if (-not $b.text) { continue }
      $isUserPoint = ($pt.Name -eq 'user.prefix') -or ($pt.Name -eq 'user.suffix')
      if ($isUserPoint -and $hasKw -and -not $hit) {
        $userBlocked += ([string]$b.text).Length
        continue
      }
      $points += $pt.Name
      $chars += ([string]$b.text).Length
    }

    # 关键词没命中：先说清 user.* 被挡了，再说 system.* 还在
    if ($hasKw -and -not $hit) {
      Write-Host ("  [{0}] 关键词未命中：user.* 不注入（{1} 字符不出现）" -f $gid, $userBlocked) -ForegroundColor DarkGray
      Write-Host ("       词表：{0}" -f ($kws -join ' / ')) -ForegroundColor DarkGray
    }
    if ($chars -eq 0) {
      Write-Host ("  [{0}] 命中但所有注入点都关着或为空 -> 实际不注入" -f $gid) -ForegroundColor Yellow
      continue
    }

    $reason = if ($hit) { "命中「$hit」" }
              elseif ($hasKw) { '关键词未命中，但 system.* 仍注入' }
              else { '无条件（没配关键词）' }
    Write-Host ("  [{0}] {1} -> {2} 字符，注入到 {3}" -f $gid, $reason, $chars, ($points -join ', ')) -ForegroundColor Green
    $injecting += [pscustomobject]@{ id = $gid; chars = $chars; hit = $hit; points = $points }
  }

  Write-Host ""
  if ($injecting.Count -eq 0) {
    Write-Host "结论：这句话不会触发任何规则，注入 0 字符。" -ForegroundColor Yellow
  } else {
    $total = [int](($injecting | Measure-Object -Property chars -Sum).Sum)
    $cond = @($injecting | Where-Object { $_.hit }).Count
    $always = $injecting.Count - $cond
    Write-Host ("结论：注入 {0} 组（常驻 {1} + 命中 {2}），合计 {3} 字符，约 {4} token。" -f `
      $injecting.Count, $always, $cond, $total, [math]::Round($total * 1.4)) -ForegroundColor Cyan
  }

  $mixed = @()
  foreach ($g in $rules.groups) {
    if ($g.enabled -eq $false) { continue }
    # 这条警告也要按模型过滤：否则主结论排除了某个组，警告还说它在注入
    if (-not (Test-ModelApplies -Group $g -ModelKey $Model)) { continue }
    $hasKw = ($g.PSObject.Properties.Name -contains 'keywords') -and @($g.keywords | Where-Object { $_ }).Count -gt 0
    if (-not $hasKw) { continue }
    $sys = @()
    foreach ($pt in $g.positions.PSObject.Properties) {
      $b = $pt.Value
      if ($b.enabled -eq $false -or -not $b.text) { continue }
      if ($pt.Name -like 'system.*') { $sys += $pt.Name }
    }
    if ($sys.Count -gt 0) { $mixed += [pscustomobject]@{ id = $g.id; points = $sys } }
  }
  # 模型作用域：本脚本不检查（需要 provider/model 才能判）
  Write-Host ""
  if ($Model) {
    Write-Host "说明：已按模型 $Model 判断作用域（-Model 指定）。" -ForegroundColor DarkGray
  } else {
    Write-Host "说明：以上未检查模型作用域。加 -Model provider/model 可按模型判断。" -ForegroundColor DarkGray
  }

  if ($mixed.Count -gt 0) {
    Write-Host ""
    Write-Host "注意：下面这些组配了关键词，但正文同时放在 system.* 上。" -ForegroundColor Yellow
    Write-Host "关键词只对 user.prefix / user.suffix 生效，system.* 那些是【无条件】每轮都注入的：" -ForegroundColor Yellow
    foreach ($m in $mixed) {
      Write-Host ("  {0} <- {1}" -f $m.id, ($m.points -join ', ')) -ForegroundColor Yellow
    }
  }

  exit 0
}
# 记下改动前的开关状态：冲突时要靠它分辨"谁是老住户（该让位）"和"谁是本次要开的"
$originalState = @{}
foreach ($g in $rules.groups) { $originalState[$g.id] = ($g.enabled -ne $false) }
$changed = $false

if ($OnAll) {
  foreach ($g in $rules.groups) { $g.enabled = $true }
  $changed = $true
  $msg = '已全开'
} elseif ($OffAll) {
  foreach ($g in $rules.groups) { $g.enabled = $false }
  $changed = $true
  $msg = '已全关（规则层清空，system prompt 不再注入任何自定义规则）'
} elseif ($Only) {
  # 先确认这条存在，再动其他组 —— 否则拼错 id 会把所有规则一起关掉
  Find-Group $rules $Only | Out-Null
  foreach ($g in $rules.groups) { $g.enabled = ($g.id -eq $Only) }
  $changed = $true
  $msg = "只留 $Only"
} elseif ($On) {
  (Find-Group $rules $On).enabled = $true
  $changed = $true
  $msg = "已打开 $On"
} elseif ($Off) {
  (Find-Group $rules $Off).enabled = $false
  $changed = $true
  $msg = "已关闭 $Off"
}

if ($changed) {
  # 多个组落在同一个注入点是**合法**的：resolveSlot 会按组顺序用空行拼接它们的正文。
  # 这里只做提示，不阻止保存 —— 早期版本把这里写成硬冲突并 exit 2，那是错的判断。
  $shared = @()
  $occupied = @{}
  foreach ($g in $rules.groups) {
    if ($g.enabled -eq $false) { continue }
    foreach ($point in $g.positions.PSObject.Properties.Name) {
      if ($occupied.ContainsKey($point)) {
        $shared += [pscustomobject]@{ point = $point; first = $occupied[$point]; second = $g.id }
      } else {
        $occupied[$point] = $g.id
      }
    }
  }

  Save-Rules $rules
  # 读回来确认真的落盘了
  $verify = Load-Rules
  Write-Host "$msg" -ForegroundColor Green
  Write-Host ""
  Show-Rules $verify
  if ($shared.Count -gt 0) {
    Write-Host ""
    Write-Host "提示：以下注入点有多个组共用，正文会按组顺序拼接（这是正常行为）：" -ForegroundColor DarkGray
    foreach ($c in $shared) {
      Write-Host ("  {0}  ← {1} + {2}" -f $c.point, $c.first, $c.second) -ForegroundColor DarkGray
    }
  }
  Write-Host "下一轮 system prompt 生效，不用重启 DSH。" -ForegroundColor DarkGray
} else {
  Show-Rules $rules
}

} finally {
  Release-RulesLock $lock
}
