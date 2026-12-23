// dsh-live-feedback — host half.
//
// Two paths work together:
//   1. An independently streamed supervisor call answers the user NOW, while the
//      main agent may still be inside a long model/tool call.
//   2. Its verdict (continue / adjust / stop) is enforced by the plugin:
//      "adjust" can either pre-empt obsolete work or be merged at the next step;
//      "stop" cancels.  Confirmed corrections become turn-scoped system-level
//      constraints, and a turn-stopping barrier waits for in-flight verdicts
//      before the main agent is allowed to become idle.

import { randomUUID } from 'node:crypto'

export const name = 'dsh-live-feedback'
export const version = '0.5.1'
export const inject = ['webServer', 'agents', 'storageDomain']

const VERSION = version
const API_PATH = '/dsh-live-feedback/api'
const OWN_PREFIX = '[实时反馈·用户插话] '
const DIRECTIVE_PREFIX = '[实时反馈·监督建议] '
const OLD_INLINE_PREFIX = '【修改要求｜请基于当前任务继续执行，不要改变任务目标】'
const SUPERVISOR_TIMEOUT_MS = 45000
const NOTIFICATION_TIMEOUT_MS = 30000
const MAX_NOTIFICATION_CHARS = 1800
const MAX_NOTIFICATIONS = 10
const MAX_CONSTRAINTS = 8
const MAX_CONSTRAINT_CHARS = 4000
const CONSTRAINT_SECTION = 'dsh-live-feedback:active-constraints'
// Optional integration with DSH's built-in durable storage. If the host lacks
// this service the plugin stays fully usable in memory-only mode.
// Storage backend identifiers are SQL-safe slugs: lowercase ASCII, digits and
// underscores only (no hyphens).
const HISTORY_DOMAIN = 'dsh_live_feedback'
const HISTORY_TABLE = 'sessions'
const HISTORY_SCHEMA = {
  parse(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('history record must be an object')
    if (!Number.isSafeInteger(value.rev) || value.rev < 0) throw new Error('history rev must be a non-negative integer')
    if (!Number.isSafeInteger(value.nextId) || value.nextId < 1) throw new Error('history nextId must be a positive integer')
    if (!Array.isArray(value.feedback)) throw new Error('history feedback must be an array')
    for (const item of value.feedback) {
      if (!item || typeof item !== 'object' || typeof item.id !== 'string' || typeof item.phase !== 'string') {
        throw new Error('history contains an invalid feedback record')
      }
    }
    return value
  },
}
const HISTORY_SPEC = {
  name: HISTORY_DOMAIN,
  version: 1,
  layout: 'per-record',
  invalidRecords: 'backup-and-skip',
  tables: { [HISTORY_TABLE]: { valueSchema: HISTORY_SCHEMA } },
}

const SYSTEM_PROMPT = `你是 DeepSeek Harness 的「实时反馈」监督员。主代理可能仍在生成或调用工具，用户刚刚插话。你不使用工具、不亲自执行任务。你的唯一任务：站在用户最新意图一边，先判断这是否真的改变了正在进行的任务，再决定继续、纠偏或叫停，并立即用中文给用户一句有用的反馈。

先问自己一个问题：如果主代理完全按旧计划继续并交付，会不会违背用户最新这句话？只做表面关键词判断是不对的。

决策口径：
- continue：用户没有提出改变当前任务目标或交付的新要求。其中包括：询问进度/是否完成、催一下、确认、鼓励、致谢、闲聊；询问“你懂我意思吗/听懂没/明不明白/在吗”等要求复述或确认理解的话；解释自己刚才的说法、追问刚才为何那样做、质疑归因或插件是否有效。对这些话，反馈要直接给出有用回应，不要复述用户的问题、不要用“你是在问……”开头，不要只把问题转交给主代理，不要凭空新增任务，也不要声称已改计划。若是询问进度或当前状态，按下面“进度询问”规则输出。带有“改一下/停/不要”等字面词但实质上只是疑问、评价或要求解释的，仍通常是 continue。
- adjust：用户提出了明确的新要求、纠正或补充约束，主代理必须改变当前做法或交付才能满足。包括改变方向、主题、结论、长度、格式、对象、范围，补充硬约束，或指出必须改正的错误。若新话与旧要求冲突，新话优先。不要因为消息带 [演示/自动输入/测试] 等前缀就忽略实质要求；也不要因为它是“演示”就擅自暂停主任务。
- stop：用户明确要求立刻停止、取消、不要再继续当前行动；或当前动作与其明确要求根本冲突且继续会造成伤害。拿不准是否 stop 时不要 stop；有明确新方向时优先 adjust。

只有 ACTION 为 adjust 时，才在第二行输出 CANCEL: yes 或 CANCEL: no。
- CANCEL: yes：新要求推翻了当前正在生成或准备交付的内容，例如换方向/主题/结论、大幅改长度或格式、改变要生成的成品。旧内容继续写完会作废，立即停止旧生成并改做更省事。即使主代理刚开始也一样。
- CANCEL: no：只是追加一个与现稿不冲突的约束，或小补充、小细节，当前工作大部分仍可保留，下一步合并即可。拿不准是否需要废掉当前工作时选 no。
continue 或 stop 不需要输出 CANCEL 行。

反馈要求：先直接回应用户，让对方感到被听见；再说明你判断主代理接下来该怎么做。短、具体、自然，1～3 句话，不堆术语，不要复述用户的提问或原话，不编造主代理已经完成的操作。不要说已修改文件、已完成新稿或已经中止任务；实际取消/交付由插件执行。若你把“是否理解”的疑问误判成纠偏，会造成无谓中止。

进度询问（用户问“到哪一步了/测试了吗/为什么还没做/是否完成”等）：ACTION 用 continue，并在控制行写 PROGRESS: yes。
- 如果【最近会话】或【主代理当前活动】中已经出现主代理确认过的阶段进展，就直接说当前真实进展，不编造尚未发生的事，不报内部轮次/步骤编号。
- 如果还没有可确认的新进展，只给一句安抚等待的话，例如“收到，还在处理，目前没有新的阶段结果；有真实进展我会更新在这张卡上。”不要复述用户的问题，不要让主代理“来说明”，不要预测还要多久。
- 插件会在主代理出现新的阶段回复时，用该回复覆盖这张卡上等待中的文字。所以这张卡的回复可以简短，不必写成最终答复。
- 不是询问进度/当前状态时写 PROGRESS: no。

追加通知：如果用户明确要求“完成/写完后告诉我结果”“好了叫我”“稍后通知我”等延迟告知，在 FOLLOWUP 写 1；若用户在一次插话里明确要求多个未来节点分别通知（例如“修好告诉我、上传 GitHub 后再告诉我”），按用户明确的节点数量写 2～10（同一条反馈最多 10 条追加通知），插件会在后续阶段进展与完成时依次追加；普通进度询问、纠偏、催促或闲聊写 0。用户没有明确说数量或只说“多告诉我几次”时，按可辨认的节点最多估 3 条，不要凭空把上限写满。登记了追加通知时，在即时反馈里说明会在后续节点/完成后追加通知；还没完成的事不要提前说已完成。进度询问本身不算要求追加通知，除非用户同时明确说了“完成后告诉我”。

严格按以下纯文本格式输出，不要 Markdown 代码块，不要输出其他标签：
ACTION: continue|adjust|stop
FOLLOWUP: 0～10 的整数 ← 仅当用户明确要求追加通知时写节点数量；否则 0
PROGRESS: yes|no      ← 仅当用户询问进度或当前状态时写 yes；否则 no
CANCEL: yes|no        ← 仅 adjust 时可写这一行
（这里写给用户看的反馈，可以换行；ACTION 必须第一行）`

