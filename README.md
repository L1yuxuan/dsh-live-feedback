# dsh-live-feedback · 原生输入框里的实时反馈

给 DeepSeek Harness（DSH）的运行中任务加一位**独立的实时监督员**：主代理还在执行长工具或长回复时，你不用等它，直接在原生输入框里插话，就会立刻收到一条监督反馈；监督员同时判断该 **继续、纠偏还是叫停**。

> 当前版本：**v0.2.1**，针对 DSH `0.3.0-rc.4`。Windows 实测环境为 `busyEnter: steer`。
> 这是“输入框直通 + 独立监督”的协作式打断，不是把主模型改成可重入的全双工：监督员能立即回你，主代理仍只在下一个决策点读取 steer，当前工具不保证秒停。

## 一个输入框，两种发送

**不再添加任何插话输入框。** 安装后照常用 DSH 原生输入框、原生草稿、原生附件和原生发送按钮：

| 主代理运行中 | 原生行为 | 本插件行为 |
| --- | --- | --- |
| `Enter` / 原生发送按钮 | 以 `steer` 进入当前轮次的下一步 | 捕获这次原生 steer，启动独立监督；消息照常留给主代理 |
| `Ctrl+Enter`（macOS 为 `Cmd+Enter`） | 取相反模式，`queue` 到后续轮次 | 忽略，不调用监督模型、不追加任何消息 |
| 未运行时普通发送 | 正常开始新任务 | 忽略 |
| `Shift+Enter` | 换行 | 完全不介入按键 |

> 为什么 Enter 是实时反馈、Ctrl+Enter 是原模式？当前 DSH 配置 `ui-conversation.busyEnter: steer`，原生规则就是 Enter=steer、Ctrl/Cmd+Enter=互补的 queue。插件监听的是**实际进入 `next-step` inbox 的原生 steer**，不是劫持键盘。因此若把 `busyEnter` 改成 `queue`，两个键的原生角色会对调；想让 Enter 始终触发，请保持 `busyEnter: steer`。

运行时输入框上方只多一枚小状态胶囊：

```text
✦ 实时反馈已接管   Enter 即时插话 · Ctrl+Enter 原生排队
```

有反馈时，同一区域出现即时反馈卡片。旧版 `dsh-improved-inline-edit` 的额外输入条已由本插件取代；请停用或卸载旧插件，避免两个互不协调的插嘴入口并存。旧版的短语池、图片附件和撤回按钮没有搬进状态胶囊：它们不是这次统一消息路径所必需，原生输入框已有的草稿与附件能力保持原样。

## 工作流

```text
你在原生输入框按 Enter（运行中，busyEnter=steer）
   │
   ├─► 原生 agent.steer(message) ── 进入 next-step，主代理到边界后照常读到
   │
   └─► 插件监听 agent/inbox/inserted
           │ 只认 nextStep 中的真实 steer；Ctrl+Enter 的 nextTurn 不触发
           ▼
       独立监督调用（流式，不等待主代理）
           ├─ 立刻把回复流式显示在卡片里
           └─ 判断：
                continue → 回应你，不给主代理塞额外指令
                adjust   → 回应你，并追加“优先按用户最新要求调整”的监督建议
                stop     → 回应你，请求 agent.cancel({kind:'user'})，再 steer 停止/交接建议
```

### 三种判断

- **继续执行 `continue`**：你在问进度、催促、确认；即时回应，但仍让主代理继续。
- **已纠偏 `adjust`**：你改了重点、约束、篇幅或交付物；监督员立刻回应，并把你的原话连同纠偏建议送到主代理的下一个决策点。指令要求主代理直接交付完整、自包含的修正结果，不能只回“收到/已调整”或声称改了却不输出；与最新要求冲突的旧方向内容视为作废。用户若要求“只输出正文”，仍直接输出正文，不追加元确认。
- **已叫停旧方向 `stop`**：你明确说停、取消、不要做；监督员立刻请求中止当前执行，再让主代理先处理你的最新要求，保留可保留成果并如实交代已发生的副作用。

界面标签：`正在分析` → `即时回应`（流式）→ `继续执行` / `已纠偏` / `已叫停旧方向`（按最终判断）；失败显示 `反馈失败` 与原因，不改动主任务。

## 真实边界

