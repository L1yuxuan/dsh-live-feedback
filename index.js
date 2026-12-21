// dsh-live-feedback — host half.
//
// Two paths work together:
//   1. An independently streamed supervisor call answers the user NOW, while the
//      main agent may still be inside a long model/tool call.
//   2. Its verdict (continue / adjust / stop) is delivered at the main agent's
//      next decision boundary. Only "stop" requests cancellation of the current
//      activity. This is cooperative supervision, not full-duplex barge-in.

import { randomUUID } from 'node:crypto'

export const name = 'dsh-live-feedback'
export const inject = ['webServer', 'agents']

const VERSION = '0.2.1'
const API_PATH = '/dsh-live-feedback/api'
const OWN_PREFIX = '[实时反馈·用户插话] '
const DIRECTIVE_PREFIX = '[实时反馈·监督建议] '
const OLD_INLINE_PREFIX = '【修改要求｜请基于当前任务继续执行，不要改变任务目标】'
const MAX_INTERJECTION = 4000
const MAX_BODY = 64 * 1024
const SUPERVISOR_TIMEOUT_MS = 45000
const MAX_FEEDBACK = 16

const SYSTEM_PROMPT = `你是 DeepSeek Harness 的「实时反馈」监督员。主代理仍在运行，用户刚刚插话。你不使用工具、不亲自执行任务。你的唯一任务是：站在用户最新意图一边，判断主代理当前方向应继续、需要纠偏、还是应该叫停，并立即用中文给用户一句有用的反馈。

决策口径：
- stop：用户明确要求停止、取消、不要继续；或当前动作与用户要求根本冲突且继续会造成伤害。拿不准时不要 stop。
- adjust：用户补充了约束、改变了重点/方向/交付内容，或指出了可纠正的偏差，但事情仍值得继续。
- continue：用户只是询问进度、催一下、确认、鼓励或闲聊，不改变原任务目标。

反馈要求：先直接回应用户，让对方感到被听见；再说明你判断主代理接下来该怎么做。短、具体、自然，1～3 句话，不堆术语，不复述整段用户原文，不编造主代理已经完成的操作。不要说你已调用工具、已修改文件或已中止任务——真正的执行由插件把建议交给主代理，或由插件请求中止。

严格按以下纯文本格式输出，不要 Markdown 代码块，不要输出其他标签：
ACTION: continue|adjust|stop
（这里写给用户看的反馈，可以换行；第一行必须是 ACTION，不要写 REASON）`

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
  // Only spaces/tabs may follow the colon on the protocol line. Do not use
  // \s* here: it would swallow the newline and the first line of the reply.
  const first = source.match(/^(?:\*\*|`)?[ \t]*(?:ACTION|VERDICT)[ \t]*[:：][ \t]*(continue|adjust|stop)\b[^\n]*(?:\n|$)/i)
  if (first) {
    return { action: first[1].toLowerCase(), reply: source.slice(first[0].length).trim() }
  }
  const pendingHeader = /^(?:\*\*|`)?\s*(?:ACTION|VERDICT)\b/i.test(source) && !source.includes('\n')
  if (pendingHeader) return { action: null, reply: '' }
  const tagged = source.match(/ACTION[ \t]*[:：][ \t]*(continue|adjust|stop)\b/i)
  if (tagged) {
    const action = tagged[1].toLowerCase()
    const rest = source.replace(/^.*?ACTION[ \t]*[:：][ \t]*(?:continue|adjust|stop)\b[^\n]*(?:\n|$)/i, '').trim()
    return { action, reply: rest }
  }
  return { action: null, reply: source.trim() }
}