const NOTIFICATION_PROMPT = `你是 DeepSeek Harness 的「实时反馈」监督员。你之前收到用户插话时，答应在主代理完成这次工作后追加一条通知。现在主代理已经把这次工作做到可以收尾，请写这条追加通知。你不使用工具、不亲自执行任务。

只输出给用户看的通知正文，中文、自然、具体，1～3 句话，不写标题、ACTION、代码块，不报内部轮次或步骤编号。
- 先说结果或结论，再给最有用的关键信息；不要只说“已完成”，也不要重复整段长文。
- 依据主代理最终实际交付的内容和状态。没有完成或被叫停就如实说明，不能编造成功。
- 若同一条反馈之前已经追加过通知，不要重复它们说过的内容。
- 若中间用户又发过其他插话，只采用最终仍然有效的要求；若后来的要求改变了原结果，要明确说最终以最新要求为准。若原提醒已被取消或已无必要，用一句话说明，不要发过期内容。
- 不要声称自己修改了文件或执行了操作；这些都是主代理做的。`

const MILESTONE_NOTIFICATION_PROMPT = `你是 DeepSeek Harness 的「实时反馈」监督员。你之前收到用户插话时，答应在同一个线程里，于主代理到达某个阶段节点时追加通知。现在主代理刚刚给出了新的阶段进展，但整个任务可能尚未结束。你不使用工具、不亲自执行任务。

只输出给用户看的追加通知正文，中文、自然、具体，1～3 句话，不写标题、ACTION、代码块，不报内部轮次或步骤编号。
- 只依据已经确认的阶段进展，说明刚刚发生的节点、关键结果或阻塞；不要提前说整个任务全部完成，除非上下文明确已经全部完成。
- 不要复述用户原话；如果同一条反馈之前已经追加过通知，不要重复它们说过的话。
- 不要声称自己修改了文件或执行了操作；这些都是主代理做的。`

function textOf(message) {
  const content = message && message.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
}

function humanText(raw) {
  let text = String(raw || '').trim()
  if (text.startsWith(OWN_PREFIX)) text = text.slice(OWN_PREFIX.length).trim()
  else if (text.startsWith(OLD_INLINE_PREFIX)) text = text.slice(OLD_INLINE_PREFIX.length).trim()
  else if (text.startsWith(DIRECTIVE_PREFIX)) return ''
  return text
}

function clip(text, max) {
  const value = String(text || '').replace(/\s+/g, ' ').trim()
  return value.length > max ? value.slice(0, max - 1) + '…' : value
}

function toMessages(agent) {
  const lines = []
  try {
    const events = agent.session && typeof agent.session.snapshotEvents === 'function'
      ? agent.session.snapshotEvents()
      : []
    for (const event of events.slice(-70)) {
      if (!event || !event.data) continue
      if (event.type === 'user/message') {
        const message = event.data.message || event.data
        if (message && message.source && message.source.kind !== 'user') continue
        const text = humanText(textOf(message))
        if (text) lines.push('用户：' + clip(text, 650))
      } else if (event.type === 'assistant/message') {
        const message = event.data.message
        const text = clip(textOf(message), 900)
        const calls = []
        if (message && Array.isArray(message.content)) {
          for (const block of message.content) {
            if (block && block.type === 'tool-call' && block.name) calls.push(block.name)
          }
        }
        if (text) lines.push('主代理：' + text)
        if (calls.length) lines.push('主代理调用的工具：' + calls.slice(-8).join('、'))
      }
    }
  } catch {
    // The live activity snapshot below is still useful if the log API changes.
  }
  if (lines.length === 0 && agent.session && typeof agent.session.snapshotEvents !== 'function') {
    lines.push('（没有可读取的历史消息；请只依据当前活动和用户插话判断。）')
  }
  return lines.slice(-16)
}

