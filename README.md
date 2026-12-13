# dsh-prompt-inject-keywords


![设置页界面](https://github.com/mingtianjian5678-lgtm/dsh-prompt-inject-keywords/releases/download/v1.1.6/panel-preview.png)

> 上图是按 `plugin/dsh-rules-panel/client/client.js` 的实际样式复刻的界面预览，用本机七组真实数据渲染；
> 不是运行时截图（DSH 的 GUI 需要带 token 的会话地址，只在本人终端里打印）。

给 [`dsh-prompt-inject`](https://github.com/XuezuoYS/dsh-prompt-inject) 加**按关键词条件触发**的本地补丁，外加一个配套的设置页开关插件。

---

## 先说清楚这是改的谁的东西

| 项 | 值 |
|---|---|
| 上游项目 | **dsh-prompt-inject** |
| 作者 | **xuezuoys** |
| 仓库 | <https://github.com/XuezuoYS/dsh-prompt-inject> |
| npm | `@xuezuoys/dsh-prompt-inject` |
| 本补丁针对版本 | **0.3.3** |
| 上游许可证 | MIT — Copyright (c) 2026 xuezuoys（全文见 `LICENSE-UPSTREAM`）|

**本仓库不含上游源码**。补丁脚本在自己的机器上就地改你已装的那份，改的是**五个文件**（五处补丁）；原始文件会被备份到上游包目录的 `_orig-<时间戳>/`。

---

## 解决什么问题

`dsh-prompt-inject` 的组只有「开关 + 模型」两个条件，规则一旦打开就每一轮都注入。常驻规则按 token 计费，而「装插件」「升级 DSH」这类事一个月可能只发生两三次 —— 天天带着它跑是纯浪费。

想让规则**只在相关的那一轮出现**，卡在官方 agent loop 的执行顺序上：

```
组装 system  →  agent/pre-step  →  agent/request  →  request/header
     ↑                  ↑
  system.* 注入点      user.prefix / user.suffix 注入点
  拿不到本轮消息        能拿到本轮消息
```

`system.beforeTools` / `system.afterTools` / `system.middle` / `system.last` 全部在**用户消息进入处理流程之前**求值，因此**原理上没法按关键词决定是否注入**。只有 `user.prefix` 与 `user.suffix` 看得到消息。

所以本补丁只做一件事：**让 `user.prefix` / `user.suffix` 支持组级 `keywords`**，命中才注入，不命中零成本。

---

## 补丁改了什么

五个文件，全部在 `dsh-prompt-inject/lib/` 下：

| 文件 | 改动 | 为什么必须改 |
|---|---|---|
| `groupConfig.js` | `normalizeGroups()` 保留 `keywords` 字段 | 它是白名单式规整，不认的字段会被**直接丢掉** —— 不改这里，`rules.json` 里写的词读一次就没了 |
| `groupResolver.js` | 新增 `resolveSlotWithKeywords(groups, slotKey, modelKey, userText)` | 原 `resolveSlot()` 只按模型选组，没有文本入口 |
| `sessionInjector.js` | 在 `agent/pre-step` 取最后一条 `source.kind === 'user'` 的消息文本，传给上面那个函数 | 这是唯一能读到本轮用户输入的地方 |

**兜底行为**：组的 `keywords` 为空或没配时，`resolveSlotWithKeywords` 与上游 `resolveSlot` 完全等价 —— 不配就不变，配了才生效。

**匹配规则**（三处实现同源：注入器 / `-Why` / 设置页试句框）：

1. **先归一**：两边都过 `normalize('NFKC')` 并转小写 —— 全角 `ｉｎｓｔａｌｌ` 与半角 `install` 视为同一个
2. **纯 ASCII 词要求词边界**：`install` 不命中 `reinstall` / `uninstall` / `installer`；连字符算边界（`install-plugin` 仍命中）
3. **中文（及其他非 ASCII）走子串包含**：中文没有词边界这个概念，包含是最合适的粒度

**关键词只作用在 `user.prefix` / `user.suffix` 上**。`system.*` 永远无条件注入 —— 官方 agent loop 里 system 段在 pre-step 之前就求值完了，拿不到本轮用户消息。所以一个组如果同时有 keywords 和 `system.*`，那部分 system 正文是无条件的。

---

## 安装

> **只想装、不想看原理？** 直接跳到最后面「一条命令安装」，一行搞定：pwsh -File install.ps1

> **想直接覆盖、不跑脚本？** release 上挂着 `dsh-prompt-inject-0.3.3-keywords-patch.zip`，
> 里面五个 `lib\*.js` 已经是打好补丁的成品，覆盖到你本机的包目录即可。
> ⚠️ 但它是「0.3.3 + 本补丁」的快照 —— **上游一旦升级，覆盖会把上游的改动一起盖掉**。
> 能跑脚本就别用覆盖：脚本有备份、能还原、可重放。

### 1. 打补丁

```powershell
pwsh -File .\patches\reapply-prompt-inject-keywords.ps1 `
     -Dir "C:\path\to\dsh-prompt-inject"
```

脚本**幂等**：已打过就报「已打过」，不会叠加。打完自动跑 `node --check` 校验五个文件。

### 2. 给组配上关键词

编辑 `$DSH_HOME\dsh-prompt-inject\rules.json`，在要条件触发的组上加 `keywords`：

```json
{
  "id": "plugin-install",
  "name": "装插件时的规矩",
  "enabled": true,
  "keywords": ["装个", "装一下", "安装", "接入", "install"],
  "models": { "all": true, "list": [] },
  "positions": {
    "user.prefix": { "enabled": true, "text": "……你的规则正文……" }
  }
}
```

注意两点：

1. **位置必须是 `user.prefix` 或 `user.suffix`** —— 放在 `system.*` 上关键词不生效（见上面的时序图）。
2. **词从双字起步**。「装」单字会命中「装模作样」这类无关句子，用「装个」「装一下」「安装」更稳。

**怎么选词、哪些词是坑、改完怎么验** —— 见 [docs/原理说明.md](docs/原理说明.md) 的「选词的判据」与「实测：12 个真实句子」两节。一句话概括：**按误命中的代价筛，不按覆盖率**；漏触发只是手动开一次，误触发是整段规则白占上下文。

完整可跑的样例见 [`examples/rules.with-keywords.json`](examples/rules.with-keywords.json)。

**七条完整规则**见 [`examples/my-rules.md`](examples/my-rules.md) —— 作者自己在用的那套，原样收录（合计 3074 字符，其中常驻三条 1311 字符 ≈ 1835 token/轮）。抄内容不如抄写法：看每条判据能不能判定、反例列全了没有。

单条范本见 [`examples/rule-locate-first.md`](examples/rule-locate-first.md) —— 「先定位再动手」，
里面写了为什么单独强调「不许靠记忆」、判据为什么要加「有实际输出撑着」。

### 3. 重启 DSH

补丁改的是已加载的模块，必须重启才会用上新代码。

---

## 上游升级之后

npm 一升级，`node_modules` 里那五个文件会被整包覆盖，补丁全没。

**每次升级 `dsh-prompt-inject` 后重跑第 1 步**即可。建议把这一步写进你的升级清单（或者用 [规则三这类升级前检查]）。

判断补丁还在不在，看这一行：

```powershell
Select-String -Path "...\dsh-prompt-inject\lib\groupResolver.js" -Pattern 'resolveSlotWithKeywords'
```

有命中 = 在，无命中 = 被覆盖了。

---

## 配套插件：dsh-rules-panel

`plugin/dsh-rules-panel/` 是一个独立插件，在 DSH 设置页左侧加一项「**规则开关**」：

- 一条规则一行：开关 + 名称 + 注入点 + 字符数
- 每行可点「编辑」直接改正文（textarea，Ctrl+S 保存，Esc 放弃，实时字数）
- 顶部显示：开几条 / 共几条 · **常驻 X 字符（约 Y token/轮）· 命中关键词时追加 Z 字符 · 最大 W 字符** · revision
  （三段口径按注入点算：关着的注入点不计；配了 keywords 的组里 `user.*` 算「命中时」、`system.*` 仍算常驻）
- 每组下方有**关键词区**：标签式增删（回车加、`×` 删）、风险标黄（单字 / 1-3 字母英文词）、
  **试句框**（输入一句话即时显示命中哪几个词，不发送任何消息）、混用警告
- 命令行同一口径：`tools\dsh-rules.ps1 -Why "一句话"` 静态推演会注入什么，加 `-Model provider/model` 可按模型作用域判断
- 拨开关、改正文都是**写回 `rules.json`**，`revision` 自增，下一轮 system prompt 生效，不用重启

它只读写 `rules.json`，不碰 `dsh-prompt-inject` 的实现，也不另存一份状态 —— 真源始终只有一个。

安装方式见 [`plugin/dsh-rules-panel/README.md`](plugin/dsh-rules-panel/README.md)（三步：`dependencies` 加 `link:`、`dsh.profile.bundles` 加名字、`node_modules` 建 junction）。

---

## 配套脚本：命令行开关

`tools/dsh-rules.ps1`（Windows 下可双击 `tools/规则开关.cmd`）：

```powershell
.\dsh-rules.ps1                       # 列出所有规则和状态
.\dsh-rules.ps1 -On plugin-install    # 开一条
.\dsh-rules.ps1 -Off dsh-upgrade      # 关一条
.\dsh-rules.ps1 -Only project-first   # 只留一条
.\dsh-rules.ps1 -OffAll               # 全关
.\dsh-rules.ps1 -OnAll                # 全开
```

**多个组可以共用一个注入点** —— 上游 `resolveSlot` 是 `parts.push(...)` + `parts.join('\n\n')`，同注入点的正文会**按组顺序用空行拼接**。脚本落盘后只给一条提示（「以下注入点有多个组共用」），不阻止保存。

早期版本把这里写成「冲突闸」并 `exit 2` 拒绝写入，那是**误判**：上游会拼接，同注入点多组是合法且常见的用法。

---

## 目录

```
patches/     reapply-prompt-inject-keywords.ps1   补丁脚本（幂等）
plugin/      dsh-rules-panel/                     设置页开关 + 编辑器插件
tools/       dsh-rules.ps1 / 规则开关.cmd          命令行开关（同注入点给提示）
examples/    rules.with-keywords.json             带 keywords 的配置样例
             rule-locate-first.md                规则范本：先定位再动手（含「不许靠记忆」）
             my-rules.md                         一套实际在用的七条规则（原样收录）
docs/        原理说明.md                          时序、边界、为什么只能这样
LICENSE      MIT（本仓库部分）
LICENSE-UPSTREAM  上游 MIT 全文与版权声明
NOTICE       署名与改动说明
```

---

## 许可

本仓库的脚本与插件部分是 MIT。它修改的 [dsh-prompt-inject](https://github.com/XuezuoYS/dsh-prompt-inject) 是 **xuezuoys** 的作品，同样 MIT，版权归原作者所有。详见 [NOTICE](NOTICE) 与 [LICENSE-UPSTREAM](LICENSE-UPSTREAM)。


## 一条命令安装

```powershell
pwsh -File install.ps1                    # 自动找本机 dsh-prompt-inject，打五处补丁
pwsh -File install.ps1 -Dir <包目录>      # 指定包目录
pwsh -File install.ps1 -Check             # 只检查，不改
pwsh -File install.ps1 -Uninstall         # 从备份还原
pwsh -File install.ps1 -WithPanel         # 连设置页插件一起装（会改 profile 配置，先备份）
```

## 发布前自查

```powershell
pwsh -File scripts/check-version.ps1              # package.json / 本地 tag / 远端 release 三者是否一致
pwsh -File scripts/check-version.ps1 -Expected 1.0.8
```

不一致时退出码 1，可以直接挂在 CI 里。

## 测试覆盖

```powershell
npm test
```

43 个用例，八组：

- **真并发**（3）：起两个真进程同时改同一个 `rules.json`，验证不丢更新、文件不坏、无残留锁。
  这组做过 A/B：把取锁函数改成 `return $null` 后，其中 2 个用例立刻失败。
- **并发安全静态检查**（5）：断言锁、原子写、异步等待、`readBody` 上限这些机制还在（防重构时被删）。
- **补丁脚本**（6）：在从 npm 拉取的 pristine 0.3.3 上跑，验证五处补丁、备份、幂等、部分损坏可补、结构失配整体放弃。
  拉取时校验 tarball 的 SHA-256，上游若重发同一版本号会直接失败而不是静默通过。
- **`-Model` 作用域**（6）：命中范围 / 排除其他模型 / 空列表 / `all=true` / 不给参数时声明未检查 / 混合警告也按模型过滤。\n- **Why 混合注入点**（5）：关键词只管 `user.*`、`system.*` 永远注入。抓过真事故：旧版把整组 continue 掉，报「注入 0 字符」。
- **安装器**（5，仅 Windows）：临时 profile 上装配 / 重装 / 卸载 / `-Check` 只读。junction 依赖 Windows，其它平台显式 skip。
- **匹配语义三边一致**（3）：注入器 / `-Why` / 设置页试句框对同一批句子必须同答案（13 个句子）。做过 A/B：去掉词边界判断后立刻失败。
- **关键词行为**（10）：保留/规整/上限、命中语义、英文词边界（`install` 不命中 `reinstall`）、
  NFKC 全角折叠、同注入点拼接、官方设置页往返（`sanitizeGroups` → `validateGroups`）。
