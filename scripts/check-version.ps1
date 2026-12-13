# check-version.ps1 —— 发布前核对版本一致性
#
# 检查三件事：
#   1. package.json 的 version
#   2. 最新的 v* tag
#   3. 已发布的 GitHub release
# 三者必须一致。不一致时退出码 1，方便挂在 CI 或发布前手动跑。
#
# 用法：
#   pwsh -File scripts/check-version.ps1
#   pwsh -File scripts/check-version.ps1 -Expected 1.0.8   # 期望某个具体版本

param(
  [string]$Expected = ""
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
$pkgPath = Join-Path $repo 'package.json'

if (-not (Test-Path $pkgPath)) {
  Write-Host "找不到 package.json: $pkgPath" -ForegroundColor Red
  exit 1
}

$pkgVersion = (Get-Content $pkgPath -Raw | ConvertFrom-Json).version
"package.json  version = $pkgVersion"

# 本地 tag（按语义版本排序，v1.0.10 要排在 v1.0.9 后面）
Push-Location $repo
try {
  $tags = @(git tag --list 'v*' 2>$null)
} finally {
  Pop-Location
}

$latestTag = ''
if ($tags.Count -gt 0) {
  $latestTag = ($tags | Sort-Object { try { [version]($_ -replace '^v', '') } catch { [version]'0.0.0' } } | Select-Object -Last 1)
  "最新本地 tag         = $latestTag"
} else {
  Write-Host "没有本地 v* tag（可能没 fetch）" -ForegroundColor Yellow
}

$remoteTag = ''
if (Get-Command gh -ErrorAction SilentlyContinue) {
  try {
    # 先把输出收成字符串再解析 —— 直接对管道结果 ConvertFrom-Json 偶尔会拿到空
    $raw = (gh api "repos/{owner}/{repo}/releases/latest" 2>$null | Out-String).Trim()
    if ($raw) {
      $rel = $raw | ConvertFrom-Json
      if ($rel -and $rel.tag_name) {
        $remoteTag = [string]$rel.tag_name
        "最新 release tag     = $remoteTag"
      }
    } else {
      Write-Host "查不到最新 release（可能还没发过）" -ForegroundColor DarkGray
    }
  } catch {
    Write-Host "查最新 release 失败：$($_.Exception.Message)" -ForegroundColor DarkGray
  }
} else {
  Write-Host "没有 gh CLI，跳过远端检查" -ForegroundColor DarkGray
}

$problems = @()
if ($latestTag -and $latestTag -ne "v$pkgVersion") {
  $problems += "package.json ($pkgVersion) 与最新本地 tag ($latestTag) 不一致"
}
if ($remoteTag -and $remoteTag -ne "v$pkgVersion") {
  $problems += "package.json ($pkgVersion) 与最新 release ($remoteTag) 不一致"
}
if ($Expected -and $Expected -ne $pkgVersion) {
  $problems += "package.json ($pkgVersion) 与期望版本 ($Expected) 不一致"
}

# 本地 tag 过期是最常见的假警报：远端已经有新 tag，本地还没 fetch。
# 这种情况不该让人去改 package.json，而该先 git fetch --tags。
if ($latestTag -and $remoteTag -and $latestTag -ne $remoteTag) {
  $problems += "本地 tag ($latestTag) 与远端 release ($remoteTag) 不一致 —— 很可能只是没 fetch"
  Write-Host ""
  Write-Host "先试这个：git fetch --tags" -ForegroundColor Yellow
}

""
if ($problems.Count -eq 0) {
  Write-Host "版本一致：$pkgVersion" -ForegroundColor Green
  exit 0
}

Write-Host "版本不一致：" -ForegroundColor Red
foreach ($p in $problems) { Write-Host "  - $p" -ForegroundColor Red }
Write-Host ""
Write-Host "修法：改 package.json 的 version，或先把 tag 指到正确的提交。" -ForegroundColor DarkGray
exit 1
