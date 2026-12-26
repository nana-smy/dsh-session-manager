# dsh-session-manager

DeepSeek Harness（DSH）插件。把豆包工作里那套「删除会话 + 批量管理消息」搬到 DSH：在 **设置 → 会话管理** 里统一管理整台机器上的对话，也能进到单个对话里多选消息批量处理。

DSH 侧栏原本只有「归档」——归档只是隐藏，磁盘上的会话还在，也没有任何消息级编辑。这个插件补上这两件事。

## 功能

**会话右键菜单（和豆包一样在行上直接操作）**

DSH 0.2.x 原生的会话菜单只有 置顶 / 重命名 / 分叉 / 复制 ID / 归档，没有删除。插件往同一个菜单里补：

```text
置顶            ← 原生
重命名          ← 原生
分叉 / 复制 ID  ← 原生
归档 / 取消归档 ← 原生
删除            ← 插件（红色、带分隔线，移入回收站，Toast 里可「撤销」）
更多 →          ← 插件（导出 Markdown / 复制会话 ID）
```

- 删除走的是和面板同一条链路：会话目录整体挪进回收站，不会立刻销毁；Toast 上的「撤销」直接 `restore` 回来。
- 分享链接没搬：DSH 是本地工作台，没有云端会话 ID，硬造一个链接下来只有本机能打开。用「导出 Markdown」替代，发给别人能直接看。
- 入口是 `contextMenus.register({target:'session'})`，跟原生菜单共用一套注册表，不依赖侧栏 DOM，rc.8 之后也不受影响。

**会话（所有对话 / 回收站 两个页签）**

- 标题、工作区、最后活动时间、日志大小、会话 ID 一览；搜索标题 / ID / 路径；按「全部 / 进行中 / 已归档」过滤
- 多选：复选框、Shift 连选、全选、反选
- 批量删除 → 移入回收站，**30 天内可恢复**；彻底删除 / 清空回收站带二次确认
- 批量归档 / 取消归档、批量置顶 / 取消置顶（走官方 `workspaceRegistry`，原生侧栏同步变化）
- 导出清单（TSV：标题、ID、工作区、路径、更新时间、大小、归档状态）
- 回收站条目显示删除时间、剩余天数、占用空间，可单条或批量恢复

**消息（与豆包工作网页版一致的入口，0.1.36 起）**

- **单条删除就在消息下方**：用户消息气泡下方（复制旁）、助手回复的操作行里（复制 / 赞 / 踩 之后）各有一个垃圾桶按钮；**点它不会立刻删，而是直接进入会话内多选模式并自动勾选这条消息**（与豆包网页版一致），可以继续勾选其它消息，再点底部「删除」→ 确认层 → 正文即时更新，Toast 里 5 分钟内可 **撤销**（用户消息对应整轮，助手回复只删该条）
- 对话头部 **多选消息** 按钮：直接在当前会话页面进入内联勾选（左侧圆形勾选框 + 底部操作条），不再另开独立页面
- 侧边栏会话右键「多选消息」/ 对话右上角「…」→ 多选消息：打开该会话并直接进入同一套内联勾选
- 设置 → 会话管理 → 某行「消息」仍保留独立的消息面板，适合跨会话批量查看

- 内联勾选按「轮」高亮：选中的消息外包一层浅蓝底、品牌色圆角边和柔和阴影
- 勾选后底部浮出操作条：「已选 N 条」+ 复制 / 导出 / 删除 / 退出选择；复制与导出只包含选中的提问或回复，并过滤模型的思考块
- 底部条里的 **删除** 按「条」执行：提问和回复各自可删，只有把同一轮的提问和回复都勾上，才会整轮移除
- 删除前弹**应用内确认层**（标题、说明、取消、红色删除），不再调用浏览器原生 `confirm`；也会拦下「删到一条不剩」的操作
- 删除后原会话原地重写，**会话 ID、标题和侧栏位置都不变**；原日志自动备份，Toast 里可 **撤销**，校验不过就保留原文件

**行内勾选与单条删除（0.1.11）**

除了浮动抽屉，也可以在对话里直接勾选，不必先打开面板：

- 每条消息左侧固定栏位出现豆包式圆形勾选框：用户消息在气泡左侧，助手消息在回复正文左侧；不再有「选择这条」文字行，也没有轮尾的「选择整轮」行
- 选择期间内容列自动留出 38px 左侧栏，勾选框用视口浮层绘制，消息重渲染或滚动时不会消失；滚动、窗口缩放、消息增删都会重新测量位置
- 勾选后底部浮出操作条：「已选 N 条」+ 复制 / 导出 / 删除 / 退出选择
- 复制和导出只包含选中的提问或回复，并过滤模型的思考块，不会把 reasoning 带进 Markdown
- 删除按**单条消息**执行：勾选提问只删提问，勾选回复只删回复；同一轮两侧都勾选才会整轮移除。删除前弹应用内确认层，删完留在当前会话
- 当前会话原地重写日志：**会话 ID、标题和侧栏位置都不变**，不会新建分支，也不会把原会话丢进回收站；原日志自动备份，删除后 Toast 可「撤销」
- 宿主先停掉 live 会话、备份日志、过滤掉选中的消息事件并重排 seq，再清投影缓存；前端重载同一会话，统计与正文一起刷新，不用切走页面