function directiveText(action, spoken, reply) {
  const head = action === 'stop'
    ? '监督员判断应停止当前方向。插件已请求中止当前执行；如果仍在运行，请不要再继续旧计划。'
    : '监督员判断需要调整方向。请在下一次可决策时优先响应用户的最新要求，修正旧计划中冲突的部分。'
  const tail = action === 'stop'
    ? '保留已完成且可保留的成果，先向用户说明实际做到哪里、哪些尚未完成，以及是否存在无法撤销的副作用。不要声称未执行的操作已完成。'
    : '立即按用户最新要求继续完成并直接交付修正后的最终结果。若新要求改变了方向、篇幅或格式，下一段输出必须给出完整、自包含的新版本，不得只回复“收到”“已调整”或声称已经修改而不交付成品；用户要求只输出正文时，就直接输出正文。与最新要求冲突的旧方向内容视为作废，不要继续补充、沿用或把它混入新版本。未被要求修改且仍然正确的内容无需无意义地重写，但不得以此为由省略修正版。'
  return `${DIRECTIVE_PREFIX}${head}\n用户插话原文：${spoken}\n即时反馈：${reply || '请优先遵循用户最新要求。'}\n${tail}`
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buf.length
    if (size > MAX_BODY) throw Object.assign(new Error('payload-too-large'), { status: 413 })
    chunks.push(buf)
  }
  if (!chunks.length) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw Object.assign(new Error('invalid-json'), { status: 400 })
  }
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
    lastError: '',
    lastVerdict: '',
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
        activity: null,
        lastStatus: 'idle',
      }
      states.set(id, state)
    }
    return state
  }

  function publish(state, feedback, patch) {
    Object.assign(feedback, patch)
    state.rev += 1
    if (feedback.reply && feedback.reply.length > 6000) feedback.reply = feedback.reply.slice(-6000)
  }

  async function supervise(agent, message, spoken, state, feedback, controller) {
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
      const prompt = [
        '【最近会话（从旧到新）】',
        ...(history.length ? history : ['（暂无历史记录）']),
        '',
        '【主代理当前活动】',
        ...(activityLines.length ? activityLines : ['主代理状态为运行中。']),
        '',
        '【用户刚刚的插话（请据此立即反馈）】',
        spoken,
      ].join('\n')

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
      let reply = parsed.reply.trim()
      if (!action) {
        // Be conservative if a model ignores the first-line protocol: never
        // infer cancel/adjust from arbitrary prose. Keep the reply visible.
        action = 'continue'
        reply = reply || raw.trim()
      }
      if (!reply) reply = action === 'stop' ? '收到，已请求叫停当前执行。' : action === 'adjust' ? '收到，已把这条反馈交给主代理下一步处理。' : '收到你的插话，主代理仍在继续当前任务。'
      const result = {
        phase: 'done',
        action,
        reply,
        delivered: false,
        cancelled: false,
        finishedAt: Date.now(),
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
          const messageText = directiveText(action, spoken, reply)
          const directive = {
            id: 'lf-directive-' + randomUUID(),
            role: 'user',
            source: { kind: 'user' },
            content: [{ type: 'text', text: messageText }],
          }
          if (typeof agent.steer === 'function') agent.steer(directive)
          else agent.followup(directive)
          result.delivered = true
          diag.delivered += 1
        }
      } catch (deliveryError) {
        result.deliveryError = String(deliveryError && deliveryError.message ? deliveryError.message : deliveryError)
        diag.lastError = 'delivery: ' + result.deliveryError
      }
      publish(state, feedback, result)
      diag.completed += 1
      diag.lastVerdict = action
    } catch (error) {
      const text = timedOut ? '监督模型响应超时，请稍后重试；主任务不受影响。' : String(error && error.message ? error.message : error)
      diag.errors += 1
      diag.lastError = text
      publish(state, feedback, { phase: 'error', error: text, finishedAt: Date.now() })
    } finally {
      clearTimeout(timer)
      state.controllers.delete(controller)
    }
  }

  function startSupervisor(agent, message, spoken, source) {
    const state = stateFor(agent.id)
    if (state.byMessage.has(message.id)) return false
    const controller = new AbortController()
    const now = Date.now()
    const feedback = {
      id: 'lf-' + state.nextId++,
      messageId: String(message.id),
      text: spoken,
      source: source || 'native',
      phase: 'thinking',
      action: null,
      reply: '',
      error: '',
      delivered: false,
      cancelled: false,
      createdAt: now,
      startedAt: now,
      finishedAt: null,
    }
    state.feedback.push(feedback)
    state.byMessage.set(message.id, feedback)
    if (state.feedback.length > MAX_FEEDBACK) {
      const removed = state.feedback.splice(0, state.feedback.length - MAX_FEEDBACK)
      for (const item of removed) state.byMessage.delete(item.messageId)
    }
    state.controllers.add(controller)
    state.rev += 1
    diag.started += 1
    setTimeout(() => { void supervise(agent, message, spoken, state, feedback, controller) }, 0)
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
    const offFrame = ctx.on('agent/assistant-stream', (payload) => {
      diag.frameEvents += 1
      try {
        const agent = payload && payload.agent
        const frame = payload && payload.frame
        if (!agent || !frame) return
        const state = stateFor(agent.id)
        if (frame.type === 'start') {
          state.activity = { turn: frame.turn, step: frame.step, text: '', tools: [], startedAt: Date.now() }
        } else if (frame.type === 'chunk' && frame.chunk) {
          if (!state.activity) state.activity = { turn: null, step: null, text: '', tools: [], startedAt: Date.now() }
          const chunk = frame.chunk
          if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
            state.activity.text = (state.activity.text + chunk.text).slice(-1800)
          } else if (chunk.type === 'tool-call-delta' && chunk.name && !state.activity.tools.includes(chunk.name)) {
            state.activity.tools.push(chunk.name)
            if (state.activity.tools.length > 12) state.activity.tools.shift()
          }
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
        state.rev += 1
      } catch { /* status is diagnostic only */ }
    })
    return () => {
      try { offInserted && offInserted() } catch {}
      try { offFrame && offFrame() } catch {}
      try { offStatus && offStatus() } catch {}
      for (const state of states.values()) {
        for (const controller of state.controllers) {
          try { controller.abort() } catch {}
        }
        state.controllers.clear()
      }
    }
  }, 'dsh-live-feedback: observe running sessions')

  ctx.effect(() => webServer.register({
    kind: 'prefix',
    path: API_PATH,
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
          return send(200, { ok: true, name, version: VERSION, ...diag, trackedSessions: states.size })
        }
        if (req.method === 'GET' && path === '/state') {
          const sessionId = (url.searchParams.get('sessionId') || '').trim()
          if (!sessionId) return send(400, { ok: false, error: 'session-required' })
          const agent = agents && typeof agents.get === 'function' ? agents.get(sessionId) : null
          const state = stateFor(sessionId)
          return send(200, {
            ok: true,
            rev: state.rev,
            running: !!(agent && agent.status === 'running'),
            status: agent && typeof agent.status === 'string' ? agent.status : 'unknown',
            feedback: state.feedback.slice(-8),
          })
        }
        if (req.method === 'POST' && path === '/interject') {
          const body = await readBody(req)
          const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
          const text = typeof body.text === 'string' ? body.text.trim() : ''
          if (!sessionId || !text) return send(400, { ok: false, error: 'session-and-text-required' })
          if (text.length > MAX_INTERJECTION) return send(413, { ok: false, error: 'interjection-too-long', max: MAX_INTERJECTION })
          if (!agents || typeof agents.get !== 'function') return send(503, { ok: false, error: 'agents-unavailable' })
          const agent = agents.get(sessionId)
          if (!agent) return send(404, { ok: false, error: 'agent-not-found' })
          if (agent.status !== 'running') return send(409, { ok: false, error: 'agent-not-running' })
          if (typeof agent.steer !== 'function') return send(503, { ok: false, error: 'steer-unavailable' })
          const message = {
            id: 'lf-user-' + randomUUID(),
            role: 'user',
            source: { kind: 'user' },
            content: [{ type: 'text', text: OWN_PREFIX + text }],
          }
          agent.steer(message)
          startSupervisor(agent, message, text, 'live-feedback')
          return send(200, { ok: true, messageId: message.id })
        }
        return send(404, { ok: false, error: 'not-found' })
      } catch (error) {
        return send(error && error.status ? error.status : 500, { ok: false, error: String(error && error.message ? error.message : error) })
      }
    },
  }), 'dsh-live-feedback: http api')
}