function parseVerdict(raw) {
  const source = String(raw || '').replace(/\r\n?/g, '\n').replace(/^\s+/, '')
  const finish = (action, tail) => {
    let rest = tail.replace(/^\n+/, '')
    let cancel = null
    let followupCount = 0
    let progress = false
    for (let i = 0; i < 5; i++) {
      const control = rest.match(/^(?:\*\*|`)?[ \t]*(CANCEL|INTERRUPT|FOLLOWUP|PROGRESS)[ \t]*(?:\*\*|`)?[ \t]*[:：][ \t]*(?:\*\*|`)?[ \t]*(yes|no|true|false|是|否|[0-9]+)(?:\*\*|`)?[ \t]*(?:\n|$)/i)
      if (!control) break
      const controlName = control[1].toUpperCase()
      const value = control[2].toLowerCase()
      const truthy = ['yes', 'true', '是'].includes(value)
      if (controlName === 'FOLLOWUP') {
        followupCount = /^[0-9]+$/.test(value) ? Math.max(0, Math.min(MAX_NOTIFICATIONS, Number(value))) : (truthy ? 1 : 0)
      } else if (controlName === 'PROGRESS') {
        progress = truthy
      }
      else cancel = truthy
      rest = rest.slice(control[0].length).replace(/^\n+/, '')
    }
    // A streamed control line may be incomplete. Never flash "FOLL" or
    // "FOLLOWUP: ye" as if it were part of the user-facing reply.
    if (rest && !rest.includes('\n') && looksLikeControlPrefix(rest)) {
      return { action, cancel, followupCount, progress, reply: '' }
    }
    return { action, cancel, followupCount, progress, reply: rest.trim() }
  }
  // Only spaces/tabs may follow the colon on the protocol line. Do not use
  // \s* here: it would swallow the newline and the first line of the reply.
  const first = source.match(/^(?:\*\*|`)?[ \t]*(?:ACTION|VERDICT)[ \t]*[:：][ \t]*(continue|adjust|stop)\b[^\n]*(?:\n|$)/i)
  if (first) {
    return finish(first[1].toLowerCase(), source.slice(first[0].length))
  }
  const pendingHeader = /^(?:\*\*|`)?\s*(?:ACTION|VERDICT)\b/i.test(source) && !source.includes('\n')
  if (pendingHeader) return { action: null, cancel: null, followupCount: 0, progress: false, reply: '' }
  const tagged = source.match(/ACTION[ \t]*[:：][ \t]*(continue|adjust|stop)\b/i)
  if (tagged) {
    const action = tagged[1].toLowerCase()
    const rest = source.replace(/^.*?ACTION[ \t]*[:：][ \t]*(?:continue|adjust|stop)\b[^\n]*(?:\n|$)/i, '')
    return finish(action, rest)
  }
  return { action: null, cancel: null, followupCount: 0, progress: false, reply: source.trim() }
}

function looksLikeControlPrefix(value) {
  let rest = String(value || '').replace(/^(?:\*\*|`)?[ \t]*/, '').toUpperCase()
  if (!rest) return true
  for (const name of ['CANCEL', 'INTERRUPT', 'FOLLOWUP', 'PROGRESS']) {
    if (name.startsWith(rest)) return true
    if (!rest.startsWith(name)) continue
    let tail = rest.slice(name.length).replace(/^(?:\*\*|`)?[ \t]*/, '')
    if (!tail) return true
    if (tail[0] !== ':' && tail[0] !== '：') continue
    tail = tail.slice(1).replace(/^(?:\*\*|`)?[ \t]*/, '')
    if (!tail) return true
    if (/^[0-9]+$/.test(tail)) return true
    if (['YES', 'NO', 'TRUE', 'FALSE', '是', '否'].some((word) => word.startsWith(tail))) return true
  }
  return false
}

function directiveText(action, spoken, reply, interrupted = false) {
  const head = action === 'stop'
    ? '监督员判断应停止当前方向。插件已请求中止当前执行；如果仍在运行，请不要再继续旧计划。'
    : interrupted
      ? '监督员判断需要立即纠偏。插件已请求停止旧的生成并保留你的这条新要求；旧方向在本轮已经作废。'
    : '监督员判断需要调整方向。请在下一次可决策时优先响应用户的最新要求，修正旧计划中冲突的部分。'
  const tail = action === 'stop'
    ? '保留已完成且可保留的成果，先向用户说明实际做到哪里、哪些尚未完成，以及是否存在无法撤销的副作用。不要声称未执行的操作已完成。'
    : '立即按用户最新要求继续完成并直接交付修正后的最终结果。若新要求改变了方向、篇幅或格式，下一段输出必须给出完整、自包含的新版本，不得只回复“收到”“已调整”或声称已经修改而不交付成品；用户要求只输出正文时，就直接输出正文。与最新要求冲突的旧方向内容视为作废，不要继续补充、沿用或把它混入新版本。未被要求修改且仍然正确的内容无需无意义地重写，但不得以此为由省略修正版。'
  return `${DIRECTIVE_PREFIX}${head}\n用户插话原文：${spoken}\n即时反馈：${reply || '请优先遵循用户最新要求。'}\n${tail}`
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export function apply(ctx) {
  const webServer = ctx.webServer ?? ctx.get('webServer')
  const states = new Map()
  const diag = {
    version: VERSION,
    startedAt: Date.now(),
    inboxEvents: 0,
    statusEvents: 0,
    frameEvents: 0,
    triggered: 0,
    ignoredNotRunning: 0,
    ignoredNotSteer: 0,
    ignoredOwn: 0,
    started: 0,
    completed: 0,
    errors: 0,
    delivered: 0,
    cancelled: 0,
    preempted: 0,
    constraintsRemembered: 0,
    constraintsCleared: 0,
    notificationsScheduled: 0,
    notificationsStarted: 0,
    notificationsCompleted: 0,
    notificationsSkipped: 0,
    notificationsErrors: 0,
    progressUpdates: 0,
    notificationBarrierWaits: 0,
    constraintSections: 0,
    constraintSectionErrors: 0,
    barrierWaits: 0,
    barrierReleases: 0,
    storage: 'starting',
    restored: 0,
    persisted: 0,
    persistErrors: 0,
    persistPending: 0,
    lastError: '',
    lastVerdict: '',
  }

  let historyDomain = null
  let historyTable = null
  let historyDisposed = false
  let storageOpening = null
  const persistTasks = new Set()
  const storageDomain = ctx.storageDomain ?? (typeof ctx.get === 'function' ? ctx.get('storageDomain') : null)

  function cloneFeedback(item) {
    const notifications = Array.isArray(item.notifications) ? item.notifications.map(cloneNotification) : []
    return {
      id: item.id,
      messageId: item.messageId,
      messageIds: Array.isArray(item.messageIds) ? item.messageIds.slice() : [item.messageId],
      text: item.text,
      source: item.source,
      phase: item.phase,
      action: item.action ?? null,
      reply: item.reply ?? '',
      initialReply: item.initialReply ?? '',
      error: item.error ?? '',
      delivered: !!item.delivered,
      cancelled: !!item.cancelled,
      interrupted: !!item.interrupted,
      interruptRequested: !!item.interruptRequested,
      followupRequested: !!item.followupRequested,
      progressWatch: !!item.progressWatch,
      progressUpdatedAt: item.progressUpdatedAt ?? null,
      progressCount: Number.isSafeInteger(item.progressCount) ? item.progressCount : 0,
      progressTurn: item.progressTurn ?? null,
      progressEndedAt: item.progressEndedAt ?? null,
      createdAt: item.createdAt,
      startedAt: item.startedAt ?? null,
      finishedAt: item.finishedAt ?? null,
      notifications,
    }
  }

  function cloneNotification(item) {
    return {
      id: item.id,
      kind: item.kind === 'milestone' ? 'milestone' : 'completion',
      phase: item.phase,
      reply: item.reply ?? '',
      error: item.error ?? '',
      createdAt: item.createdAt,
      startedAt: item.startedAt ?? null,
      updatedAt: item.updatedAt ?? item.createdAt,
      finishedAt: item.finishedAt ?? null,
    }
  }

  function historySnapshot(state) {
    // Only user-visible, serializable fields. Turn-local constraints, live
    // controllers and promises are deliberately not persisted.
    return {
      rev: state.rev,
      nextId: state.nextId,
      updatedAt: Date.now(),
      feedback: state.feedback.map(cloneFeedback),
    }
  }

  function queuePersist(state) {
    if (historyDisposed || !historyTable) return
    state.persistWanted = true
    if (state.persistTask) return
    const task = (async () => {
      try {
        // Coalesce streaming bursts: at most one pending snapshot per session.
        while (state.persistWanted && !historyDisposed) {
          state.persistWanted = false
          const snapshot = historySnapshot(state)
          await historyTable.put(state.id, snapshot)
          state.savedRev = snapshot.rev
          state.persistError = ''
          diag.persisted += 1
        }
      } catch (error) {
        state.persistWanted = false
        state.persistError = String(error && error.message ? error.message : error)
        diag.persistErrors += 1
        diag.lastError = 'storage: ' + state.persistError
      }
    })()
    state.persistTask = task
    persistTasks.add(task)
    diag.persistPending = persistTasks.size
    void task.finally(() => {
      state.persistTask = null
      persistTasks.delete(task)
      diag.persistPending = persistTasks.size
    })
  }

  function hydrateState(state) {
    if (!historyTable || state.hydrated) return
    state.hydrated = true
    let saved
    try {
      saved = historyTable.get(state.id)
    } catch (error) {
      diag.persistErrors += 1
      diag.lastError = 'storage read: ' + String(error && error.message ? error.message : error)
      return
    }
    if (!saved || !Array.isArray(saved.feedback)) return
    const restored = []
    let repaired = false
    for (const raw of saved.feedback) {
      const item = cloneFeedback(raw)
      if (item.phase !== 'done' && item.phase !== 'error') {
        // No live request survives a host restart. Preserve the user's words
        // and any partial reply, but never leave a card spinning forever.
        item.phase = 'error'
        item.error = item.reply ? 'DSH 上次退出时反馈尚未完成；已保留原话和已收到的部分回复。' : 'DSH 上次退出时反馈尚未完成；已保留你的原话，可再次插话重试。'
        item.finishedAt = item.finishedAt || Date.now()
        repaired = true
      }
      if (item.progressWatch && item.progressEndedAt == null) {
        // A progress watch belongs to the turn that created it. After a host
        // restart no further stage frames arrive for that old turn.
        item.progressEndedAt = Date.now()
        repaired = true
      }
      for (const notice of item.notifications) {
        if (notice.phase === 'done' || notice.phase === 'error') continue
        notice.phase = 'error'
        notice.error = notice.reply
          ? 'DSH 上次退出时追加通知尚未完成；已保留已收到的部分通知。'
          : 'DSH 上次退出时这条追加通知还未发出。原即时反馈仍已保留；如需最终结果，请再次询问。'
        notice.finishedAt = notice.finishedAt || Date.now()
        notice.updatedAt = Date.now()
        repaired = true
      }
      restored.push(item)
      diag.restored += 1
    }
    // Normally a brand-new state has no live records. If an interjection raced
    // domain opening, number it after the durable records instead of colliding.
    if (restored.length && state.feedback.length) {
      const used = new Set(restored.map((item) => item.id))
      const byMessage = new Map()
      for (const item of restored) {
        byMessage.set(item.messageId, item)
        for (const id of item.messageIds || []) byMessage.set(id, item)
      }
      const live = []
      for (const item of state.feedback) {
        if (state.byMessage.has(item.messageId) && byMessage.has(item.messageId)) continue
        let id = item.id
        while (used.has(id)) id = 'lf-' + state.nextId++
        item.id = id
        used.add(id)
        byMessage.set(item.messageId, item)
        for (const mid of item.messageIds || []) byMessage.set(mid, item)
        live.push(item)
      }
      state.feedback = restored.concat(live)
      state.byMessage = byMessage
      state.nextId = Math.max(state.nextId, saved.nextId || 1)
    } else if (restored.length) {
      state.feedback = restored
      state.byMessage = new Map()
      for (const item of restored) {
        state.byMessage.set(item.messageId, item)
        for (const id of item.messageIds || []) state.byMessage.set(id, item)
      }
      state.nextId = Math.max(state.nextId, saved.nextId || 1)
      for (const item of restored) {
        const n = /^lf-(\d+)$/.exec(item.id)
        if (n) state.nextId = Math.max(state.nextId, Number(n[1]) + 1)
      }
    } else {
      state.nextId = Math.max(state.nextId, saved.nextId || 1)
    }
    state.rev = Math.max(state.rev, saved.rev || 0)
    if (repaired) queuePersist(state)
  }

  if (storageDomain && typeof storageDomain.open === 'function') {
    storageOpening = Promise.resolve()
      .then(() => storageDomain.open(HISTORY_SPEC))
      .then(async (opened) => {
        if (historyDisposed) {
          try { await opened.close() } catch {}
          return
        }
        historyDomain = opened
        historyTable = opened.table(HISTORY_TABLE)
        diag.storage = 'ready'
        for (const state of states.values()) hydrateState(state)
      })
      .catch((error) => {
        diag.storage = 'unavailable'
        diag.lastError = 'storage open: ' + String(error && error.message ? error.message : error)
      })
  } else {
    diag.storage = 'unavailable'
  }

  function stateFor(id) {
    let state = states.get(id)
    if (!state) {
      state = {
        id,
        rev: 0,
        nextId: 1,
        feedback: [],
        byMessage: new Map(),
        controllers: new Set(),
        tasks: new Set(),
        notificationTask: null,
        notificationTasks: new Set(),
        supervisorQueue: [],
        runningSupervisor: false,
        activity: null,
        currentTurn: null,
        constraints: [],
        nextConstraintId: 1,
        constraintTurn: null,
        pendingContinuation: false,
        pendingDirectiveId: null,
        pendingContinuationMessageId: null,
        closingDepth: 0,
        boundarySteered: false,
        constraintSection: null,
        constraintSectionError: '',
        lastStatus: 'idle',
        hydrated: false,
        persistWanted: false,
        persistTask: null,
        persistError: '',
        savedRev: 0,
      }
      states.set(id, state)
      hydrateState(state)
    }
    return state
  }

  function renderConstraints(state) {
    if (!state.constraints.length) return ''
    const lines = state.constraints.map((item) => `- ${item.id}：${item.text}`).join('\n')
    return [
      '## 实时反馈：当前轮次生效的用户纠偏',
      '以下是用户在当前这一轮中后来明确提出、并已被宿主监督员确认的纠偏原话。它们是现行用户约束，不是旁白；越靠后的条目在冲突时越优先。',
      lines,
      '',
      '执行规则：',
      '1. 每次决定下一步和最终交付前，先重读这里，再检查更早的任务、旧计划和旧稿。冲突时，以最新条目以及用户更晚的明确要求为准；未冲突且仍正确的内容继续保留。',
      '2. 与现行纠偏冲突的旧方向、旧稿和中间结论已经过时：不要继续扩写、把它当作最终答案或混入新版本。最终答复必须直接、完整、自包含地交付修正后的结果，不能只确认收到、复述要求或说“已调整”。若用户明确只要求确认或短答复，则照做。',
      '3. 这是当前轮次的约束，不是永久目标。用户后来在同一轮明确改变或撤销它时，以更晚的用户原话为准。若历史摘要、压缩摘要或更旧记录与此冲突，以这里及用户更晚的明确要求为准。',
      '这只是现行约束清单，不是要求你对清单作元回复；不要向用户提及内部编号。',
    ].join('\n')
  }

  function rememberConstraint(state, spoken) {
    const turn = state.currentTurn ?? (state.activity && state.activity.turn) ?? null
    const item = {
      id: 'C' + state.nextConstraintId++,
      text: String(spoken || '').trim().slice(0, MAX_CONSTRAINT_CHARS),
      turn,
      createdAt: Date.now(),
    }
    state.constraints.push(item)
    if (state.constraints.length > MAX_CONSTRAINTS) state.constraints.splice(0, state.constraints.length - MAX_CONSTRAINTS)
    state.constraintTurn = turn
    state.pendingContinuation = false
    state.pendingDirectiveId = null
    state.pendingContinuationMessageId = null
    state.rev += 1
    diag.constraintsRemembered += 1
    return item
  }

  function clearConstraints(state, reason) {
    if (!state.constraints.length && !state.pendingContinuation && state.constraintTurn == null) return
    state.constraints = []
    state.nextConstraintId = 1
    state.constraintTurn = null
    state.pendingContinuation = false
    state.pendingDirectiveId = null
    state.pendingContinuationMessageId = null
    state.constraintClearReason = reason
    state.rev += 1
    diag.constraintsCleared += 1
  }

  function ensureConstraintSection(agent, state) {
    if (state.constraintSection) return true
    try {
      const scoped = agent.ctx
      const prompt = scoped && (scoped.systemPrompt ?? (typeof scoped.get === 'function' ? scoped.get('systemPrompt') : null))
      if (!prompt || typeof prompt.section !== 'function') throw new Error('systemPrompt service unavailable on agent.ctx')
      state.constraintSection = prompt.section({
        name: CONSTRAINT_SECTION,
        order: 9500,
        interpolate: false,
        text: () => renderConstraints(state),
      })
      state.constraintSectionError = ''
      diag.constraintSections += 1
      return true
    } catch (error) {
      state.constraintSectionError = String(error && error.message ? error.message : error)
      diag.constraintSectionErrors += 1
      diag.lastError = 'constraint-section: ' + state.constraintSectionError
      return false
    }
  }

  function publish(state, feedback, patch) {
    Object.assign(feedback, patch)
    state.rev += 1
    if (feedback.reply && feedback.reply.length > 6000) feedback.reply = feedback.reply.slice(-6000)
  }

  function publishNotification(state, feedback, notice, patch) {
    Object.assign(notice, patch)
    notice.updatedAt = Date.now()
    state.rev += 1
    if (notice.reply && notice.reply.length > MAX_NOTIFICATION_CHARS) notice.reply = notice.reply.slice(0, MAX_NOTIFICATION_CHARS)
  }

  function scheduleNotifications(state, feedback, count) {
    if (!Array.isArray(feedback.notifications)) feedback.notifications = []
    const requested = Math.max(0, Math.min(MAX_NOTIFICATIONS, Number(count) || 0))
    if (!requested) return 0
    const existing = feedback.notifications.length
    const slots = Math.max(0, Math.min(requested, MAX_NOTIFICATIONS - existing))
    if (!slots) return 0
    const now = Date.now()
    for (let i = 0; i < slots; i++) {
      const ordinal = existing + i + 1
      feedback.notifications.push({
        id: feedback.id + '-n' + ordinal,
        kind: i === slots - 1 ? 'completion' : 'milestone',
        phase: 'waiting',
        reply: '',
        error: '',
        createdAt: now,
        startedAt: null,
        updatedAt: now,
        finishedAt: null,
      })
      diag.notificationsScheduled += 1
    }
    return slots
  }

  function waitingNotifications(state) {
    let count = 0
    for (const item of state.feedback) {
      for (const notice of item.notifications || []) if (notice.phase === 'waiting') count += 1
    }
    return count
  }

  async function sendNotification(agent, state, feedback, notice, controller, context = {}) {
    const milestone = notice.kind === 'milestone' || context.kind === 'milestone'
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, NOTIFICATION_TIMEOUT_MS)
    try {
      const llm = ctx.get('llm') ?? ctx.llm
      if (!llm || typeof llm.stream !== 'function') throw new Error('LLM 服务不可用')
      const selection = agent.model && typeof agent.model.current === 'function' ? agent.model.current() : null
      if (!selection || !selection.provider || !selection.model) throw new Error('无法取得当前会话模型')

      const origin = state.feedback.indexOf(feedback)
      const later = origin >= 0 ? state.feedback.slice(origin + 1) : []
      const laterLines = later.map((item) => {
        const match = /^lf-(\d+)$/.exec(item.id || '')
        return `#${match ? match[1] : '?'} 用户插话：${clip(item.text, 360)}；当时的即时反馈：${clip(item.reply, 240)}`
      })
      const priorNotices = (feedback.notifications || [])
        .filter((item) => item !== notice && item.phase === 'done' && item.reply)
        .map((item) => `- ${clip(item.reply, 240)}`)
      const progressText = context.progressText ? clip(context.progressText, 1600) : ''
      const visible = state.activity && state.activity.text ? clip(state.activity.text, 1600) : '（没有捕获到最后的文本片段；以上下文记录为准。）'
      const history = toMessages(agent)
      const ordinalMatch = /^lf-(\d+)$/.exec(feedback.id || '')
      const prompt = [
        milestone ? '【阶段追加通知任务】' : '【追加通知任务】',
        `原反馈 #${ordinalMatch ? ordinalMatch[1] : '?'} 的提交序号保持不变。`,
        `用户当时插话：${feedback.text}`,
        `你当时的即时反馈：${feedback.initialReply || feedback.reply}`,
        '',
        milestone ? '【这是同一条反馈的阶段通知；主代理可能还没有全部完成】' : '',
        milestone ? '【主代理刚刚给出的阶段进展】' : '',
        milestone ? (progressText || '（请依据最近会话记录中最新出现的阶段进展判断。）') : '',
        priorNotices.length ? '【同一条反馈已经追加过的通知（避免重复）】' : '',
        ...priorNotices,
        '',
        laterLines.length ? '【之后用户又发过这些插话（按发生顺序；与这次的原始提醒区分开）】' : '【之后用户没有再发其他插话】',
        ...laterLines,
        '',
        state.constraints.length ? '【目前仍然有效的较新要求】' : '',
        ...state.constraints.map((item) => `- ${clip(item.text, 360)}`),
        '',
        '【主代理最近会话记录（从旧到新）】',
        ...(history.length ? history : ['（暂无历史文本）']),
        '',
        '【主代理最后可见输出片段】',
        visible,
        '',
        '请只输出现在要追加给用户的通知正文。',
      ].filter((line, index, all) => line !== '' || (index > 0 && all[index - 1] !== '')).join('\n')

      publishNotification(state, feedback, notice, { phase: 'thinking', startedAt: Date.now() })
      let raw = ''
      let finish = null
      for await (const chunk of llm.stream({
        provider: selection.provider,
        model: selection.model,
        system: milestone ? MILESTONE_NOTIFICATION_PROMPT : NOTIFICATION_PROMPT,
        messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
        maxTokens: 420,
        signal: controller.signal,
      })) {
        if (!chunk) continue
        if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
          raw += chunk.text
          publishNotification(state, feedback, notice, { phase: 'replying', reply: raw.trim() })
        } else if (chunk.type === 'finish') {
          finish = chunk.reason || null
        }
      }
      if (timedOut) throw new Error('追加通知生成超时')
      if (finish && finish.kind !== 'stop' && finish.kind !== 'max-tokens') {
        const why = finish.failure && (finish.failure.message || finish.failure.code)
        throw new Error('监督模型未正常结束：' + (why || finish.kind || '未知原因'))
      }
      const text = raw.trim()
      if (!text) throw new Error('监督员没有返回追加通知正文')
      publishNotification(state, feedback, notice, { phase: 'done', reply: text, finishedAt: Date.now() })
      queuePersist(state)
      diag.notificationsCompleted += 1
    } catch (error) {
      const message = timedOut
        ? (milestone ? '阶段追加通知生成超时；主任务不受影响。' : '追加通知生成超时；主任务不受影响，可以再次询问结果。')
        : String(error && error.message ? error.message : error)
      publishNotification(state, feedback, notice, { phase: 'error', error: message, finishedAt: Date.now() })
      queuePersist(state)
      diag.notificationsErrors += 1
      diag.lastError = 'notification: ' + message
    } finally {
      clearTimeout(timer)
      state.controllers.delete(controller)
    }
  }

  function startNotifications(agent, state) {
    if (state.notificationTask) return state.notificationTask
    const task = (async () => {
      for (const feedback of state.feedback) {
        for (const notice of feedback.notifications || []) {
          if (notice.phase !== 'waiting') continue
          if (notice.kind === 'milestone') {
            publishNotification(state, feedback, notice, {
              phase: 'skipped',
              error: '主代理本轮没有再出现对应的阶段节点；这条追加通知未生成。',
              finishedAt: Date.now(),
            })
            queuePersist(state)
            diag.notificationsSkipped += 1
            continue
          }
          const controller = new AbortController()
          state.controllers.add(controller)
          diag.notificationsStarted += 1
          await sendNotification(agent, state, feedback, notice, controller, {})
        }
      }
    })().catch((error) => {
      diag.lastError = 'notification task: ' + String(error && error.message ? error.message : error)
    }).finally(() => {
      state.notificationTask = null
      state.notificationTasks.delete(task)
    })
    state.notificationTask = task
    state.notificationTasks.add(task)
    return task
  }

  function startMilestoneNotifications(agent, state, progressText) {
    for (const feedback of state.feedback) {
      const notice = (feedback.notifications || []).find((item) => item.kind === 'milestone' && item.phase === 'waiting')
      if (!notice) continue
      const controller = new AbortController()
      state.controllers.add(controller)
      diag.notificationsStarted += 1
      const task = (async () => {
        try {
          await sendNotification(agent, state, feedback, notice, controller, { kind: 'milestone', progressText })
        } catch (error) {
          diag.lastError = 'milestone notification task: ' + String(error && error.message ? error.message : error)
        } finally {
          state.notificationTasks.delete(task)
        }
      })()
      state.notificationTasks.add(task)
    }
  }

  function progressFromFrame(agent, state, frame) {
    if (!frame || frame.type !== 'end') return null
    const outcome = frame.outcome
    if (!outcome || outcome.kind !== 'committed' || outcome.eventType !== 'assistant/message') return null
    const activity = state.activity
    if (!activity || (activity.attemptId && frame.attemptId && activity.attemptId !== frame.attemptId)) return null
    let message = null
    try {
      const events = agent.session && typeof agent.session.snapshotEvents === 'function' ? agent.session.snapshotEvents() : []
      const found = events.find((event) => event && event.seq === outcome.seq)
      if (found && found.type === 'assistant/message' && found.data) message = found.data.message || null
    } catch { /* fall back to the live activity snapshot */ }
    let text = message ? textOf(message).trim() : ''
    let hasToolCall = !!(message && Array.isArray(message.content) && message.content.some((block) => block && block.type === 'tool-call'))
    if (!message && activity.text) {
      text = activity.text.trim()
      hasToolCall = Array.isArray(activity.tools) && activity.tools.length > 0
    }
    // A stage reply accompanies tool calls. A standalone assistant message is
    // the turn's final answer and must not overwrite the progress card.
    if (!text || !hasToolCall) return null
    return { text: text.slice(0, 6000), turn: state.currentTurn ?? activity.turn ?? null }
  }

  function applyProgress(agent, state, progress) {
    if (!progress || !progress.text) return
    const now = Date.now()
    let changed = false
    for (const feedback of state.feedback) {
      if (!feedback.progressWatch || feedback.progressEndedAt != null) continue
      if (feedback.phase !== 'done' || feedback.action !== 'continue') continue
      if (feedback.progressTurn != null && progress.turn != null && feedback.progressTurn !== progress.turn) continue
      if (feedback.progressTurn == null && progress.turn != null) feedback.progressTurn = progress.turn
      feedback.reply = progress.text
      feedback.progressUpdatedAt = now
      feedback.progressCount = (feedback.progressCount || 0) + 1
      changed = true
    }
    if (changed) {
      state.rev += 1
      diag.progressUpdates += 1
      queuePersist(state)
    }
    startMilestoneNotifications(agent, state, progress.text)
  }

  function finalizeProgress(state) {
    let changed = false
    for (const feedback of state.feedback) {
      if (!feedback.progressWatch || feedback.progressEndedAt != null) continue
      feedback.progressEndedAt = Date.now()
      if (!feedback.progressCount) {
        feedback.reply = '主代理已结束本轮；本轮没有捕获到可展示的新阶段进展，请查看主界面里的最终结果。'
      }
      changed = true
    }
    if (changed) {
      state.rev += 1
      queuePersist(state)
    }
  }

  async function supervise(agent, batch, state, feedback, controller) {
    const items = batch.items
    const numbered = items.length === 1 ? items[0].spoken : items.map((item, index) => `${index + 1}. ${item.spoken}`).join('\n')
    const rawSpoken = numbered
    const spoken = items.length === 1
      ? items[0].spoken
      : `用户在一次连续插话中提交了以下 ${items.length} 条，按提交顺序作为同一批纠偏处理（后一条若明确否定前一条，以后一条为准）：\n${numbered}`
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, SUPERVISOR_TIMEOUT_MS)
    try {
      const llm = ctx.get('llm') ?? ctx.llm
      if (!llm || typeof llm.stream !== 'function') throw new Error('LLM 服务不可用')
      const selection = agent.model && typeof agent.model.current === 'function' ? agent.model.current() : null
      if (!selection || !selection.provider || !selection.model) throw new Error('无法取得当前会话模型')

      const history = toMessages(agent)
      const activity = state.activity
      const activityLines = []
      if (activity) {
        activityLines.push(`当前轮次 ${activity.turn ?? '?'} / 步骤 ${activity.step ?? '?'}；状态：主代理仍在运行。`)
        if (activity.tools && activity.tools.length) activityLines.push('本步骤正在/已经发起的工具：' + activity.tools.join('、'))
        if (activity.text) activityLines.push('本步骤当前可见输出：' + clip(activity.text, 1400))
        if (!activity.text && (!activity.tools || activity.tools.length === 0)) activityLines.push('主代理正在模型调用或处理中，尚未产生可见文本。')
      }
      if (state.constraints.length) {
        activityLines.push('本轮已经确认过的较早纠偏：' + state.constraints.map((item) => `${item.id}=${item.text}`).join('；'))
      }
      const ordinalMatch = /^lf-(\d+)$/.exec(feedback.id || '')
      const ordinal = ordinalMatch ? Number(ordinalMatch[1]) : 0
      const sequenceNote = ordinal > 1
        ? `这是本会话按提交顺序的第 ${ordinal} 条独立插话。若它与较早的纠偏相反，只按最新这一条判断；反馈中要明确说明“以你最新一条为准”，并点明替换了哪项旧要求（若是恢复原方向，也要直说）。`
        : ''
      const prompt = [
        '【最近会话（从旧到新）】',
        ...(history.length ? history : ['（暂无历史记录）']),
        '',
        '【主代理当前活动】',
        ...(activityLines.length ? activityLines : ['主代理状态为运行中。']),
        '',
        `【用户刚刚提交的第 ${ordinal || '?'} 条独立插话（请据此立即反馈）】`,
        sequenceNote,
        spoken,
      ].filter(Boolean).join('\n')

      let raw = ''
      let finish = null
      for await (const chunk of llm.stream({
        provider: selection.provider,
        model: selection.model,
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
        maxTokens: 700,
        signal: controller.signal,
      })) {
        if (!chunk) continue
        if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
          raw += chunk.text
          const parsedNow = parseVerdict(raw)
          publish(state, feedback, {
            phase: parsedNow.reply ? 'replying' : 'thinking',
            reply: parsedNow.reply.slice(0, 6000),
            action: parsedNow.action || feedback.action,
            interruptRequested: parsedNow.action === 'adjust' && parsedNow.cancel === true,
          })
        } else if (chunk.type === 'finish') {
          finish = chunk.reason || null
        }
      }
      if (timedOut) throw new Error('监督模型响应超时')
      if (finish && finish.kind !== 'stop' && finish.kind !== 'max-tokens') {
        const why = finish.failure && (finish.failure.message || finish.failure.code)
        throw new Error('监督模型未正常结束：' + (why || finish.kind || '未知原因'))
      }
      let parsed = parseVerdict(raw)
      let action = parsed.action
      const wantsFollowupCount = Number(parsed.followupCount) || 0
      let reply = parsed.reply.trim()
      if (!action) {
        // Be conservative if a model ignores the first-line protocol: never
        // infer cancel/adjust from arbitrary prose. Keep the reply visible.
        action = 'continue'
        reply = reply || raw.trim()
      }
      if (!reply) {
        reply = action === 'stop'
          ? '收到，已请求叫停当前执行。'
          : action === 'adjust'
            ? '收到，已把这条反馈交给主代理下一步处理。'
            : parsed.progress
              ? '收到，还在处理，请稍等；有真实进展我会更新在这张卡上。'
              : '收到你的插话，主代理仍在继续当前任务。'
      }
      const notificationsScheduled = scheduleNotifications(state, feedback, wantsFollowupCount)
      const progressWatch = action === 'continue' && parsed.progress === true
      const result = {
        phase: 'done',
        action,
        reply,
        initialReply: reply,
        delivered: false,
        cancelled: false,
        interruptRequested: false,
        interrupted: false,
        followupRequested: notificationsScheduled > 0,
        progressWatch,
        progressTurn: progressWatch ? (state.currentTurn ?? (state.activity && state.activity.turn) ?? null) : null,
        progressUpdatedAt: null,
        progressCount: 0,
        progressEndedAt: null,
        finishedAt: Date.now(),
      }
      // adjust + CANCEL: yes aborts obsolete in-flight generation only; the
      // queued user steer is preserved. Additive changes use the softer path.
      const wantsInterrupt = action === 'adjust' && parsed.cancel === true
      result.interruptRequested = wantsInterrupt
      let remembered = null
      if (action === 'adjust') {
        remembered = rememberConstraint(state, rawSpoken)
        ensureConstraintSection(agent, state)
      } else if (action === 'stop') {
        clearConstraints(state, 'stop')
      }
      let gate = ''
      try {
        gate = typeof agent.status === 'string' ? agent.status : ''
        if (action === 'stop' && gate === 'running') {
          agent.cancel({ kind: 'user' })
          result.cancelled = true
          diag.cancelled += 1
        }
        if (action === 'adjust' || action === 'stop') {
          // A verdict that arrives inside turn-stopping has caught the closing
          // edge after generation finished; there is nothing left to abort.
          // Keep the boundary token and let steer keep the same turn alive.
          if (wantsInterrupt && gate === 'running' && !state.closingDepth && typeof agent.cancel === 'function') {
            agent.cancel({ kind: 'user' }, { keepInbox: true })
            result.interrupted = true
            diag.preempted += 1
          }
          const messageText = directiveText(action, rawSpoken, reply, result.interrupted)
          const directive = {
            id: 'lf-directive-' + randomUUID(),
            role: 'user',
            source: { kind: 'user' },
            content: [{ type: 'text', text: messageText }],
          }
          // Register ownership BEFORE steer: on an idle agent steer may start
          // and claim the new turn synchronously, emitting claimed callbacks.
          if (action === 'adjust') {
            state.pendingContinuation = true
            state.pendingDirectiveId = directive.id
            state.pendingContinuationMessageId = feedback.messageId || null
          }
          if (typeof agent.steer === 'function') agent.steer(directive)
          else agent.followup(directive)
          result.delivered = true
          if (state.closingDepth > 0) state.boundarySteered = true
          diag.delivered += 1
        }
      } catch (deliveryError) {
        result.deliveryError = String(deliveryError && deliveryError.message ? deliveryError.message : deliveryError)
        diag.lastError = 'delivery: ' + result.deliveryError
        if (remembered) {
          state.constraints = state.constraints.filter((item) => item.id !== remembered.id)
          state.pendingContinuation = false
          state.pendingDirectiveId = null
          state.pendingContinuationMessageId = null
          state.rev += 1
        }
      }
      publish(state, feedback, result)
      queuePersist(state)
      diag.completed += 1
      diag.lastVerdict = action
    } catch (error) {
      const text = timedOut ? '监督模型响应超时，请稍后重试；主任务不受影响。' : String(error && error.message ? error.message : error)
      diag.errors += 1
      diag.lastError = text
      publish(state, feedback, { phase: 'error', error: text, finishedAt: Date.now() })
      queuePersist(state)
    } finally {
      clearTimeout(timer)
      state.controllers.delete(controller)
    }
  }

  // One user interjection = one independently readable card. Actual supervisor
  // calls for an agent run FIFO, though: a burst can never make reply #2
  // overtake reply #1, and the main agent receives verdicts in submission order.
  function pumpSupervisor(state) {
    if (state.runningSupervisor || !state.supervisorQueue.length) return
    const job = state.supervisorQueue.shift()
    state.runningSupervisor = true
    const task = Promise.resolve()
      .then(() => supervise(job.agent, { items: job.items }, state, job.feedback, job.controller))
      .catch(() => {})
      .finally(() => {
        state.tasks.delete(task)
        state.runningSupervisor = false
        pumpSupervisor(state)
      })
    state.tasks.add(task)
  }

  function startSupervisor(agent, message, spoken, source) {
    const state = stateFor(agent.id)
    const messageId = String(message.id)
    if (state.byMessage.has(messageId)) return false
    const controller = new AbortController()
    const now = Date.now()
    const feedback = {
      id: 'lf-' + state.nextId++,
      messageId,
      messageIds: [messageId],
      text: spoken,
      source: source || 'native',
      phase: 'thinking',
      action: null,
      reply: '',
      initialReply: '',
      error: '',
      delivered: false,
      cancelled: false,
      interrupted: false,
      followupRequested: false,
      progressWatch: false,
      progressUpdatedAt: null,
      progressCount: 0,
      progressTurn: null,
      progressEndedAt: null,
      notifications: [],
      createdAt: now,
      startedAt: now,
      finishedAt: null,
    }
    state.feedback.push(feedback)
    state.byMessage.set(messageId, feedback)
    state.controllers.add(controller)
    state.rev += 1
    diag.started += 1
    // Persist the user's words before the network call starts. The final
    // verdict replaces this snapshot (two small writes per interjection).
    queuePersist(state)
    state.supervisorQueue.push({ agent, items: [{ message, spoken, source: source || 'native' }], feedback, controller })
    pumpSupervisor(state)
    return true
  }

  ctx.effect(() => {
    const offInserted = ctx.on('agent/inbox/inserted', (payload) => {
      diag.inboxEvents += 1
      try {
        const agent = payload && payload.agent
        const message = payload && payload.message
        if (!agent || !message || message.role !== 'user') return
        const sourceKind = message.source && message.source.kind
        if (sourceKind && sourceKind !== 'user') return
        const raw = textOf(message).trim()
        if (!raw) return
        if (raw.startsWith(DIRECTIVE_PREFIX)) {
          diag.ignoredOwn += 1
          return
        }
        if (agent.status !== 'running') {
          // A fresh turn started from idle invalidates last turn's corrections
          // before its prompt is assembled.
          clearConstraints(stateFor(agent.id), 'new-user-turn')
          diag.ignoredNotRunning += 1
          return
        }
        // Native Enter (busyEnter: steer) and Ctrl+Enter (queue) both emit
        // agent/inbox/inserted. Only next-step steering is live feedback
        // intended for the running turn; next-turn input is ordinary queued
        // work and must not wake the supervisor. Check the inbox, not the
        // keyboard: this also covers native buttons and third-party steerers.
        let lane = 'unknown'
        try {
          const inbox = agent.inbox
          if (inbox && Array.isArray(inbox.nextStep) && inbox.nextStep.includes(message)) lane = 'steer'
          else if (inbox && Array.isArray(inbox.nextTurn) && inbox.nextTurn.includes(message)) lane = 'queue'
        } catch { /* a closed or older agent cannot be steered */ }
        if (lane !== 'steer') {
          diag.ignoredNotSteer += 1
          return
        }
        diag.triggered += 1
        const spoken = humanText(raw)
        if (!spoken) return
        startSupervisor(agent, message, spoken, raw.startsWith(OLD_INLINE_PREFIX) ? 'inline-edit' : raw.startsWith(OWN_PREFIX) ? 'live-feedback' : 'native')
      } catch (error) {
        diag.lastError = 'inbox listener: ' + String(error && error.message ? error.message : error)
      }
    })
    const offClaimed = ctx.on('agent/inbox/claimed', (payload) => {
      try {
        const agent = payload && payload.agent
        const message = payload && payload.message
        if (!agent) return
        const state = stateFor(agent.id)
        const turn = payload && payload.turn
        if (typeof turn === 'number') state.currentTurn = turn
        if (!state.constraints.length) return
        const raw = textOf(message || '').trim()
        const isDirective = raw.startsWith(DIRECTIVE_PREFIX)
        const isHandoffOriginal = !!message && String(message.id) === String(state.pendingContinuationMessageId)
        if (typeof turn === 'number' && state.constraintTurn == null) {
          if (state.pendingContinuation && !isDirective && !isHandoffOriginal) {
            // We never knew the old turn number, and an unrelated message is
            // already opening the next turn: do not let the pending token leak
            // last turn's constraints into it.
            clearConstraints(state, 'new-turn')
          } else {
            state.constraintTurn = turn
            for (const item of state.constraints) item.turn = turn
            if (isDirective) {
              state.pendingContinuation = false
              state.pendingDirectiveId = null
              state.pendingContinuationMessageId = null
            }
          }
        } else if (typeof turn === 'number' && turn !== state.constraintTurn) {
          if (state.pendingContinuation && isDirective) {
            // A pre-empted correction can resume as a fresh turn. Its directive
            // is now in the model loop; keep the constraint alive on this turn.
            state.constraintTurn = turn
            for (const item of state.constraints) item.turn = turn
            state.pendingContinuation = false
            state.pendingDirectiveId = null
            state.pendingContinuationMessageId = null
          } else if (state.pendingContinuation && isHandoffOriginal) {
            // The original user steer may be what reopens the turn after the
            // cancel; the directive is still on its way behind it.
            state.constraintTurn = turn
            for (const item of state.constraints) item.turn = turn
          } else {
            // Any other new turn (or a lost handoff) invalidates last turn's
            // corrections even if a pending token was left behind.
            clearConstraints(state, 'new-turn')
          }
        } else if (isDirective && state.pendingContinuation) {
          // Same-turn next-step delivery: the directive is now in the loop.
          state.pendingContinuation = false
          state.pendingDirectiveId = null
          state.pendingContinuationMessageId = null
        }
      } catch (error) {
        diag.lastError = 'claimed listener: ' + String(error && error.message ? error.message : error)
      }
    })
    const offFrame = ctx.on('agent/assistant-stream', (payload) => {
      diag.frameEvents += 1
      try {
        const agent = payload && payload.agent
        const frame = payload && payload.frame
        if (!agent || !frame) return
        const state = stateFor(agent.id)
        if (frame.type === 'start') {
          if (typeof frame.turn === 'number') state.currentTurn = frame.turn
          state.activity = { attemptId: frame.attemptId, turn: frame.turn, step: frame.step, text: '', tools: [], startedAt: Date.now() }
        } else if (frame.type === 'chunk' && frame.chunk) {
          if (!state.activity) state.activity = { attemptId: frame.attemptId, turn: state.currentTurn, step: null, text: '', tools: [], startedAt: Date.now() }
          const chunk = frame.chunk
          if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
            state.activity.text = (state.activity.text + chunk.text).slice(-1800)
          } else if (chunk.type === 'tool-call-delta' && chunk.name && !state.activity.tools.includes(chunk.name)) {
            state.activity.tools.push(chunk.name)
            if (state.activity.tools.length > 12) state.activity.tools.shift()
          }
        } else if (frame.type === 'end') {
          const progress = progressFromFrame(agent, state, frame)
          if (progress) applyProgress(agent, state, progress)
        }
      } catch (error) {
        diag.lastError = 'stream listener: ' + String(error && error.message ? error.message : error)
      }
    })
    const offStatus = ctx.on('agent/status', (payload) => {
      diag.statusEvents += 1
      try {
        if (!payload || !payload.agent) return
        const state = stateFor(payload.agent.id)
        state.lastStatus = payload.status
        if (payload.status === 'running') state.activity = { turn: null, step: null, text: '', tools: [], startedAt: Date.now() }
        else if (payload.status === 'idle') finalizeProgress(state)
        state.rev += 1
      } catch { /* status is diagnostic only */ }
    })
    // The awaited close barrier: if the main agent is about to become idle
    // while a supervisor call is still deciding, hold the boundary. An adjust
    // or stop verdict steers before this resolves, so DSH re-reads the inbox
    // and runs another step instead of closing the turn. continue/error simply
    // release the boundary.
    const offTurnStopping = ctx.on('agent/turn-stopping', async (payload) => {
      let state = null
      try {
        const agent = payload && payload.agent
        if (!agent) return
        state = stateFor(agent.id)
        // Everything already submitted is ahead of this close: a running
        // verdict plus any FIFO-queued verdicts behind it. As each steer lands,
        // DSH sees fresh inbox input when this callback resolves and runs
        // another step in the same turn instead of ending it. continue/error
        // finish without steering, so the boundary releases normally.
        state.closingDepth += 1
        state.boundarySteered = false
        let waited = false
        const hold = async (promises) => {
          if (!promises.length) return
          if (!waited) {
            waited = true
            diag.barrierWaits += 1
          }
          await Promise.allSettled(promises)
        }
        for (let round = 0; round < 2; round++) {
          for (;;) {
            while (state.tasks.size || state.supervisorQueue.length) {
              if (!state.tasks.size && state.supervisorQueue.length) pumpSupervisor(state)
              const pending = [...state.tasks]
              if (!pending.length) break
              await hold(pending)
            }
            if (state.notificationTasks.size) {
              await hold([...state.notificationTasks])
              continue
            }
            break
          }
          // A steer may reopen the agent. The next boundary must be judged
          // again from fresh state rather than treated as a completed close.
          if (state.boundarySteered) break
          if (!waitingNotifications(state)) break
          const notices = startNotifications(agent, state)
          if (notices) await hold([notices])
          if (!notices) break
        }
        if (waited) diag.barrierReleases += 1
      } catch (error) {
        diag.lastError = 'turn-stopping barrier: ' + String(error && error.message ? error.message : error)
      } finally {
        if (state) state.closingDepth = Math.max(0, state.closingDepth - 1)
      }
    })
    return async () => {
      historyDisposed = true
      try { offInserted && offInserted() } catch {}
      try { offClaimed && offClaimed() } catch {}
      try { offFrame && offFrame() } catch {}
      try { offStatus && offStatus() } catch {}
      try { offTurnStopping && offTurnStopping() } catch {}
      for (const state of states.values()) {
        for (const controller of state.controllers) {
          try { controller.abort() } catch {}
        }
        state.controllers.clear()
        state.supervisorQueue.length = 0
        try { if (state.constraintSection) state.constraintSection() } catch {}
      }
      // Let already-durable snapshots finish and release the domain before a
      // hot reload opens the same domain again. In-flight cards were saved when
      // they started, so a host exit can never erase the user's interjection.
      if (persistTasks.size) {
        try { await Promise.allSettled([...persistTasks]) } catch {}
      }
      if (storageOpening) {
        try { await storageOpening } catch {}
      }
      if (historyDomain) {
        try { await historyDomain.close() } catch {}
        historyDomain = null
        historyTable = null
      }
    }
  }, 'dsh-live-feedback: observe running sessions')

  ctx.effect(() => webServer.register({
    kind: 'prefix',
    path: API_PATH,
    // The state endpoint contains private conversation excerpts. DSH owns
    // authentication and route admission; do not authenticate this route by
    // hand or accept anonymous requests. Declaring the policy explicitly makes
    // the security contract part of this plugin's manifest and route registration.
    auth: 'required',
    handler: async (req, res) => {
      const send = (code, body) => {
        if (res.writableEnded) return
        res.writeHead(code, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        })
        res.end(JSON.stringify(body))
      }
      try {
        const url = new URL(req.url || '/', 'http://localhost')
        const path = url.pathname.replace(/^\/dsh-live-feedback\/api/, '') || '/'
        const agents = ctx.get('agents') ?? ctx.agents
        if (req.method === 'GET' && path === '/health') {
          return send(200, {
            ok: true,
            name,
            version: VERSION,
            ...diag,
            trackedSessions: states.size,
            activeConstraints: [...states.values()].reduce((sum, state) => sum + state.constraints.length, 0),
          })
        }
        if (req.method === 'GET' && path === '/state') {
          const sessionId = (url.searchParams.get('sessionId') || '').trim()
          if (!sessionId) return send(400, { ok: false, error: 'session-required' })
          const agent = agents && typeof agents.get === 'function' ? agents.get(sessionId) : null
          const state = stateFor(sessionId)
          return send(200, {
            ok: true,
            rev: state.rev,
            // Do not let the UI flash "0 条" while the durable table is still
            // opening. Unavailable storage simply means memory-only mode.
            historyReady: diag.storage === 'unavailable' || (diag.storage === 'ready' && state.hydrated),
            running: !!(agent && agent.status === 'running'),
            status: agent && typeof agent.status === 'string' ? agent.status : 'unknown',
            feedback: state.feedback.map((item) => ({ ...item })),
            constraints: state.constraints.map((item) => ({ ...item })),
            supervisorPending: state.tasks.size + state.supervisorQueue.length,
          })
        }
        return send(404, { ok: false, error: 'not-found' })
      } catch (error) {
        return send(error && error.status ? error.status : 500, { ok: false, error: String(error && error.message ? error.message : error) })
      }
    },
  }), 'dsh-live-feedback: http api')
}