![行内勾选](https://raw.githubusercontent.com/nana-smy/dsh-session-manager/main/docs/verified-inline-mode.png)

深色主题与选中态：

![深色勾选](https://raw.githubusercontent.com/nana-smy/dsh-session-manager/main/docs/verified-inline-dark.png)

应用内确认层（不再用系统 confirm）：

![应用内确认](https://raw.githubusercontent.com/nana-smy/dsh-session-manager/main/docs/verified-confirm-modal.png)

只删第一条提问、保留同轮回复（同一会话、标题和 ID 不变）：

![单条删除提问](https://raw.githubusercontent.com/nana-smy/dsh-session-manager/main/docs/verified-single-user.png)

只删第一条回复、保留同轮提问（刷新页面后结果不变）：

![单条删除回复](https://raw.githubusercontent.com/nana-smy/dsh-session-manager/main/docs/verified-single-assistant.png)

## 安装

先启动 DSH Web：

```bash
npx @deepseek-ai/dsh web
```

从 npm / GitHub 安装：

```bash
dsh plugin --profile web add dsh-session-manager
# 或
dsh plugin --profile web add github:<owner>/dsh-session-manager
```

从本地目录安装（开发时最方便）：

```bash
dsh plugin --profile web add /path/to/dsh-session-manager
```

装完重启 `dsh web`，打开 **设置 → 会话管理**。`--profile` 换成你实际用的 Profile 名。

## 数据怎么动

| 操作 | 磁盘上的实际行为 |
| --- | --- |
| 删除会话 | 整个会话目录 `~/.dsh/sessions/<cwd组>/<会话ID>/` 移入 `~/.dsh/storages/session-manager/trash/<条目>/`，附 `meta.json`（原路径、投影缓存、所属工作区）；再清投影缓存、从工作区账本摘除、归档/置顶集合清掉，并广播 `api-session/removed` |
| 恢复会话 | 原目录搬回原位，投影缓存按 `meta.json` 复原；原工作区还在就重新挂回，否则落到未分组 |
| 删除消息 | 停掉该会话（先 `dispose` 让写缓冲刷盘）→ 备份原日志到 `~/.dsh/storages/session-manager/backups/` → 删掉选中轮次的事件 → **重排 seq 保持连续** → 写临时文件并解析校验 → 原子替换 → 删投影缓存让它从日志重折 |

几个刻意的设计：

- **回收站是移动而不是 `rm -rf`**。豆包工作式的删除应该能反悔，所以默认 30 天可恢复；确需立刻抹掉可设 `DSH_SESSION_MANAGER_HARD_DELETE=1`。
- **单条删除仍保持日志合法**。删除提问只摘 `user/message`，删除回复摘 `assistant/*` + 工具/步骤事件，`turn/start`、`turn/end` 和另一侧消息保留；同一轮两侧都选才整轮摘除。所有分支都会重排 seq，重写后先解析校验再原子替换。
- **多帧 zstd 必须拆帧解压**。DSH 每写一批事件就追加一个独立 zstd 帧，`zstdDecompressSync(整份 buffer)` 只会解出第一帧——照抄这种写法会「读得到标题、一条消息都没有」。这里按魔数 `28 B5 2F FD` 切帧逐个解压再拼接。
- **不手改 `workspace.json`**。工作区记账全部走官方 `detachSession / unarchiveSession / unpinSession`。

## HTTP 接口

宿主端注册在 `ctx.webServer`（前缀 `/__dsh-session-manager`）。直连 loopback 时按 Host + Fetch Metadata + `x-dsh-session-manager` 三层校验；局域网地址或反向代理请求改由 DSH 自己的 `connection.requestRejection(req)` 鉴权，复用 `--host` / `--trusted-host` 与登录 Cookie。判断“是否本机”看真实 socket 地址，不信任可伪造的 `Host` 头——否则局域网客户端发一个 `Host: 127.0.0.1` 就能绕过登录。反代请保留 `Host`、把代理地址加入 `--trusted-host`，并从代理入口完成一次 DSH 登录：

```text
GET  /list                     会话行（标题、工作区、时间、大小、归档/置顶/进行中）
GET  /trash                    回收站条目
GET  /messages?sessionId=…     单会话按轮的消息摘要
POST /delete         {ids}        移入回收站
POST /archive        {ids}        归档
POST /unarchive      {ids}        取消归档
POST /pin            {ids}        置顶
POST /unpin          {ids}        取消置顶
POST /restore        {trashIds}   恢复
POST /purge          {trashIds}   彻底删除
POST /messages/delete {sessionId, messages?:[{turn,role}], turns?} 单条或整轮删除，返回备份文件名
POST /messages/restore {sessionId, backup} 用备份撤销刚才的删除
POST /messages/export {sessionId, turns}   导出 Markdown
```

## 兼容性

- 需要 DSH Web 端（`dsh.client.platform: web`）。**没有任何硬依赖**：`webServer`、`sessionPersistence`、`workspaceRegistry`、`sessions` 全部运行时解析。缺 `webServer` 时插件仍会激活，每 250ms 探测一次（最多 60 秒），web 端一挂载就把路由补上，并在 5 秒后打印中文告警说明原因；缺 `workspaceRegistry`/`sessions` 会降级（归档/置顶按钮报明确错误，删会话照样能挪目录）。这样任何 profile 里插件都至少会加载并说明自己缺什么，不会静默 pending。
- 宿主端 Node 需要带 zstd（Node ≥ 22.15）。不支持的运行环境里会话管理仍可用，消息视图会明确报「当前 Node 运行时不支持 zstd」。
- 行菜单走 `contextMenus` 服务（`inject: ['slots','contextMenus']`）。0.1.4 及以前只声明了 `slots`，`ctx.contextMenus` 取不到、菜单项静默没注册，表现就是「装了没功能」；0.1.5 已修。
- 会话正在跑时不建议重写消息：插件会先停掉该会话再改，改完下次打开就是新内容。
- 局域网直连：`dsh web --host <局域网 IP>`；插件会自动走 DSH 登录 Cookie，未登录返回 401。反向代理：额外加 `--trusted-host <代理域名或 host:port>`，并保留原始 `Host`、携带 `X-Forwarded-*` 头。

## 安装后不生效？一条命令定位

在 **profile 目录**（含 `package.json`、`cordis.yml` 的那层）里执行：

```bash
node node_modules/dsh-session-manager/doctor.mjs
```

它会打印 `DSH_HOME`、所有 profile、每个 profile 里插件的实际版本、`dsh.profile.bundles` 是否同时含 `dsh-session-manager` 和 `@deepseek-ai/dsh-web-app`、前端注入依赖（`dsh-client-locale`/`dsh-client-ui-settings`）能否解析、Node 是否带 zstd，并直接给出结论。最常见的一条是：

```
✗ bundles 缺 @deepseek-ai/dsh-web-app：这个 profile 没有 `webServer` 服务，设置面板与 HTTP 路由都不会出现
```

宿主起来之后，还可以直接问运行时：

```bash
curl -s http://127.0.0.1:<端口>/__dsh-session-manager/health
```

> DSH 0.3 起，web 网关对 loopback 请求也校验登录 Cookie，不带 Cookie 会返回 `401 unauthorized`。先在浏览器登录，再从开发者工具里复制 Cookie，用 `curl -b 'Cookie: <名字>=<值>' …` 访问即可（0.2 及以前 loopback 可直接访问）。

返回里 `ready: true` 表示插件已挂载且服务齐备；`services` 会逐个列出 `webServer`、`sessionPersistence`、`sessions`、`agents` 等是否存在，`hint` 用中文写清缺的是什么。启动日志里还会有一行 `[session-manager] v0.1.35 · DSH <版本> · Node <版本> · webServer=on/off sessionPersistence=on/off · 路由已挂载`——有这行就说明插件代码确实跑起来了；末尾若是「等待 webServer」表示 web 端稍后才挂上，「路由未挂载」则紧跟一条点名 profile 的原因。

## 安装后不生效？先看这四步

插件装进 profile 后，是否出现在 **设置 → 会话管理**，取决于下面四件事，任何一件不满足都会「装了像没装」：

1. **装到了哪个 profile。** `dsh plugin --profile <名字> add dsh-session-manager-<版本>.tgz` 只作用于该 profile。检查 `$DSH_HOME/profiles/<名字>/package.json` 里 `dsh.profile.bundles` 是否包含 `dsh-session-manager`。
2. **这个 profile 有没有 web 端。** `bundles` 里必须有 `@deepseek-ai/dsh-web-app`；只有 `@deepseek-ai/dsh-base` 的 profile（例如自建的精简 profile）里没有 `webServer` 服务，插件的 HTTP 路由和设置面板都无处可挂。0.1.31 及以前这种情况会让整个插件停在 `pending (waiting for service: webServer)`，启动日志只有一行 `1 entry did not activate`，看起来完全没反应；0.1.32 起改为 5 秒后打印明确的中文告警。
3. **重启宿主。** 插件是进程内插件，`dsh plugin add` 之后必须重启 `dsh web`（并在浏览器里刷新一次页面），热插拔不生效。
4. **版本对不对。** 你自己装的是哪个 tgz？`node -e "console.log(require('./node_modules/dsh-session-manager/package.json').version)"`（在 profile 目录里执行）。

最省事的自检：重启后看启动日志里有没有 `did not activate` 或 `pending (waiting for service: …)`；没有的话，再执行

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8127/__dsh-session-manager/list
```

返回 `200` 说明宿主端已挂载，问题只剩浏览器缓存；返回 `403` 是被 Host / 同源校验拦下（用 `localhost`/`127.0.0.1` 访问，别用别的别名）；连不上说明路由没注册。想确认插件是否被加载，也可以在启动时看有没有 `[session-manager]` 开头的日志。

## 实测验证

已在真实运行时 `@deepseek-ai/dsh@0.2.2-rc.5` 和 `@deepseek-ai/dsh@0.3.0-rc.5` 上分别装过一遍（临时 `DSH_HOME`，`dsh plugin --profile web add <tgz>`）：

- 0.1.45 再揪出并修掉 5 类边界问题：① **重命名后撤销被误拒**：删除消息后 5 分钟内只改会话名（DSH 追加一条 `session/title`，没有新消息），旧逻辑按日志总事件数判断「删除后已有新消息」，撤销会被拒绝且新标题丢失；现在只对追加的非标题事件拒绝撤销，纯重命名/结束标记放行，并把最新标题事件带到恢复后的日志里（保留新会话名、事件序号连续、投影同步更新）。② **恢复回收站会话后侧栏出现「未分组 / 未命名」占位行**：`restoreTrash` 以前给客户端发 `api-session/added` 的是裸 id 字符串，而 DSH 客户端按完整 `SessionSummary` 合并，导致 `sessionId` 为 undefined 的幽灵行，真会话在侧栏里消失，必须刷新页面才恢复；现在通过 `sessionController.listState.summarizeCold` 生成完整摘要（含 projections/title），拿不到控制器时也降级发最小完整对象，不再发字符串。③ **中文界面被英文文案覆盖**：DSH 的语言回退链是 `zh → en`，插件注册的 zh 词典为空，所有已翻译的 key 在中文界面都会落到英文；现在注册 key→中文自身的 zh 词典，并补全英文缺的 8 个 key（导出/删除确认/至少保留一条等）及 `未分组`、抽屉「轮」、标签页括号、Toast 关闭/标题、内联导出角色名。④ **抽屉导出选中消息轮次编号 +1**：真实 DSH 日志 turn 从 1 开始，`turn.index + 1` 会把第 5 轮写成「第 6 轮」（只有选中导出走本地 buildMarkdown 命中）；现在按抽屉显示顺序计数，与界面一致。⑤ 其它：宿主「没有第 N 轮对话」错误不再 +1；面板 Toast 的 action 按钮运行中禁用并捕获异常，避免双击并发撤销产生未捕获 rejection，并补上 5 分钟撤销提示与关闭按钮的英文词条。测试 47/47。真实 `0.3.0-rc.5` / `0.2.2-rc.5` 验证：0.3 删除会话→撤销后侧栏立即回到原工作区且标题正确（无占位行）、0.2 同样；0.3 真实重命名后点撤销，第 5 轮助手恢复且标题保留新名字、64 条事件序号连续；抽屉只选第 5 轮助手导出 Markdown 标题为「第 5 轮」；中文界面菜单/面板/抽屉/Toast 全部回到中文。

- 0.1.44 继续边界实验修掉 2 处 Toast 交互问题：① **提示 Toast 盖住撤销 Toast**：删除后在 5 分钟撤销窗口内再触发一条 guard/错误提示（如「至少保留一条消息；要清空请直接删除整个会话」），提示和撤销 Toast 都固定在 `bottom: 46px`，提示会完全盖住撤销条；现在撤销 Toast 在屏时，新的提示自动上移一层（`smx-toast-stacked`，`bottom: 96px`），两条同时可见、各自消失互不影响。② **设置面板里的撤销 Toast 只留 8 秒**：在 设置 → 会话管理 → 消息 抽屉里删除消息后，「已删除 N 条消息 / 撤销」Toast 8 秒就自动消失（后端备份与内联撤销都是 5 分钟有效），稍慢一点就无法从界面撤销；现在面板撤销 Toast 与内联撤销一致保留 5 分钟，并补上「×」关闭按钮（与内联撤销 Toast 一样，可随时手动收起）。另：生成中从面板接口删除命中保护「当前会话正在生成回复，请等本轮结束后再删除消息」（400），HTTP 缺自定义头 / 路径穿越 / 非法备份文件名分别 403 / 400 / 400。测试 42/42。真实 `0.3.0-rc.5` / `0.2.2-rc.5` 验证：0.3 深色/浅色主题下整轮删除→撤销、分叉继承轮删除与继续发送、面板删当前会话即时刷新、并发删除互斥、撤销超时；0.2 整轮删除→撤销与面板删当前会话即时刷新正常。

- 0.1.43 边界实验再修 4 处：① **非 live 会话被删/撤销后发消息报「当前会话已被占用」**：宿主在重写非运行中会话的日志后仍无条件 `persistence.open(id, 'write')` 拿到单写者所有权却无人关闭，之后在 UI 里打开该会话发消息会报 `sessionInUse`（DSH 的 persistence 以 handle.close() 才释放所有权）；现在只有 live 会话才重开写句柄，非 live 仅重写文件。② **设置面板删非当前会话把人切走**：`reloadSessionInPlace` 无条件 `workspace.openSession`，在面板里给另一个会话删/撤销消息时页面直接跳到那个会话；现在记录当前屏幕上的会话（`activeSessionId`），只对当前会话 re-open。③ **跨标签页按过期快照删错消息**：A 页进入多选后 B 页删了一轮，A 页再确认时轮次已整体前移，会删掉另一条（实测会误删下一条）；现在客户端删除请求逐条带 `messageId`，宿主 `messagesOf` 透传后在 `deleteMessagesLocked` 用实时日志校验，过期快照返回「会话内容已在别处发生变化，请重新选择要删除的消息」，不删任何东西。④ **确认文案误报**：选中的提问所在轮没有助手回复时仍写「删除提问会连同该轮回复一起删除」，现在只在确实有回复时显示该括注。测试 41/41。真实 `0.3.0-rc.5` / `0.2.2-rc.5` 验证：非 live 面板删助手后打开该会话发送正常收到回复、该场景撤销正常；面板删非当前会话页面不再跳转；双标签页故意制造过期快照，删除被拒绝且会话内容未变；删除→发新消息→点撤销被拒「删除后已有新消息，撤销会使这些消息丢失，已拒绝撤销」；连续两次删除后继续对话正常；0.2 内联删助手→撤销→继续发送正常。

- 0.1.42 继续实测修掉 5 处问题：① **删除提问的计数与文案**：删除用户提问会连同该轮助手回复一起移除，确认层和 Toast 以前按「勾选条数」显示（说删 1 条、可分别保留）；现在按整轮计算（「将删除 2 条消息（删除提问会连同该轮回复一起删除）」），Toast 也报实际条数；② **全选用户提问的拦截**：以前客户端放行、宿主报红错「删除失败：至少保留一条消息…」，现在确认前直接提示「至少保留一条消息；要清空请直接删除整个会话」；③ **切换会话时选择条残留**：多选模式下新建/切换会话，底部选择条仍停在屏幕底部且保留旧会话的勾选（删除按钮可点，会作用于旧会话）；现在会话变化即退出选择并移除勾选/左侧留白；④ **面板删除不刷新正文**：设置 → 会话管理 → 消息里删除/撤销当前打开的会话后，背后正文仍是旧消息；现在同步走 `reloadSessionInPlace` 原地刷新，且对未加载的会话同样正常；⑤ 面板文案：`row.live` 芯片「当前会话」改为「运行中」（同时有两个活跃会话时不再出现两个“当前会话”）、回收站标签页底部改为「回收站共 N 项」。另外快速连点多条消息的垃圾桶不再丢掉前一次预选。真实 `0.3.0-rc.5` / `0.2.2-rc.5` 验证：用户提问删除（确认层 2 条 / 删除后整轮消失 / 撤销恢复）、全选拦截、切换会话自动退出、面板删除与撤销原地刷新（0.3 与 0.2）、非 live 分叉会话删除后重新打开正常、归档/取消归档、头部按钮切换、`npm test` 35/35。

- 0.1.41 清理整页刷新时代遗留的 localStorage 撤销指针（`dsh-session-manager:undo`）与旧的「刷新后重建 Toast」逻辑：升级后不再在启动时冒出上一版留下的幽灵「已删除 N 条消息 / 撤销」提示，删除/撤销全程只有当前这一次的 Toast。真实 `0.3.0-rc.5` / `0.2.2-rc.5` 复测：消息下方垃圾桶 → 内联勾选预选 → 底部删除 → 确认 → 回复即时消失、无整页刷新、仅一条撤销 Toast → 点撤销即时恢复、无整页刷新。

- 0.1.40 删除消息后不再整页刷新。此前底部操作条删除成功后走 `location.reload()`，页面会闪一下重载；现在改走 `reloadSessionInPlace`（宿主已把 live Session 原地重绑到新日志，客户端 `resync()` 直接把新正文拉回当前页），删除确认后选中的消息立刻从会话里消失，选择条退出，撤销 Toast 保留且撤销同样原地恢复。真实 `0.3.0-rc.5` / `0.2.2-rc.5` 验证：删除前后页面 `window` 标记不变（确认未发生整页刷新）、消息即时消失、撤销即时恢复。

- 0.1.39 修正单条删除按钮的行为以对齐豆包工作网页版：点消息下方的垃圾桶不再立刻删或弹确认层，而是**直接进入会话内多选模式并自动勾选这条消息**（底部条显示「已选 1 条」，可继续追加勾选其它消息；已在选择模式时再点另一条会追加勾选），再由底部操作条的「删除」→ 确认层 → 删除并弹出撤销 Toast。真实 `0.3.0-rc.5` 验证：助手回复垃圾桶 → 勾选该回复并进入内联选择、用户提问垃圾桶 → 勾选该轮、选择中追加勾选显示「已选 2 条」、底部删除 + 撤销恢复；`0.2.2-rc.5` 同样验证进入多选并预选成功。

- 0.1.36–0.1.38 对齐豆包工作网页版的消息交互，并补齐 DSH 0.3 的原地重写。客户端：每条消息的下方操作行里直接提供垃圾桶按钮（用户消息气泡下、助手回复操作行里），点它直接进入会话内多选模式并预选这条消息（豆包网页版行为，不是立刻删除也不是弹确认层），再由底部操作条的「删除」走确认层；多选删除后正文即时更新、Toast 可撤销；「多选消息」不再另开独立浮层页面，侧边栏/头部/右键菜单统一跳到对应会话并进入内联勾选（左侧圆形勾选框 + 底部「已选 N 条 / 复制 / 导出 / 删除 / 退出选择」），旧的 picker 浮层代码与 `conversation.input.overlay` 的 picker 注册已移除；选择栏的位置重测改为 `MutationObserver` + 500ms 轮询，切换会话后勾选框不会消失。宿主端：DSH 0.3 的 `Session` 改为 `Session.fromData(data, { mode })` 并经由 `session.data` 持有事件，旧代码只认 0.2 的 `Session.create(...)`，导致 0.3 上日志文件虽已重写、内存里的 live Session 却仍是旧事件，客户端刷新后仍看到已删消息；现在重写文件后通过 `sessionData.open(id, { mode: 'write' })` 重新打开日志、`fromData` 重建并原地交换 `data/log/surfaceManager/header` 等字段，构造器补写的 `session/end-seed` 会 flush 进日志，同时把撤销保护的 `postSeq` 后移到新长度，否则撤销会被误判为「删除后已有新消息」。真实 `0.3.0-rc.5` 验证：助手单条删除、用户整轮删除、页面即时刷新、撤销恢复、侧边栏右键「多选消息」和头部按钮进入内联勾选、勾选高亮与计数全部通过；`0.2.2-rc.5` 回归见下。测试 34/34。

- 0.1.35 适配 DSH 0.3（cordis 4 客户端）。0.3 起客户端服务如果没写进插件的 `inject`，直接访问 `ctx.contextMenus` / `ctx.locale` 会抛 `cannot get property without inject`，而本插件为了「缺服务也能出设置面板」把 `inject` 收敛成只剩 `slots`——结果 0.2 能显示的右键菜单（多选消息 / 删除 / 更多）在 0.3 上静默消失，英文界面也退回中文。现在可选服务统一走 `ctx.get(name)`，`contextMenus` 未就绪时用 `ctx.inject(['contextMenus'], …)` 子 fiber 等它就绪再注册，不阻塞设置面板。真实 `0.3.0-rc.5` 验证：会话列表/回收站、归档/取消归档、单条消息删除与撤销、会话删除与恢复全部通过；侧边栏右键出现「多选消息 / 删除 / 更多」，头部「更多操作」出现「多选消息」，设置面板及其它 slot 正常。新增 1 项 cordis 4 严格模式回归测试，共 34 项。

- 宿主端加载成功，`GET /__dsh-session-manager/list` 返回 `{"ok":true,"rows":[],"trashCount":0}`；
- 客户端包出现在启动清单里（`dsh-session-manager/client.js`），浏览器加载 200、无 console 报错；
- **设置 → 会话管理** 面板正常渲染，见 `docs/verified-settings-panel.png`；
- 0.1.30 发布前真实回归补三处发布阻断问题。第一，fork 会话的继承切割改为取最后一个 `data.inherited === true` 的 `session/end-seed`，不再被父会话普通 `{}` 标记误导；删除继承轮后标题保留、继续发送正常。第二，删除 fork 后新增的 live 轮会同时带走 `request/header`，而 Agent 的 `requestHeaderLogged` 仍是 true，下一轮 `requestProposal(undefined)` 直接报 `Cannot read properties of undefined (reading 'adapterDefaults')`；现在重绑时同步重置 Session 的 header/context/toolHistory fold 缓存，并按新日志重新设置该标志。真实页面删 live 轮后立即发送已通过。第三，局域网/反代请求原先用 `Host` 判断是否本机，远端伪造 `Host: 127.0.0.1` 可绕过登录拿到会话列表；现在用真实 socket 地址判定，并且 `connection` 服务改为每个请求惰性获取（它在插件 apply 之后才挂载，缓存 undefined 会让所有远程请求 403）。真实 `--host 9.96.116.11` + Nginx 反代验证：局域网带 Cookie 200、伪造 Host 无 Cookie 401、反代带 Cookie 200、无 Cookie 401。
- 0.1.34 发布前审计修复八处。宿主端：一，一个会话解析到多个目录时，若第二个目录移动失败，第一个目录会停在回收站里却没有 `meta.json`——既不在会话列表也不在回收站里，等于静默丢失；现在先写 `meta.json`、每移动一个就更新一次，任一步失败按逆序回滚，回滚失败的 payload 保留在回收站并可恢复。二，`restoreTrash` 完全信任 `meta.json` 里的 `payload`/`original` 路径，被篡改的条目可以把任意目录搬走；现在 `payload` 必须是 `payload-N`，`original` 必须落在 `sessions/` 内，原目录已存在时拒绝覆盖并给出中文说明。三，`delete`/`messages/delete` 的 ID 或轮次全部非法时，过滤后变成空列表并返回 `ok: true, failed: 0`，界面显示「操作完成」而实际什么都没发生；现在直接返回 400。四，读取不存在的会话返回 500，改为 404。五，`.undo.json` 原来在日志替换之后才写，进程若恰好在两者之间崩溃，之后的撤销会失去「删除后已有新消息」的保护；改为替换前写入。六，备份文件名正则比会话 ID 校验更严，含 `.`/`:`/`@`/`~` 的 ID 产生的备份永远不会被清理；两者已对齐。客户端：七，`inject` 把 `contextMenus`、`sessions` 列为硬依赖，但代码里全是可选访问——缺任一服务的 profile 会让整个客户端半边停在 pending，与宿主端此前 `webServer` 的问题同类；现在只剩 `slots`。八，右键菜单「导出 Markdown」失败时提示写的是「删除失败」，已改正。新增 7 项回归测试，共 33 项。
- 0.1.33 把「装了没反应」彻底变成可诊断。`inject` 清空，不再有任何硬依赖：profile 缺 `webServer`、缺 `sessionPersistence`，插件都会照常加载，并在启动日志里打印一行 `v0.1.33 已加载 · DSH <版本> · Node <版本> · webServer=on/off sessionPersistence=on/off …`，缺谁一目了然。新增 `GET /__dsh-session-manager/health`（报告插件版本、DSH 版本、Node 版本、DSH_HOME、9 个服务的 on/off 与中文 hint），根路由也带上 `version`/`services`。新增 `doctor.mjs`：在 profile 目录里 `node node_modules/dsh-session-manager/doctor.mjs` 即可打印每个 profile 的插件实际版本、bundles 是否同时含插件与 `@deepseek-ai/dsh-web-app`、Node 是否有 zstd，并给出结论——这一步常常直接暴露「装的是新包、profile 里跑的却是旧版本」。
- 0.1.32 修复「装上了却完全没反应」这一类最容易被当成安装失败的故障。根因是 `inject` 里把 `webServer` 当硬依赖：`dsh plugin add` 只把插件追加到 profile 的 `dsh.profile.bundles`，而精简 profile 里没有 `@deepseek-ai/dsh-web-app`，于是 `webServer` 永远不出现，整条插件 fiber 停在 `pending (waiting for service: webServer)`，路由不注册、设置面板不出现，宿主只在启动时打一行 `1 entry did not activate`。现在 `inject` 只剩 `['sessionPersistence']`，`webServer` 改为运行时解析：已存在就立即挂载；不存在则每 250ms 探测（最多 60 秒，`ctx.effect` 负责清理定时器），超过 5 秒仍未就绪才打印中文告警点名「当前 profile 可能不是 web 端（缺 @deepseek-ai/dsh-web-app）」，之后补挂成功再打印「webServer 延迟就绪」。真实回归：无 web-app 的 profile 启动后能看到该告警且不再 pending；正常 web profile 启动日志干净无告警、`/__dsh-session-manager/list` 200。
- 0.1.29 发布包瘦身：不再把 4MB 的历史验证截图塞进 npm 包，README 中的截图改为指向 GitHub 原图，安装包只剩运行代码、语言包和图标。
- 0.1.28 收尾发布前回归，修复三类隐蔽问题。第一，Host 校验原先用 `127.` 字符串前缀，`127.attacker.example` 这类解析到本机的域名可以绕过；现在只接受完整的点分四段 loopback 地址，`127.attacker.example` 与 `127.0.0.1.attacker.example` 都返回 403。所有变更请求还额外要求 `x-dsh-session-manager: 1` 自定义头，跨站表单无法携带，形成 Host、Fetch Metadata、自定义头三层防护。第二，删除后的轮次重编号原本递归改写所有名为 `turn` 的字段，会篡改工具返回 JSON 里恰好同名的普通数据；现在只改事件顶层结构字段，`tool/result.meta` 等不透明载荷保持原样。第三，删除/撤销后写回的标题投影补齐了侧栏排序用的 `sessionListMetadata.lastPromptAt`，游标从“事件数量”改为“末事件 seq”，避免缓存越过日志尾部；种子会话还会按 `session/end-seed` 的新位置重算继承切割。真实页面验证：UI 删除首轮后标题仍在、侧栏时间不倒退；`127.attacker.example` 与缺少自定义头的 POST 均 403。
- 0.1.27 修复两个发布级问题：一是插件的 HTTP 路由只检查 `Sec-Fetch-Site`，没有校验 `Host`，`Host: evil.example` 仍能读取列表甚至删除消息，存在 DNS rebinding 风险；现在只接受 loopback、`localhost`、`::1` 或 DSH 实际绑定地址，其他 Host 返回「拒绝非本机 Host 请求」。二是删除消息会同时清掉标题投影缓存，导致会话在侧栏从真实标题变成工作区名「demo」，直到下一轮才恢复；现在重写后写回一个仅含标题的最小投影，删除首轮立即仍显示原标题，页面也能正常加载和继续发送。
- 0.1.26 增加会话级互斥：同一会话的删除/撤销同时只允许一个执行，第二个请求返回「同一会话正在执行另一个删除或撤销操作，请稍后再试」。此前两个并发删除会同时读旧日志，一个成功、另一个报 `Cannot read properties of null (reading 'close')`；更危险的是按旧轮次索引提交第二个请求会误删别的轮。真实页面同时发两个删除验证：一个成功、一个被明确拒绝，最终只剩 A/C/D，轮次 1/2/3 正常。
- 0.1.25 增加生成中保护：会话正在流式生成回复时，拒绝消息删除与撤销，避免重写日志和正在进行的请求抢占同一份会话状态。真实页面用慢速 Mock 验证：生成中点删除返回「当前会话正在生成回复」；生成结束后普通删除、继续发送均正常。
- 0.1.24 加固消息删除备份：时间戳改为毫秒级，避免同一秒两次删除互相覆盖备份；撤销成功或超时后同时清理 `.undo.json`；撤销恢复路径也清空 Session 的派生消息缓存，避免撤销后下一次请求仍读旧 transcript。
- 0.1.23 修复「`/compact` 后删除首轮 → 同进程继续发送」时模型请求仍带已删内容、且缺少刚发消息的问题。根因是 Session 的 `deriveMessages()` 有派生消息缓存，只看 `contentGeneration`；重写日志并重绑 SurfaceManager 时 generation 可能不变，请求继续用删除前的 transcript。现在重写后同时清空 `derived` / `derivedNodes` / `derivedGeneration`，并保留 0.1.22 的投影与 Agent 轮次同步。真实页面验证：PING16 发送 A/B → `/compact` → 删除首轮 A → 发送 C，模型请求只剩 B 和 C，助手正确回复 C，不再回显 B。
- 0.1.22 修复删除后 `/compact` 的深层状态残留：删除只重绑了 Session 事件数组，TokenMeter 的 fold、Agent 的 turnBoundary 投影和 ReactLoopAgent 的 `lastTurn` 仍停在删除前，导致压缩后 `turn/start` 从 2 跳到 4，宿主重启报 `turn/start does not open the expected turn`；页面底部也残留「3 轮 3 步」。现在重写后清空该 Session 的全部投影缓存，并按重编号后的日志同步 Agent 的轮次计数器。真实页面验证：删中间轮 → `/compact` → 继续发送 → 宿主重启，历史正常加载，日志轮次连续为 1/2/3。另修复撤销会整份回滚备份、把删除后新发送的消息一起丢掉的问题：删除时记录 postSeq，若之后已有新事件则拒绝撤销并提示「删除后已有新消息」，不再静默丢数据。
- 0.1.21 改回不卸载活会话：删除前 flush，重写后把同一个 Session 对象原地重绑到重编号事件数组，避免 Web 客户端持有的 RPC/Agent 句柄失效。0.1.18~0.1.20 卸载 session/agent 后，页面即使重载也拿不回旧句柄，发送消息会静默无响应或跳 seq。
- 0.1.20 只删除助手回复时保留 step/start、step/end。0.1.19 把 step 边界一并删掉，留下 user 与 system/message，DSH 重载时报 `system/message does not match an open turn and step`。
- 0.1.19 删除成功后自动重载页面，并把撤销凭证写入 localStorage，重载后恢复 5 分钟撤销 Toast。0.1.18 已移除旧 session/agent，但旧页面的 RPC 绑定仍指向已删除对象，继续发消息会静默无响应；重载后由新页面从重写后的日志重建会话。
- 0.1.18 删除时同时移除 Agent 注册表里的同一 session。只删 session store 会让旧 Agent 保留压缩前的 seq 高水位，删除后继续发消息时新事件从旧序号开始，DSH 报 `session event stream skipped seq N`。
- 0.1.17 修复手动 `/compact` 后再删除命中摘要的消息时，`command/done.sourceEventSeq` 仍指向被移除的摘要导致 DSH 重载报 `SessionFormatError: command sourceEventSeq must name an earlier event`。删除压缩摘要时连同对应的 `command/run` / `command/done` 一起移除；重编号时同步重映射 `sourceEventSeq`、`sourceEventSeqs`、`shadowedSeqs` 和 `surfaceOp`。
- 0.1.16 删除窗口改为 5 分钟：备份超过 5 分钟后无法恢复，后台定时清理；行内「撤销」Toast 同步保留 5 分钟并带关闭按钮。删除消息时若命中已压缩摘要，整条摘要及对应替换节点失效（原消息仍在日志里，保留消息不会丢）；撤销仍用整份备份还原，包括摘要。
- 0.1.15 修复真实 DSH 会话删除后正文报 `delivery throughSeq must precede its marker` 的问题：删除消息重写日志时，DSH 的 `session-log-deepseek/delivery-accepted` 运行态标记也带有序号引用，原先只重排事件自身 `seq`，标记里的 `throughSeq` 变成悬空值，刷新正文即失败。现在重写时直接丢弃这类运行态标记，保留全部对话事件。新增对应回归测试。同时把行内删除后的「撤销」Toast 改到 body 级，避免选择条卸载时一并消失；撤销按钮固定为亮蓝色，不再被深色变量解析成近黑色。深色模式不再只依赖 `prefers-color-scheme`，改为识别 DSH 的 `data-ds-dark-theme` / `data-ds-theme-source="dark"`，选择条、确认层和选中阴影在应用内切深色时同步变暗。
- 0.1.14 行内勾选增加豆包式选中阴影框：选中消息外包一层浅蓝底、1px 品牌色圆角边和柔和投影，未选中不显示；深色模式同步换成半透明深色底与深投影。选择条和左侧圆形勾选保留。
- 0.1.13 修复深色模式下底部「已选 N 条 / 复制 / 导出 / 删除」选择条仍是白底的问题：选择条与确认弹层一样挂在 portal 外，深色变量没有作用到 `.smx-inline-bar`。真实深色主题下复测，选择条、确认层与「删除」按钮均正确切换为深色/红色。
- 0.1.12 修复应用内确认层在 portal 外取不到 `--smx-error` 导致「删除」按钮不是红色；修复消息抽屉删除/撤销后底层对话正文不刷新、必须手动刷新页面的问题。四轮会话复测取消、删中间轮、删单侧提问/回复、孤立消息自动整轮移除、删末轮、删空拦截、刷新持久化、抽屉单删与撤销均通过。
- 0.1.11 单条消息删除 + 应用内确认层：删除不再使用 `window.confirm`；勾选提问/回复可分别删除，同一轮两侧都选才整轮移除；删除后选择条立即退出，正文在后台重载。真实页面复测单删提问、单删回复、取消、删空拦截、刷新持久化均通过；修复了只传 `messages` 时宿主仍强制读取 `turns` 导致的「缺少轮次列表」。
- 0.1.10 行内删除改为**原会话原地重写**：不再 fork、不出现 `(1)` 分支，会话 ID / 标题 / 侧栏位置保持不变；删除后前端 `resync` 同一会话并清掉旧投影行，正文、轮次统计和标题一起刷新。真实页面复测：删首轮、删末轮、取消确认、单轮拒删、刷新后持久化均通过。
- 0.1.5 在真实页面确认 `ctx.contextMenus` 可用（`menus:true`），会话行菜单的「多选消息 / 删除 / 更多」得以注册。
- 0.1.6 用真实 GLM-4.7-Flash 会话跑通全链路：会话行菜单（含 更多 子菜单）、对话头「选择消息」、消息面板勾选/复制/导出、删整轮 + Toast 撤销、批量删会话进回收站、回收站恢复。截图见 `docs/verified-*.png`。
- 同时修了三处实测才暴露的问题：消息面板被输入框的 `transform` 容器裁在底部（改用 portal 挂到 body）、面板与 Toast 缺少 `translate`/层级导致点了没字、投影缓存 v7 的标题读不到（`record.rows`）。

## 开发

```bash
npm install        # 只为测试装 react / react-dom
npm test           # 26 项：宿主路由/重写/恢复/客户端渲染与交互
```

- `index.js` — 宿主端：会话索引、回收站、消息折叠/重写、HTTP 路由
- `client.js` — 浏览器端：`window.__ModuleLoader__.load` + React，无构建步骤
- `test/host.test.mjs` — 真造多帧 zstd 日志，跑删除/重写/恢复
- `test/client.test.mjs` / `test/client-flow.test.mjs` — react-dom/server 渲染 + jsdom 里点完「选中 → 确认 → 删除」全流程

## 已知边界

- 消息删除会改变历史，已经派生的模型上下文不会自动重算；正在进行的会话会先被停掉。
- 会话 ID 必须是文件系统安全的形式（`[A-Za-z0-9][A-Za-z0-9._:@~-]*`），DSH 生成的 ID 都满足。
- 备份目录不会自动清理，长期使用请偶尔手动清空 `~/.dsh/storages/session-manager/backups/`。

## 许可证

以 **GNU Affero General Public License v3.0 或其更新版本（AGPL-3.0-or-later）** 发布，全文见 [LICENSE](LICENSE)。

- 可自由使用、修改、再分发，包括商业用途。
- 分发修改版，或把它作为网络服务对外提供时，必须以 AGPL 公开完整对应源码，并保留版权与许可证声明。
- AGPL 第 13 条：通过计算机网络提供本插件服务时，使用方有权获取对应源码——本仓库即源码出处。
- 不提供任何担保。

## English

A DSH (DeepSeek Harness) plugin that brings Doubao-Work-style conversation handling to DSH: delete conversations for real (into a 30-day recycle bin that can restore them), and batch-manage messages inside one conversation.

- **会话管理** lives in Settings with two tabs: all conversations (search, filter, multi-select with Shift-range/select-all, batch delete/archive/unarchive/pin, TSV export) and the recycle bin (restore, purge, empty).
- **Messages** opens per conversation: turns are listed with question, answer, time and tool-call count; select any and copy, export Markdown, or delete. Deleting removes the whole turn, rewrites and renumbers the JSONL log, keeps a timestamped backup, verifies the new artifact by re-parsing it before replacing the original, and drops the projection cache so the next read refolds from the log.
- Session deletion moves the session directory into `~/.dsh/storages/session-manager/trash/` with a `meta.json`; workspace accounting goes through the official `detachSession / unarchiveSession / unpinSession` methods only.
- Multi-frame zstd is split by the `28 B5 2F FD` magic before decompression — decompressing the whole buffer would silently return only the first batch.

Install: `dsh plugin --profile web add dsh-session-manager` (or a local path), then restart `dsh web` and open Settings → 会话管理.

License: AGPL-3.0-or-later (see [LICENSE](LICENSE)). Redistributing a modified version, or serving it over a network, requires publishing the complete corresponding source under the same license.
