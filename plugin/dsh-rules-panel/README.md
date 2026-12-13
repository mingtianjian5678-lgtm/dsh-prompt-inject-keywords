# dsh-rules-panel

DSH 设置页里的「规则开关」：看开关、看字数、改正文，一处搞定。

## 它做什么

给 `dsh-prompt-inject` 的 `rules.json` 配一个轻量界面：

- 左侧设置列表多一项「**规则开关**」，排在 `dsh-prompt-inject` 下面
- 一条规则一行：开关 · 名称 · 注入点 · 关键词数 · 常驻字符 · 命中时字符
- 每行右侧「编辑」→ 展开 textarea 直接改正文
- **Ctrl+S** 保存、**Esc** 放弃、按钮同样能点
- 底部实时显示 `字符数 · 未保存`
- 顶部汇总：开几条 / 共几条 · **常驻 X 字符（约 Y token/轮）· 命中关键词时追加 Z 字符 · 最大 W 字符** · revision
  （三段口径按注入点算：关着的注入点不计；配了 keywords 的组里 `user.*` 算「命中时」、`system.*` 仍算常驻）
- 每组下方的**关键词区**：标签式增删（回车加、`×` 删）、风险标黄（单字 / 1-3 字母英文词）、
  **试句框**（输入一句话即时显示命中哪几个词，不发送任何消息）、混用警告（关键词管不到 `system.*`）

拨开关、改正文都直接写回 `rules.json`，`revision` 自增，**下一轮 system prompt 生效，不用重启 DSH**。

## 它不做什么

不另存状态。真源永远是 `$DSH_HOME/dsh-prompt-inject/rules.json`，和 `dsh-prompt-inject` 本身、和命令行脚本 `dsh-rules.ps1` 读写同一个文件。

多注入点的组会在副标题标注「（多注入点，此处只编辑第一个）」，其余的仍归 `dsh-prompt-inject` 的设置页管。

## 服务端路由

```
GET  /rules-panel/state                     列出所有组（含正文、注入点、字数）
POST /rules-panel/toggle   {id, enabled}    翻转启停
POST /rules-panel/save     {id, point, text}  改写正文
POST /rules-panel/save     {id, keywords}     改写词表（不带 text 就不动正文）
```

保护：`text` 与 `keywords` 至少给一个，都不给 → 400；`text` 超过 20000 字符 → 400 且不写盘
（常驻文本每轮计费，失控长度比丢规则更糟）；词表按 trim / 去空 / 去重 / 单条 64 字 / 上限 50 规整；
组或注入点不存在 → 404。

## 安装（三步，缺一不加载）

1. profile 的 `dependencies` 加 `"dsh-rules-panel": "link:<本目录绝对路径>"`
2. profile 的 `dsh.profile.bundles` 加 `"dsh-rules-panel"`
3. `node_modules/dsh-rules-panel` 建 junction 指向本目录（Windows：`New-Item -ItemType Junction`）

重启 DSH，设置页左侧应出现「规则开关」。

## 已知限制

- 客户端注册用的是壳的内部插槽 `settings.section`，字段为 `name / id / order / label / inject` 五个。这个插槽名是实测值，DSH 升级时可能变。
- **不依赖** `@deepseek-ai/dsh-client-ui-primitives` —— 所有控件原生自绘。原因：DSH 开发文档明确写着客户端插件不该把 Client 包当模块加载，且本机 asar 里也查不到这个包。
- 服务端 `inject = ['webServer']`，缺这个服务时整个 `apply` 会被静默跳过（cordis 的行为），表现为插件“装了但没反应”。

## 许可

MIT。它操作的 `rules.json` 属于 [dsh-prompt-inject](https://github.com/XuezuoYS/dsh-prompt-inject)（作者 xuezuoys，MIT），本插件不包含其代码。