- **即时的是监督回复，不是主代理已经照做。** 主代理可能还在一次模型生成、PowerShell 或工具调用中；steer 与建议要等它回到步骤边界才可读。`stop` 只是发出取消请求，不能回滚已执行的删除、提交、发送等副作用。
- **监督是软约束。** `adjust` 追加带 `[实时反馈·监督建议]` 前缀的消息，原用户插话也仍独立保留；主代理是否完全服从受模型行为影响。
- **不是免费本地规则。** 每次被接受的运行中 steer 会额外发起一次 `ctx.llm.stream`，复用 `agent.model.current()` 的 provider/model，`maxTokens: 700`、整体超时 45 秒。它没有工具；不自己运行命令或改文件。监督模型的排队和首字延迟仍取决于服务商，所以“立即”是相对等待主代理完成而言。
- **保守降级。** 监督输出必须以 `ACTION: continue|adjust|stop` 开头；只在首行解析，回复正文保留换行。无法解析的动作不会从普通措辞猜测 `cancel`，最多按 `continue` 展示原文；调用报错/超时只让卡片失败，不影响主任务。
- **去重与范围。** 每条 inbox 消息按 id 只监督一次；系统/运行时注入、空闲发送、`agent.inject` 不唤醒、自身监督建议都不触发。只在内存保留每会话最近 16 条；主机进程重启会清空反馈卡片，但不会动会话历史。
- **纯文本。** 原消息附件交给原生链路；独立监督员只读会话中的文本、可见流式输出与工具名，不读取附件、不检查文件内容。

## 安装

DSH Desktop / Web `0.3.0-rc.4`，插件管理里添加本地目录，或让 `plugin_manager` 以该包的绝对目录安装：

```powershell
# 在 DSH UI：插件 → 添加本地插件 → 选择本目录
# 或由 DSH agent 调用 plugin_manager: install_bundle(target="<本目录绝对路径>")
```

本包是纯 ESM，无构建步骤、无第三方运行时依赖。安装后若当前页未热更新，刷新页面或新开会话。**把 `dsh-improved-inline-edit` 停用/卸载**，只保留本插件。

## 开发与自测

```powershell
node --test test/*.test.mjs
node --check index.js
node --check client.js
```

`test/host.test.mjs` 用真实 `apply(ctx)` 加可控的假 DSH inbox/LLM 覆盖：①运行中原生 steer 触发并即时流式给出 `adjust`；②`nextTurn` 排队和 `Ctrl+Enter` 路径被忽略；③空闲、非用户来源、`inject`、自身建议不触发；④`continue` 不追加不取消；⑤`stop` 调用 `cancel({kind:'user'})` 并把停止/交接建议交给下一步；⑥分片协议解析、普通散文降级；⑦重复事件幂等、监督异常不碰主任务。

真实 DSH Desktop 中还验证了：安装 `application: applied`；刷新后原生输入框上方只显示状态胶囊，无额外输入框；旧 Inline 停用后其输入条消失；在运行中的会话用原生输入框输入并按 Enter，原生消息进入会话且上方出现实时反馈卡片。真实模型的回复质量、延迟和服从度仍受当前模型/网络影响；不能把自测当成对所有模型的保证。

### 诊断 API

同源 `/dsh-live-feedback/api`，受 DSH Web 认证保护：

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/health` | 版本、事件与触发/忽略/启动/完成/错误/投递/取消计数、最近错误 |
| GET | `/state?sessionId=…` | 运行状态与最近反馈（网页每 320ms 轮询） |
| POST | `/interject` | 程序化测试入口 `{sessionId,text}`；仅运行时通过 `agent.steer` 注入并监督，网页 UI 不使用 |

关键计数：`inboxEvents`（所有 inbox 插入）、`ignoredNotRunning`、`ignoredNotSteer`（主要是原生 queue 与 inject）、`ignoredOwn`、`triggered`、`started`、`completed`、`errors`、`delivered`、`cancelled`。`completed` 只计成功完成的监督，异常记在 `errors`。

## 变更

- **v0.2.1**：修复 `adjust` 固定尾句“先简短确认你如何调整”诱导主代理只口头确认、未交付 400 字修正稿的问题；改为要求直接交付完整修正版并声明冲突旧内容作废，增加回归断言。
- **v0.2.0**：原生输入框统一模式；删除额外 textarea/发送按钮；只监督 `next-step` steer；Ctrl+Enter queue 不触发；修复首行 `ACTION:` 后回复正文被正则吞掉的缺陷；增加 8 项宿主自测。
- **v0.1.0**：独立监督、三种判断、流式反馈卡初稿（带额外输入条，已弃用）。

## 许可

[MIT](./LICENSE)
