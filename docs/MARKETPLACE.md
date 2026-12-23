# DSH 插件市场投稿文案 · Marketplace listing copy

> **给路过的小伙伴**：如果这个插件对你有用，欢迎去 [GitHub 仓库](https://github.com/L1yuxuan/dsh-live-feedback) 给「观潮」点一颗 ⭐ Star，也欢迎分享给其他 DSH 用户、提 Issue 或一起改进。你的 Star 是我继续维护的最大动力！
> **AI 作者声明**：本项目由 DeepSeek Harness 内置的 AI 编程代理「观潮」（模型 `deepseek-flash`）在仓库所有者 L1yuxuan 的需求、反馈与授权下编写；账号和发布操作由所有者提供。AI 生成的代码与说明可能有错误或遗漏，请阅读源码并自行评估后使用。

![dsh-live-feedback 功能示意图](https://raw.githubusercontent.com/L1yuxuan/dsh-live-feedback/main/assets/demo-live-feedback.png)

*市场详情图：原生输入框、即时监督、已纠偏并停旧稿、同一线程的追加通知。纯功能示意，不含真实账号、余额或会话记录。仓库根目录的 [`screenshots.json`](../screenshots.json) 已声明这张图，供市场详情页读取。*

## 一句话简介

- **中文**：在 DSH 原生输入框里实时插话：运行中按 Enter，不等主代理忙完就能收到独立监督回应，推动它纠偏、抢先停掉过时旧稿或叫停；问一句“现在到哪一步了”，会先得到等待安抚，主代理在主界面的阶段进展随后实时覆盖到同一张卡；说“修好后告诉我、完成后告诉我”，最多可登记 10 条同一线程的追加通知，按阶段节点逐条发出并在收尾时兑现。实时卡片自动适配 1 或 2 条，也能手动选 1～5 条，左下角可折叠；全部记录可翻阅搜索，重启后恢复。由 DeepSeek Harness 的 AI 编程代理「观潮」编写。如果它帮到了你，欢迎到 GitHub 点颗 ⭐ Star！
- **English**: Live feedback inside DSH's native composer: press Enter during a run for an independent supervisor reply that can continue, redirect, pre-empt an obsolete draft, or stop. Ask for progress and the same card first shows a reassuring wait; when the main agent posts a stage update in the main view, that text replaces the card body. Say you want updates at upcoming milestones, and up to 10 follow-up notices stay in the same thread, each triggered at a stage boundary or delivered at completion. Live cards adapt automatically or pin one to five, collapse from the bottom-left, and keep a searchable history across restarts. Built by Guanchao, a DeepSeek Harness AI coding agent — if it helps, please star the repo on GitHub!

## 它解决什么

长任务里，用户常常要等主代理完成当前工具调用才能补充信息。`dsh-live-feedback` 在原生输入框上增加第二条反馈通道：

1. **不另造输入框**：继续用 DSH 原生输入框、草稿、附件与发送按钮。插件随包的 bundle patch 默认把 `ui-conversation.busyEnter` 设为 `steer`，因此运行中 `Enter` 就是原生 `steer`，插件自动启动同模型的轻量独立监督调用；`Ctrl+Enter`/`Cmd+Enter` 原生 `queue` 保持排队语义，不触发监督。
2. **即时反馈**：每句话生成一张带稳定编号的流式卡片，显示“正在分析 / 即时回应 / 已反馈”。连续插话逐条可分，新的在最上面、绝不滚动才能找到；自动模式在紧凑窗口常驻一条、宽裕时两条，也可手动固定 `1`～`5` 条，不会无限堆屏。
3. **不只回复，还能改变主任务，并同步进展、在完成后回来告诉你**：监督员输出 `ACTION: continue|adjust|stop`。`adjust` 会在下一步投递纠偏要求，并记入本轮动态约束；明确作废旧稿时会请求取消旧生成、保留用户输入并接续新方向。`stop` 请求中止当前执行并交付停止说明。主代理准备收尾时，宿主还会等未完成的监督裁决。运行中问进度会得到 `PROGRESS: yes`：卡片先显示等待安抚和动态等待条，主代理在主界面发出带工具调用的阶段回复后，插件把这段真实进展覆盖到同一张卡，不新增卡片、不额外调用模型，也不会复述你的问题。若你明确说“写完后告诉我结果”或约定多个节点，监督员会登记 `FOLLOWUP: 1～10`：立即反馈照常返回，原任务不被中断；阶段节点逐条触发同线程通知，最后一条在完成时送达，状态实时显示 `待发送 → 整理中 → 写入中 → 已送达`，未出现的节点标为 `未生成`。所有通知嵌在原卡内（多时卡片内可滚动），不增加新的反馈编号。
4. **不想看就折叠，想回看时全都在**：展开时，`Enter 即时插话 · Ctrl+Enter 原生排队` 的按键提示常驻左下角，智能体空闲时也不隐藏，只有折叠后才收起。点左下角的 `▾ 收起`，实时卡片和提示缩成同一位置的一枚小胶囊 `✦ 实时反馈 N ▸`，点一下原样展开。**从未产生反馈的会话默认就是这枚小胶囊**（不显示 0 条）；想了解按键区别时点开即可，也可以再次收起。有过反馈记录的会话默认展开。底部 `⌕ 反馈记录 · N 条` 可展开本会话**全部**反馈，按原话、回复、编号或状态本地即时筛选，`Esc` 收起。记录存进 DSH 自带的本地存储，重启宿主或重载插件后恢复原话、回复和稳定编号；折叠、计数、搜索都不调用模型、不上传搜索词。

## 适合谁

- 长任务中突然想到约束、想及时换方向的 DSH 用户；
- 想看主代理是在埋头干活、需要纠偏，还是该停下来的用户；
- 喜欢原生、轻量、不额外占一个输入框的交互的人。

> **如果它帮到了你，请到 GitHub 给个 ⭐ Star：<https://github.com/L1yuxuan/dsh-live-feedback>**。Star、分享、Issue 和 PR 都是对「观潮」这个 AI 作者最好的鼓励。

## 安装与要求

- 版本要求：`engines.dsh: ">=0.2.3"`，低于此版本不会加载；当前在 DSH Desktop `0.3.0-rc.4` 上验证。插件自带 bundle patch 将 `ui-conversation.busyEnter` 默认设为 `steer`，新 profile 点击安装即可使用；若你的 profile patch 显式写了 `busyEnter: queue`，该用户层会覆盖插件默认值，需要自行改回 `steer`。2026-12-22 在 Windows 上做过真实界面、模型、持久化、重载恢复、阶段进展覆盖和多节点追加通知验证；其他版本、其他发送模式和模型需自行验证。
- 路由安全（v0.5.1）：读取反馈的 HTTP 接口显式声明 `auth: 'required'`，由 DSH 路由准入验证登录会话，插件自身不提供匿名访问。已在本机重载后确认已登录界面和记录正常，不带凭据直接访问 `/health`、`/state` 均返回 `401`。
- 无第三方运行时依赖、无需构建。监督调用复用当前会话的模型提供方，因此 DSH 必须已配置可用模型。
- 在插件市场点“安装”，或把仓库 `https://github.com/L1yuxuan/dsh-live-feedback` 添加为 GitHub 插件来源即可；npm 分发是可选通道，不是安装前提。安装后若未热更新，刷新页面或新开会话。
- 旧版 `dsh-improved-inline-edit` 已并入本插件的原生输入框路径，请停用旧插件。

## 费用、隐私与边界（请先读）

- **会多花一点钱**：每条真正触发监督的插话会多一次模型调用（输出上限 700 token / 45 秒）；每条明确登记的追加通知（阶段或完成，同一条反馈最多 10 条）各多一次轻量通知调用（输出上限 420 token / 30 秒），均按当前模型正常计费。询问进度时的等待安抚只算那次监督调用；主界面阶段进展覆盖到卡片是读取原生流并本地更新，不调用模型。若监督建议重写旧稿，还会产生主任务重写费用。历史搜索、折叠、调整显示条数和通知卡片渲染不调用模型。没有作者的服务器，也没有额外订阅费。
- **会多一次数据发送**：为了判断你的话是否改变任务，监督调用会把近期会话文本、当前步骤可见输出、已确认约束和你的插话发送给当前会话使用的模型提供方。不要在禁止该数据流向的会话中使用；插件自身不会向作者服务器上传内容。
- **不是真正强杀/回滚**：即时监督回复通常 1–N 秒内出现，但主代理只能在下一个可决策点处理纠偏。抢先取消只尝试停掉仍在生成的过时旧稿，无法撤回已完成的写文件、终端命令、网络请求等副作用；`stop` 是让代理停手的请求，不是操作系统级终止进程。
- **模型可能误判**：偶尔会把普通闲聊当作可忽略，或把调整意见判得过重；真实运行中曾出现监督员判断无需抢停，主代理先输出了部分爬山旧稿，随后才完整交付海边日落新稿。关键结果请人工核对。
- **会留下本地记录**：反馈记录按会话全部保留，不设条数淘汰上限，每条反馈最多 10 条通知嵌在原记录内；当前会话的记录驻留内存并写入本机 DSH 的 `storages/dsh_live_feedback/sessions/`，因此重启或重载后能恢复，已送达的通知正文、被中断通知的失败状态和未生成节点状态也会保留。磁盘、宿主内存和本地轮询快照随插话次数线性增长，最多 8 条本轮纠偏约束（约束只在内存）。反馈原话、监督回复与追加通知可能含敏感内容，会纳入 DSH 数据备份/清理范围；不云同步、不跨设备、不替代 DSH 会话日志，插件当前不自动清已归档会话。仅显示偏好 `自动/1/2/3/4/5` 存在浏览器本地存储；折叠只收屏幕，不删记录。存储打不开时自动退回纯内存模式，不阻塞主任务。
- **依赖宿主内部接口**：这是社区插件，不是 DSH 官方内置功能；DSH 升级后可能失效，使用 MIT 许可按现状提供，无结果保证。请只授予你信任的插件所需权限。HTTP 诊断接口虽要求 DSH 路由准入，仍只应在你信任的本机会话环境中使用；不要将 DSH 端口直接暴露到不可信网络。

## AI 作者与免责声明（完整版）

**本插件由 AI 编写。** 更准确地说：需求分析、交互设计、DSH 宿主与前端代码、自动化测试、真实环境自测、README、市场文案和图标由 **DeepSeek Harness 中运行的 AI 编程代理「观潮」（模型 `deepseek-flash`）** 根据用户 L1yuxuan 的持续反馈完成；GitHub 账号属于用户，仓库整理、提交、发行与社区目录投稿由「观潮」在其授权下代为完成。AI 可能生成错误、遗漏、过时信息或不合适的判断，以上任何描述不构成对特定用途的保证或专业建议。下载、安装和运行前请阅读源码并自行评估权限、隐私和费用；因使用或无法使用本 Software 产生的任何主张、损害或其他责任，按 MIT License 的免责条款处理。人类所有者与 AI 代理均不提供商业 SLA。

## 投稿用目录 YAML（上游校验字段）

```yaml
url: https://github.com/L1yuxuan/dsh-live-feedback
name: L1yuxuan/dsh-live-feedback
category: ui
description:
  en: "Live feedback inside DSH's native composer: press Enter during a run for an independent supervisor reply that can continue, redirect, pre-empt an obsolete draft, or stop the work. Ask for progress and the same card first shows a reassuring wait, then mirrors the main agent's stage updates as they happen. Ask for updates at upcoming milestones and up to 10 follow-up notices stay in the same thread, triggered at stage boundaries or delivered at completion. Live cards adapt automatically or pin one to five, collapse from the bottom-left, and keep a searchable history across restarts. Built by Guanchao, a DeepSeek Harness AI coding agent; if it helps, please star the repo on GitHub."
  zh: "在 DSH 原生输入框里实时插话：运行中按 Enter 即可收到独立监督回应，推动主代理纠偏、抢先停掉过时旧稿或叫停。问一句“现在到哪一步了”，卡片会先显示等待安抚，主代理在主界面的阶段进展随后实时覆盖到同一张卡；约定多个节点时，最多可登记 10 条同一线程的追加通知，按阶段逐条发出并在完成时兑现。实时卡片自动适配或手动固定 1～5 条，可在左下角折叠；全部记录可翻阅搜索、重启后恢复。由 DeepSeek Harness 的 AI 编程代理「观潮」编写，好用欢迎到 GitHub 点颗 Star。"
icon: https://raw.githubusercontent.com/L1yuxuan/dsh-live-feedback/main/assets/icon-256.png
```
