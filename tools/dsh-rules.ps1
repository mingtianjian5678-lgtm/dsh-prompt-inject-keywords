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

param(
  [string]$On,
  [string]$Off,
  [string]$Only,
  [switch]$OnAll,
  [switch]$OffAll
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
  Set-Content -Path $file -Value $json -Encoding utf8
}

function Show-Rules($obj) {
  $i = 0
  $rows = foreach ($g in $obj.groups) {
    $i++
    $pos = ($g.positions.PSObject.Properties | ForEach-Object { $_.Name }) -join ','
    $len = 0
    foreach ($p in $g.positions.PSObject.Properties) { $len += $p.Value.text.Length }
    [pscustomobject]@{
      '#'    = $i
      ID     = $g.id
      名称   = $g.name
      状态   = if ($g.enabled -ne $false) { '开' } else { '关' }
      注入点 = $pos
      字符   = if ($g.enabled -ne $false) { $len } else { '-' }
    }
  }
  $rows | Format-Table -AutoSize | Out-String | Write-Host

  $on = @($obj.groups | Where-Object { $_.enabled -ne $false })
  $total = 0
  foreach ($g in $on) { foreach ($p in $g.positions.PSObject.Properties) { $total += $p.Value.text.Length } }
  Write-Host ("开 {0} / 共 {1} 条，合计注入 {2} 字符（约 {3} token/轮）" -f $on.Count, $obj.groups.Count, $total, [math]::Round($total * 1.4, 0)) -ForegroundColor DarkGray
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

$rules = Load-Rules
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
  # 注入点是一个组一份的独占资源：两个组同时开在同一个点，dsh-prompt-inject 只会认一个。
  # 保存前把所有"将要生效"的组按注入点归拢一遍，撞了就拒绝落盘。
  $conflicts = @()
  $occupied = @{}
  foreach ($g in $rules.groups) {
    if ($g.enabled -eq $false) { continue }
    foreach ($point in $g.positions.PSObject.Properties.Name) {
      if ($occupied.ContainsKey($point)) {
        $conflicts += [pscustomobject]@{ point = $point; first = $occupied[$point]; second = $g.id }
      } else {
        $occupied[$point] = $g.id
      }
    }
  }

  if ($conflicts.Count -gt 0) {
    Write-Host "注入点冲突，未保存：" -ForegroundColor Red
    foreach ($c in $conflicts) {
      $firstWas = $originalState[$c.first]
      $secondWas = $originalState[$c.second]
      $firstTag = if ($firstWas) { '原本开着' } else { '本次要开' }
      $secondTag = if ($secondWas) { '原本开着' } else { '本次要开' }
      Write-Host ("  {0}  ← {1}({2}) 与 {3}({4})" -f $c.point, $c.first, $firstTag, $c.second, $secondTag) -ForegroundColor Red
      # 原本就开着的那个才是占位的；两个都原本开着就是历史遗留
      $suggest = if ($firstWas -and -not $secondWas) { $c.first } elseif ($secondWas -and -not $firstWas) { $c.second } else { $null }
      if ($suggest) {
        Write-Host ("    建议关：{0}（它原本就占着这个点）" -f $suggest) -ForegroundColor DarkGray
        Write-Host ("    .\dsh-rules.ps1 -Off {0}" -f $suggest) -ForegroundColor DarkGray
      } else {
        Write-Host ("    两个都原本开着，任选一个关掉：-Off {0} 或 -Off {1}" -f $c.first, $c.second) -ForegroundColor DarkGray
      }
    }
    Write-Host ""
    Write-Host "（文件未改动）" -ForegroundColor DarkGray
    exit 2
  }

  Save-Rules $rules
  # 读回来确认真的落盘了
  $verify = Load-Rules
  Write-Host "$msg" -ForegroundColor Green
  Write-Host ""
  Show-Rules $verify
  Write-Host "下一轮 system prompt 生效，不用重启 DSH。" -ForegroundColor DarkGray
} else {
  Show-Rules $rules
}
