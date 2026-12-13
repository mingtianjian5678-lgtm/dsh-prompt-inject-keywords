# install.ps1 —— 一条命令装好
#
# 默认只做「打补丁」，因为那一步可逆、有备份、不需要改任何 profile 配置。
# 加 -WithPanel 才会把设置页插件也装配进去（会改 profile 的 package.json 与
# cordis.patch.yml，属于不可逆改动，装之前会先备份）。
#
# 用法：
#   pwsh -File install.ps1                     # 找本机 dsh-prompt-inject，打补丁
#   pwsh -File install.ps1 -Dir <包目录>       # 指定包目录
#   pwsh -File install.ps1 -WithPanel          # 连设置页插件一起装
#   pwsh -File install.ps1 -Check              # 只检查，不改
#   pwsh -File install.ps1 -Uninstall          # 从备份还原补丁部分

param(
  [string]$Dir = "",
  [switch]$WithPanel,
  [switch]$Check,
  [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
# install.ps1 就在仓库根，所以仓库根 = $PSScriptRoot（不是它的 parent）
$repo = $PSScriptRoot
$patchScript = Join-Path $repo 'patches\reapply-prompt-inject-keywords.ps1'
$panelDir = Join-Path $repo 'plugin\dsh-rules-panel'

$dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }

function Find-Upstream {
  param([string]$Explicit)
  if ($Explicit) {
    if (Test-Path (Join-Path $Explicit 'lib')) { return (Resolve-Path $Explicit).Path }
    Write-Host "指定的目录里没有 lib/: $Explicit" -ForegroundColor Red
    return $null
  }
  foreach ($prof in @('desktop', 'web', 'cli')) {
    $p = Join-Path $dshHome "profiles\$prof\node_modules\@xuezuoys\dsh-prompt-inject"
    if (Test-Path (Join-Path $p 'lib')) {
      $item = Get-Item $p -ErrorAction SilentlyContinue
      if ($item -and $item.LinkType -eq 'Junction' -and $item.Target) { return [string]$item.Target }
      return $p
    }
  }
  return $null
}

""
Write-Host "dsh-prompt-inject-keywords 安装器" -ForegroundColor Cyan
Write-Host "DSH_HOME = $dshHome" -ForegroundColor DarkGray
""

$pkgDir = Find-Upstream -Explicit $Dir
if (-not $pkgDir) {
  Write-Host "没找到已安装的 dsh-prompt-inject。" -ForegroundColor Yellow
  Write-Host "先装上游：dsh plugin install @xuezuoys/dsh-prompt-inject" -ForegroundColor DarkGray
  Write-Host "或者用 -Dir 直接指定包目录。" -ForegroundColor DarkGray
  exit 1
}
Write-Host "上游包目录 = $pkgDir" -ForegroundColor DarkGray
""

# ---------- 卸载（从备份还原）----------
if ($Uninstall) {
  & pwsh -NoProfile -File $patchScript -Dir $pkgDir -Restore
  exit $LASTEXITCODE
}

# ---------- 打补丁（-Check 走只读路径）----------
if ($Check) {
  & pwsh -NoProfile -File $patchScript -Dir $pkgDir -Check
  exit $LASTEXITCODE
}

& pwsh -NoProfile -File $patchScript -Dir $pkgDir
if ($LASTEXITCODE -ne 0) {
  Write-Host ""
  Write-Host "补丁阶段失败，后面的步骤没有执行。" -ForegroundColor Red
  exit $LASTEXITCODE
}

# ---------- 可选：装配设置页插件 ----------
if ($WithPanel) {
  ""
  Write-Host "装配设置页插件 dsh-rules-panel ……" -ForegroundColor Cyan

  if (-not (Test-Path $panelDir)) {
    Write-Host "找不到 $panelDir" -ForegroundColor Red
    exit 1
  }

  $profileDir = $null
  foreach ($prof in @('desktop', 'web', 'cli')) {
    $cand = Join-Path $dshHome "profiles\$prof"
    if (Test-Path (Join-Path $cand 'package.json')) { $profileDir = $cand; break }
  }
  if (-not $profileDir) {
    Write-Host "找不到任何 profile 目录（profiles\desktop|web|cli）" -ForegroundColor Red
    exit 1
  }
  Write-Host "profile = $profileDir" -ForegroundColor DarkGray

  $pkgJson = Join-Path $profileDir 'package.json'
  $patchYml = Join-Path $profileDir 'cordis.patch.yml'
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'

  Copy-Item $pkgJson "$pkgJson.bak-panel-$stamp" -Force
  Write-Host "已备份 package.json → package.json.bak-panel-$stamp" -ForegroundColor DarkGray
  if (Test-Path $patchYml) {
    Copy-Item $patchYml "$patchYml.bak-panel-$stamp" -Force
    Write-Host "已备份 cordis.patch.yml → cordis.patch.yml.bak-panel-$stamp" -ForegroundColor DarkGray
  }

  # 1) dependencies 里加 link: 条目（幂等）
  $doc = Get-Content $pkgJson -Raw | ConvertFrom-Json
  if (-not $doc.PSObject.Properties.Name.Contains('dependencies')) {
    $doc | Add-Member -NotePropertyName dependencies -NotePropertyValue ([pscustomobject]@{}) -Force
  }
  $linkSpec = 'link:' + ($panelDir -replace '\\', '/')
  $existing = $doc.dependencies.PSObject.Properties['dsh-rules-panel']
  if ($existing -and $existing.Value -eq $linkSpec) {
    Write-Host "dependencies 里已有 dsh-rules-panel（link 指向正确）" -ForegroundColor DarkGray
  } else {
    $doc.dependencies | Add-Member -NotePropertyName 'dsh-rules-panel' -NotePropertyValue $linkSpec -Force
    [System.IO.File]::WriteAllText($pkgJson, ($doc | ConvertTo-Json -Depth 30), (New-Object System.Text.UTF8Encoding($false)))
    Write-Host "已写入 dependencies.dsh-rules-panel = $linkSpec" -ForegroundColor Green
  }

  # 2) dsh.profile.bundles 里加一条（幂等）
  $doc2 = Get-Content $pkgJson -Raw | ConvertFrom-Json
  $bundles = $null
  if ($doc2.dsh -and $doc2.dsh.profile -and $doc2.dsh.profile.bundles) { $bundles = @($doc2.dsh.profile.bundles) }
  if ($bundles -and ($bundles -contains 'dsh-rules-panel')) {
    Write-Host "dsh.profile.bundles 里已有 dsh-rules-panel" -ForegroundColor DarkGray
  } else {
    Write-Host "需要在 dsh.profile.bundles 里加一条 dsh-rules-panel" -ForegroundColor Yellow
    Write-Host "（这一步依赖你 profile 的具体结构，脚本不擅自改嵌套字段）" -ForegroundColor Yellow
    Write-Host "  手动加：`"dsh`": { `"profile`": { `"bundles`": [ ... , `"dsh-rules-panel`" ] } }" -ForegroundColor DarkGray
  }

  # 3) node_modules 里的 junction
  $nm = Join-Path $profileDir 'node_modules\dsh-rules-panel'
  if (Test-Path $nm) {
    Write-Host "node_modules\dsh-rules-panel 已存在" -ForegroundColor DarkGray
  } else {
    try {
      New-Item -ItemType Junction -Path $nm -Target $panelDir -ErrorAction Stop | Out-Null
      Write-Host "已建 junction: node_modules\dsh-rules-panel → $panelDir" -ForegroundColor Green
    } catch {
      Write-Host "建 junction 失败：$($_.Exception.Message)" -ForegroundColor Red
      Write-Host "（pnpm 装的 profile 可能要用 pnpm link 代替）" -ForegroundColor DarkGray
    }
  }

  ""
  Write-Host "面板装配完成。三样缺一不可：dependencies 的 link: 条目、dsh.profile.bundles、node_modules junction。" -ForegroundColor Yellow
  Write-Host "缺任何一样，插件都不会被加载。" -ForegroundColor Yellow
}

""
Write-Host "下一步：重启 DSH 让补丁和插件生效。" -ForegroundColor Cyan
Write-Host "  自查：pwsh -File scripts\check-version.ps1" -ForegroundColor DarkGray
Write-Host "  查补丁：pwsh -File patches\reapply-prompt-inject-keywords.ps1 -Dir `"$pkgDir`" -Check" -ForegroundColor DarkGray
