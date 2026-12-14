# sync-panel.ps1 —— 对齐「开发目录」与「仓库副本」，并把 junction 指到唯一一份上
#
# 背景：dsh-rules-panel 的代码历史上有两份 ——
#   ① 开发目录  C:\Users\huahuo\Desktop\deepseek\dsh-rules-panel      （不在 git 里）
#   ② 仓库副本  <本仓库>\plugin\dsh-rules-panel                       （git 管理）
# 而 profile 里的 junction 早期指向 ①，于是「改了仓库副本、本机却跑旧的」这类事反复发生。
#
# 根治办法：让 junction 直接指向 ②（git 那份），开发目录① 退化成历史遗留。
# 这样改代码、本机加载、git 提交，操作的都是同一份文件，不再需要「同步两遍」。
#
# 用法：
#   pwsh -File sync-panel.ps1            # 检查 junction 指向与两份是否一致（只读）
#   pwsh -File sync-panel.ps1 -Fix       # 根治：junction 指到仓库副本 + 用仓库副本对齐开发目录
#   pwsh -File sync-panel.ps1 -DevDir <路径>   # 开发目录不在默认位置时指定

param(
  [switch]$Fix,
  [string]$DevDir = ""
)

$ErrorActionPreference = 'Stop'

# 仓库副本：脚本在 scripts\ 下，仓库根是它的上一级
$repo = Split-Path $PSScriptRoot -Parent
$repoPanel = Join-Path $repo 'plugin\dsh-rules-panel'

# 开发目录：默认 workspace 下的 dsh-rules-panel，可用 -DevDir 覆盖
if (-not $DevDir) {
  # 仓库在 <workspace>\_github\<repo> 下，所以要上两级才到 workspace 根
  $workspace = Split-Path (Split-Path $repo -Parent) -Parent
  $DevDir = Join-Path $workspace 'dsh-rules-panel'
}

# junction：profile 里的 node_modules\dsh-rules-panel
$dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$junction = Join-Path $dshHome 'profiles\desktop\node_modules\dsh-rules-panel'

function Hash-Of($path) {
  if (-not (Test-Path $path)) { return '<缺失>' }
  $h = (Get-FileHash $path -Algorithm SHA256).Hash
  return $h.Substring(0, 12)
}

function Check {
  Write-Host "仓库副本 = $repoPanel" -ForegroundColor DarkGray
  Write-Host "开发目录 = $DevDir" -ForegroundColor DarkGray
  Write-Host "junction  = $junction" -ForegroundColor DarkGray
  Write-Host ""

  $devIndex = Hash-Of (Join-Path $DevDir 'lib\index.js')
  $devExists = ($devIndex -ne '<缺失>')

  if ($devExists) {
    # 还有两份，比对它们
    $repoIndex = Hash-Of (Join-Path $repoPanel 'lib\index.js')
    $same = ($devIndex -eq $repoIndex)
    Write-Host ("两份 index.js：dev={0} repo={1} {2}" -f $devIndex, $repoIndex, $(if ($same) { '一致' } else { '不一致!' })) -ForegroundColor $(if ($same) { 'Green' } else { 'Red' })
  } else {
    # 开发目录已删（根治完成）：只剩仓库副本一份，不存在「两份不一致」的问题
    $same = $true
    Write-Host "开发目录已删除（根治完成），只有仓库副本一份。" -ForegroundColor DarkGray
  }

  $pointOk = $false
  if (Test-Path $junction) {
    $i = Get-Item $junction -Force
    $t = if ($i.LinkType -eq 'Junction' -and $i.Target) { [string]$i.Target } else { '(不是 junction)' }
    $pointOk = ($t -eq $repoPanel)
    Write-Host ("junction 指向：{0}" -f $t) -ForegroundColor $(if ($pointOk) { 'Green' } else { 'Yellow' })
    if (-not $pointOk) {
      Write-Host "  ⚠ junction 没指向仓库副本。本机实际加载的是上面那个路径，而不是 git 里的代码。" -ForegroundColor Yellow
    }
  } else {
    Write-Host "junction 不存在（面板可能没装配，或装配在别的 profile）。" -ForegroundColor Yellow
  }

  Write-Host ""
  if ($same -and $pointOk) {
    Write-Host "一切就位：改仓库副本即改本机，不用同步两份。" -ForegroundColor Green
    return 0
  } else {
    Write-Host "有偏差，运行 pwsh -File sync-panel.ps1 -Fix 一次性修好。" -ForegroundColor Yellow
    return 1
  }
}

if (-not $Fix) {
  exit (Check)
}

# ---------- Fix：根治 ----------
Write-Host "=== 根治：junction 指到仓库副本 + 对齐两份 ===" -ForegroundColor Cyan
Write-Host ""

# 1) 用仓库副本对齐开发目录（保留开发目录当历史遗留，但内容与 git 一致）
if (Test-Path $DevDir) {
  Copy-Item "$repoPanel\*" $DevDir -Recurse -Force
  Write-Host "已用仓库副本覆盖开发目录（lib / client / package.json 等）" -ForegroundColor Green
} else {
  Write-Host "开发目录不存在（$DevDir），跳过对齐。" -ForegroundColor DarkGray
}

# 2) junction 重指向仓库副本
if (Test-Path $junction) {
  $i = Get-Item $junction -Force
  if ($i.LinkType -eq 'Junction') {
    # 删 junction 必须用 rmdir，Remove-Item -Recurse 会跟进去删掉目标里的源码
    cmd /c rmdir "`"$junction`"" 2>&1 | Out-Null
    if (Test-Path $junction) {
      Write-Host "删旧 junction 失败：$junction" -ForegroundColor Red
      exit 1
    }
    Write-Host "已删除旧 junction（原来指向开发目录）" -ForegroundColor Green
  }
}

New-Item -ItemType Junction -Path $junction -Target $repoPanel -Force | Out-Null
if (Test-Path (Join-Path $junction 'package.json')) {
  Write-Host "已建新 junction：$junction → $repoPanel" -ForegroundColor Green
} else {
  Write-Host "建 junction 失败或目标不完整" -ForegroundColor Red
  exit 1
}

Write-Host ""
Write-Host "=== 复查 ===" -ForegroundColor Cyan
exit (Check)
