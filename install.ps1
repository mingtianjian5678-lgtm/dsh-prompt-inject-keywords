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
#   pwsh -File install.ps1 -Uninstall          # 只还原补丁（不动面板）
#   pwsh -File install.ps1 -Uninstall -WithPanel  # 连面板一起卸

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
  # 卸载面板不该要求上游包还在 —— 用户可能是先卸上游、再清面板
  if ($Uninstall -and $WithPanel) {
    Write-Host "没找到上游 dsh-prompt-inject，跳过补丁还原，只处理面板。" -ForegroundColor Yellow
  } else {
    Write-Host "没找到已安装的 dsh-prompt-inject。" -ForegroundColor Yellow
    Write-Host "先装上游：dsh plugin install @xuezuoys/dsh-prompt-inject" -ForegroundColor DarkGray
    Write-Host "或者用 -Dir 直接指定包目录。" -ForegroundColor DarkGray
    exit 1
  }
}
if ($pkgDir) { Write-Host "上游包目录 = $pkgDir" -ForegroundColor DarkGray }
""

# ---------- 卸载 ----------
# 默认只还原补丁：那部分有 _orig-* 备份，可精确回滚。
# 面板是另一回事（要还原 package.json、删 junction），必须显式 -WithPanel 才动，
# 免得一句 -Uninstall 顺手把别的插件配置也改了。
if ($Uninstall) {
  $patchExit = 0
  if ($pkgDir) {
    & pwsh -NoProfile -File $patchScript -Dir $pkgDir -Restore
    $patchExit = $LASTEXITCODE
  } else {
    Write-Host "（跳过补丁还原：没找到上游包）" -ForegroundColor DarkGray
  }

  if ($WithPanel) {
    ""
    Write-Host "卸载设置页插件 ……" -ForegroundColor Cyan
    $profileDir = $null
    foreach ($prof in @('desktop', 'web', 'cli')) {
      $cand = Join-Path $dshHome "profiles\$prof"
      if (Test-Path (Join-Path $cand 'package.json')) { $profileDir = $cand; break }
    }
    if (-not $profileDir) {
      Write-Host "找不到 profile 目录，面板部分跳过。" -ForegroundColor Yellow
      exit 1
    }

    # 删 junction（Windows 上删 junction 必须用 rmdir，Remove-Item -Recurse 会跟进去删源码）
    $nm = Join-Path $profileDir 'node_modules\dsh-rules-panel'
    if (Test-Path $nm) {
      $item = Get-Item $nm -Force
      if ($item.LinkType -eq 'Junction') {
        cmd /c rmdir "`"$nm`"" 2>&1 | Out-Null
        if (Test-Path $nm) { Write-Host "删 junction 失败：$nm" -ForegroundColor Red }
        else { Write-Host "已删除 junction" -ForegroundColor Green }
      } else {
        Write-Host "node_modules\dsh-rules-panel 不是 junction，跳过（可能是 pnpm link 装的）" -ForegroundColor Yellow
      }
    }

    # 从最新的 bak-panel-* 还原 package.json
    $pkgJson = Join-Path $profileDir 'package.json'
    $bak = Get-ChildItem $profileDir -Filter 'package.json.bak-panel-*' -ErrorAction SilentlyContinue |
      Sort-Object Name -Descending | Select-Object -First 1
    if ($bak) {
      Copy-Item $bak.FullName $pkgJson -Force
      Write-Host "已从 $($bak.Name) 还原 package.json" -ForegroundColor Green
    } else {
      Write-Host "没有 package.json.bak-panel-* 备份，dependencies / bundles 里的条目要手动删" -ForegroundColor Yellow
      exit 1
    }

    # 核实确实干净了
    $pkgText2 = Get-Content -LiteralPath $pkgJson -Raw -ErrorAction SilentlyContinue
    $stillDep = [bool]($pkgText2 -match '"dsh-rules-panel"\s*:\s*"link:')
    $stillBundle = [bool]($pkgText2 -match '"bundles"[\s\S]{0,400}?"dsh-rules-panel"')
    ""
    Write-Host "卸载核对：" -ForegroundColor Cyan
    Write-Host ("  dependencies 残留    {0}" -f $(if ($stillDep) { '仍在' } else { '已清' })) -ForegroundColor $(if ($stillDep) { 'Red' } else { 'Green' })
    Write-Host ("  bundles 残留         {0}" -f $(if ($stillBundle) { '仍在' } else { '已清' })) -ForegroundColor $(if ($stillBundle) { 'Red' } else { 'Green' })
    if ($stillDep -or $stillBundle) { exit 1 }
  }

  exit $patchExit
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

  # 备份只在「还没有备份」时创建。
  # 早期版本每次装配都备份一份，于是重装会把「已装配版」覆盖成最新备份，
  # 卸载时还原回来还是带 dsh-rules-panel 的那份 —— 等于卸不掉。
  # 第一份备份才是装配前的干净状态，之后一律保留它。
  $existingBak = @(Get-ChildItem $profileDir -Filter 'package.json.bak-panel-*' -ErrorAction SilentlyContinue |
    Sort-Object Name | Select-Object -First 1)
  if ($existingBak.Count -gt 0) {
    Write-Host "已有装配前备份 $($existingBak[0].Name)，保留不覆盖" -ForegroundColor DarkGray
    $stamp = ($existingBak[0].Name -replace '^package\.json\.bak-panel-', '')
  } else {
    Copy-Item $pkgJson "$pkgJson.bak-panel-$stamp" -Force
    Write-Host "已备份 package.json → package.json.bak-panel-$stamp" -ForegroundColor DarkGray
    if (Test-Path $patchYml) {
      Copy-Item $patchYml "$patchYml.bak-panel-$stamp" -Force
      Write-Host "已备份 cordis.patch.yml → cordis.patch.yml.bak-panel-$stamp" -ForegroundColor DarkGray
    }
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

  # 2) dsh.profile.bundles 里加一条（真写，不是提示）
  $doc2 = Get-Content $pkgJson -Raw | ConvertFrom-Json
  $bundleOk = $false
  if (-not $doc2.PSObject.Properties.Name.Contains('dsh')) {
    $doc2 | Add-Member -NotePropertyName dsh -NotePropertyValue ([pscustomobject]@{}) -Force
  }
  if (-not $doc2.dsh.PSObject.Properties.Name.Contains('profile')) {
    $doc2.dsh | Add-Member -NotePropertyName profile -NotePropertyValue ([pscustomobject]@{}) -Force
  }
  if (-not $doc2.dsh.profile.PSObject.Properties.Name.Contains('bundles')) {
    $doc2.dsh.profile | Add-Member -NotePropertyName bundles -NotePropertyValue @() -Force
  }
  $bundles = @($doc2.dsh.profile.bundles)
  if ($bundles -contains 'dsh-rules-panel') {
    Write-Host "dsh.profile.bundles 里已有 dsh-rules-panel" -ForegroundColor DarkGray
    $bundleOk = $true
  } else {
    $doc2.dsh.profile.bundles = @($bundles + 'dsh-rules-panel')
    [System.IO.File]::WriteAllText($pkgJson, ($doc2 | ConvertTo-Json -Depth 30), (New-Object System.Text.UTF8Encoding($false)))
    # 写回后立刻读出来核对，不靠「写过就当成了」
    $verify = (Get-Content $pkgJson -Raw | ConvertFrom-Json)
    $bundleOk = @($verify.dsh.profile.bundles) -contains 'dsh-rules-panel'
    if ($bundleOk) {
      Write-Host "已写入 dsh.profile.bundles（现含 $((@($verify.dsh.profile.bundles)).Count) 项）" -ForegroundColor Green
    } else {
      Write-Host "写入 dsh.profile.bundles 失败（读回来没看到）" -ForegroundColor Red
    }
  }

  # 3) node_modules 里的 junction
  $nm = Join-Path $profileDir 'node_modules\dsh-rules-panel'
  $junctionOk = $false
  if (Test-Path $nm) {
    $item = Get-Item $nm -Force
    $target = if ($item.LinkType -eq 'Junction' -and $item.Target) { [string]$item.Target } else { '(普通目录)' }
    Write-Host "node_modules\dsh-rules-panel 已存在 → $target" -ForegroundColor DarkGray
    $junctionOk = ($item.LinkType -eq 'Junction') -or (Test-Path (Join-Path $nm 'package.json'))
  } else {
    try {
      New-Item -ItemType Junction -Path $nm -Target $panelDir -ErrorAction Stop | Out-Null
      $junctionOk = Test-Path (Join-Path $nm 'package.json')
      if ($junctionOk) { Write-Host "已建 junction: node_modules\dsh-rules-panel → $panelDir" -ForegroundColor Green }
    } catch {
      Write-Host "建 junction 失败：$($_.Exception.Message)" -ForegroundColor Red
      Write-Host "（pnpm 装的 profile 可能要用 pnpm link 代替）" -ForegroundColor DarkGray
    }
  }

  # ---------- 三样逐项核对：缺一项就不算装好 ----------
  # 核对用文本匹配，不解析 JSON。
  # 之前用 ReadAllText + ConvertFrom-Json + PSObject.Properties + -contains 四层套下来，
  # 在带 BOM / 单元素 / 嵌套结构时各有坑，而且报出来的错误还指向错误的行号，
  # 白白查了好几轮。这里只问一句：「文件里有没有这条 link 条目」。
  $pkgText = Get-Content -LiteralPath $pkgJson -Raw -ErrorAction SilentlyContinue
  $depOk = [bool]($pkgText -match '"dsh-rules-panel"\s*:\s*"link:')

  ""
  Write-Host "装配三项核对：" -ForegroundColor Cyan
  Write-Host ("  dependencies.dsh-rules-panel   {0}" -f $(if ($depOk) { 'OK' } else { '缺失' })) -ForegroundColor $(if ($depOk) { 'Green' } else { 'Red' })
  Write-Host ("  dsh.profile.bundles            {0}" -f $(if ($bundleOk) { 'OK' } else { '缺失' })) -ForegroundColor $(if ($bundleOk) { 'Green' } else { 'Red' })
  Write-Host ("  node_modules junction          {0}" -f $(if ($junctionOk) { 'OK' } else { '缺失' })) -ForegroundColor $(if ($junctionOk) { 'Green' } else { 'Red' })

  if (-not ($depOk -and $bundleOk -and $junctionOk)) {
    ""
    Write-Host "面板没有装配完整，插件不会被加载。" -ForegroundColor Red
    Write-Host "缺任何一样都不行：link 条目让它能被解析、bundles 让它被挂上、junction 让它真的存在。" -ForegroundColor Yellow
    Write-Host "备份在 $pkgJson.bak-panel-$stamp" -ForegroundColor DarkGray
    exit 1
  }
  Write-Host ""
  Write-Host "面板装配完成，三项齐全。" -ForegroundColor Green
}

""
Write-Host "下一步：重启 DSH 让补丁和插件生效。" -ForegroundColor Cyan
Write-Host "  自查：pwsh -File scripts\check-version.ps1" -ForegroundColor DarkGray
Write-Host "  查补丁：pwsh -File patches\reapply-prompt-inject-keywords.ps1 -Dir `"$pkgDir`" -Check" -ForegroundColor DarkGray
