import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { apply, name, version } from '../index.js'

const API = '/dsh-live-feedback/api'

function userMessage(id, text, source = { kind: 'user' }) {
  return { id, role: 'user', source, content: [{ type: 'text', text }] }
}

function harness(replyFor, options = {}) {
  const handlers = new Map()
  const backing = options.backing || new Map()
  const services = { agents: { get: (id) => env.agentById.get(id) } }
  const env = { handlers, llmCalls: [], route: null, agentById: new Map(), promptSections: [], backing, opened: false, storageCloses: 0, dispose() {} }
  if (options.storage) {
    services.storageDomain = {
      async open(spec) {
        if (env.opened) throw new Error('already-open')
        if (options.failOpen) throw new Error(options.failOpen)
        // The JSON backend requires lowercase SQL/file-safe slugs.
        assert.match(spec.name, /^[a-z][a-z0-9_]*$/)
        assert.equal(spec.name, 'dsh_live_feedback')
        assert.equal(spec.version, 1)
        assert.equal(spec.layout, 'per-record')
        assert.equal(spec.invalidRecords, 'backup-and-skip')
        env.opened = true
        return {
          table(tableName) {
            assert.equal(tableName, 'sessions')
            return {
              get(key) { return env.backing.get(key) },
              async put(key, value) {
                if (options.failPut) throw new Error(options.failPut)
                const accepted = spec.tables.sessions.valueSchema.parse(JSON.parse(JSON.stringify(value)))
                await Promise.resolve()
                env.backing.set(key, accepted)
              },
            }
          },
          async close() {
            env.opened = false
            env.storageCloses += 1
          },
        }
      },
    }
  }
  services.systemPrompt = {
    section(config) {
      env.promptSections.push(config)
      return () => { config.retired = true }
    },
  }
  services.llm = {
    stream(request) {
      env.llmCalls.push(request)
      const raw = replyFor(request, env.llmCalls.length)
      return (async function* () {
        const pieces = Array.isArray(await raw) ? await raw : [await raw]
        let finished = false
        for (const piece of pieces) {
          if (piece instanceof Error) throw piece
          if (typeof piece === 'object' && piece && piece.type === 'finish') {
            finished = true
            yield piece
          } else if (typeof piece === 'object' && piece && piece.type) yield piece
          else yield { type: 'text-delta', text: String(piece) }
        }
        if (!finished) yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const ctx = {
    llm: services.llm,
    webServer: {
      register(route) {
        env.route = route
        return () => {}
      },
    },
    get(key) { return services[key] },
    on(event, fn) {
      const set = handlers.get(event) || new Set()
      set.add(fn)
      handlers.set(event, set)
      return () => set.delete(fn)
    },
    effect(fn) {
      const off = fn()
      if (typeof off === 'function') {
        const previous = env.dispose
        env.dispose = async () => { await previous(); await off() }
      }
    },
  }
  apply(ctx)

  class FakeAgent {
    constructor(id) {
      this.id = id
      this.status = 'running'
      this.inbox = { nextStep: [], nextTurn: [] }
      this.model = { current: () => ({ provider: 'test-provider', model: 'test-model' }) }
      this.ctx = { systemPrompt: services.systemPrompt }
      this.events = []
      this.session = { snapshotEvents: () => this.events }
      this.cancelCalls = []
      this.cancelArgs = []
      this.steers = []
      this.followups = []
      env.agentById.set(id, this)
    }
    emit(message) {
      for (const fn of handlers.get('agent/inbox/inserted') || []) fn({ agent: this, message })
    }
    emitClaimed(message, turn) {
      for (const fn of handlers.get('agent/inbox/claimed') || []) fn({ agent: this, message, turn })
    }
    emitFrame(frame) {
      for (const fn of handlers.get('agent/assistant-stream') || []) fn({ agent: this, frame })
    }
    emitStatus(status) {
      this.status = status
      for (const fn of handlers.get('agent/status') || []) fn({ agent: this, status })
    }
    emitAssistant({ text, seq, toolCall = false, turn = 1, step = 1, attemptId = 'attempt-' + seq }) {
      const content = [{ type: 'text', text }]
      if (toolCall) content.push({ type: 'tool-call', name: 'run_code' })
      this.events.push({
        seq,
        type: 'assistant/message',
        time: Date.now(),
        data: { message: { role: 'assistant', content } },
      })
      this.emitFrame({ type: 'start', attemptId, revision: 1, turn, step })
      this.emitFrame({
        type: 'chunk', attemptId, revision: 1, index: 0, time: Date.now(),
        chunk: { type: 'text-delta', text },
      })
      if (toolCall) {
        this.emitFrame({
          type: 'chunk', attemptId, revision: 1, index: 1, time: Date.now(),
          chunk: { type: 'tool-call-delta', name: 'run_code' },
        })
      }
      this.emitFrame({
        type: 'end', attemptId, revision: 1, index: toolCall ? 2 : 1,
        outcome: { kind: 'committed', eventType: 'assistant/message', seq },
      })
    }
    stopping() {
      return Promise.all([...(handlers.get('agent/turn-stopping') || [])].map((fn) => fn({ agent: this })))
    }
    // Mirror the order in DSH's ReactLoopInbox: splice into the projection
    // first, then publish agent/inbox/inserted.
    steer(message) { this.inbox.nextStep.push(message); this.steers.push(message); this.emit(message) }
    followup(message) { this.inbox.nextTurn.push(message); this.followups.push(message); this.emit(message) }
    inject(message, lane = 'nextTurn') { this.inbox[lane === 'nextStep' ? 'nextStep' : 'nextTurn'].push(message); this.emit(message) }
    cancel(options, settings) { this.cancelCalls.push(options); this.cancelArgs.push([options, settings]) }
  }
  env.agent = new FakeAgent('session-test')
  env.agentById.set(env.agent.id, env.agent)
  env.health = async () => {
    let status = 0
    let body = ''
    await env.route.handler(
      { method: 'GET', url: API + '/health' },
      { writableEnded: false, writeHead(code) { status = code }, end(text) { body = text; this.writableEnded = true } },
    )
    assert.equal(status, 200)
    return JSON.parse(body)
  }
  env.state = async (id = env.agent.id) => {
    let body = ''
    await env.route.handler(
      { method: 'GET', url: API + '/state?sessionId=' + encodeURIComponent(id) },
      { writableEnded: false, writeHead() {}, end(text) { body = text; this.writableEnded = true } },
    )
    return JSON.parse(body)
  }
  return env
}

async function waitFor(predicate, timeout = 1500) {
  const until = Date.now() + timeout
  while (Date.now() < until) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.fail('timed out waiting for asynchronous supervisor')
}

test('exports expect the standard Cordis host plugin shape', () => {
  assert.equal(name, 'dsh-live-feedback')
  const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(patch, /-\s+id:\s*ui-conversation\s*\n\s+config:\s*\n\s+busyEnter:\s*steer/)
})

test('private HTTP routes require DSH admission and the manifest declares the supported engine', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(manifest.engines.dsh, '>=0.2.3')
  assert.equal(manifest.engines.node, '>=20.3')
  const env = harness(() => 'ACTION: continue\n收到。')
  assert.equal(env.route.kind, 'prefix')
  assert.equal(env.route.path, API)
  assert.equal(env.route.auth, 'required')
  env.dispose()
})

test('package version, runtime export and /health advertise the same release', async () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(version, manifest.version)
  const env = harness(() => 'ACTION: continue\n收到。')
  assert.equal((await env.health()).version, version)
  assert.equal((await env.health()).version, '0.5.1')
  await env.dispose()
})

test('keeps every feedback record and its deduplication key for the whole session', async () => {
  const env = harness(() => 'ACTION: continue\n收到。')
  for (let i = 1; i <= 24; i++) env.agent.steer(userMessage('all-' + i, '第 ' + i + ' 条插话'))
  await waitFor(async () => (await env.health()).completed === 24)
  const state = await env.state()
  assert.equal(state.feedback.length, 24)
  assert.deepEqual(state.feedback.map((item) => item.id), Array.from({ length: 24 }, (_, i) => 'lf-' + (i + 1)))
  assert.equal(state.feedback[0].text, '第 1 条插话')
  assert.equal(state.feedback[23].text, '第 24 条插话')
  // An old record still participates in idempotency: replaying its inbox id
  // must not create another card after later messages have arrived.
  env.agent.steer(userMessage('all-1', '第 1 条插话'))
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal((await env.health()).started, 24)
  assert.equal((await env.state()).feedback.length, 24)
  await env.dispose()
})

test('native running Enter/steer triggers independent supervisor and delivers an adjust directive', async () => {
  const env = harness(() => 'ACTION: adjust\n收到，我会让主代理改为只核对这一项。')
  const original = userMessage('native-enter-1', '先别做全量，只核对第 3 项。')
  env.agent.steer(original)

  await waitFor(async () => (await env.health()).completed === 1)
  const health = await env.health()
  assert.equal(health.triggered, 1)
  assert.equal(health.started, 1)
  assert.equal(health.delivered, 1)
  assert.equal(health.cancelled, 0)
  assert.equal(health.errors, 0)
  assert.equal(health.lastVerdict, 'adjust')
  assert.equal(env.llmCalls.length, 1)
  assert.equal(env.llmCalls[0].provider, 'test-provider')
  assert.equal(env.llmCalls[0].model, 'test-model')
  assert.match(env.llmCalls[0].messages[0].content[0].text, /先别做全量，只核对第 3 项/)
  assert.equal(env.agent.steers.length, 2)
  assert.equal(env.agent.steers[0], original)
  assert.match(env.agent.steers[1].content[0].text, /^\[实时反馈·监督建议\]/)
  assert.match(env.agent.steers[1].content[0].text, /先别做全量，只核对第 3 项/)
  // Regression: the fixed tail must request the corrected deliverable, not a
  // bare acknowledgement. A live adjust run only replied "已按新要求调整".
  assert.match(env.agent.steers[1].content[0].text, /直接交付修正后的最终结果/)
  assert.match(env.agent.steers[1].content[0].text, /完整、自包含的新版本/)
  assert.match(env.agent.steers[1].content[0].text, /不得只回复“收到”“已调整”/)
  assert.doesNotMatch(env.agent.steers[1].content[0].text, /先简短确认你如何调整/)
  assert.equal(env.agent.cancelCalls.length, 0)

  const state = await env.state()
  assert.equal(state.running, true)
  assert.equal(state.feedback.length, 1)
  assert.equal(state.feedback[0].phase, 'done')
  assert.equal(state.feedback[0].action, 'adjust')
  assert.equal(state.feedback[0].reply, '收到，我会让主代理改为只核对这一项。')
  assert.equal(state.feedback[0].text, '先别做全量，只核对第 3 项。')
  await env.dispose()
})

test('Ctrl+Enter/queue lane is ignored: no supervisor, no extra message, original stays queued', async () => {
  const env = harness(() => 'ACTION: continue\n收到。')
  const queued = userMessage('native-ctrl-enter-1', '做完之后顺便总结一下。')
  env.agent.followup(queued)
  await new Promise((resolve) => setTimeout(resolve, 40))
  const health = await env.health()
  assert.equal(health.ignoredNotSteer, 1)
  assert.equal(health.triggered, 0)
  assert.equal(health.started, 0)
  assert.equal(env.llmCalls.length, 0)
  assert.deepEqual(env.agent.followups, [queued])
  assert.equal(env.agent.steers.length, 0)
  assert.equal((await env.state()).feedback.length, 0)
  await env.dispose()
})

test('idle normal sending and non-user/own injections never trigger supervisor', async () => {
  const env = harness(() => 'ACTION: continue\n收到。')
  env.agent.status = 'idle'
  env.agent.steer(userMessage('idle-1', '新任务'))
  env.agent.status = 'running'
  env.agent.inject(userMessage('context-1', 'runtime notice', { kind: 'system' }))
  env.agent.steer(userMessage('directive-1', '[实时反馈·监督建议] already delivered'))
  const injected = { id: 'injected-1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'silent injection' }] }
  env.agent.inject(injected)
  await new Promise((resolve) => setTimeout(resolve, 40))
  const health = await env.health()
  assert.equal(health.ignoredNotRunning, 1)
  assert.equal(health.ignoredOwn, 1)
  assert.equal(health.triggered, 0)
  assert.equal(health.started, 0)
  assert.equal(env.llmCalls.length, 0)
  await env.dispose()
})

test('continue verdict acknowledges without injecting a directive or cancelling', async () => {
  const env = harness(() => 'ACTION: continue\n收到了，主代理还在做，目前不用改方向。')
  env.agent.steer(userMessage('continue-1', '现在做到哪了？'))
  await waitFor(async () => (await env.health()).completed === 1)
  const health = await env.health()
  assert.equal(health.lastVerdict, 'continue')
  assert.equal(health.delivered, 0)
  assert.equal(health.cancelled, 0)
  assert.equal(env.agent.steers.length, 1)
  assert.equal(env.agent.cancelCalls.length, 0)
  assert.match((await env.state()).feedback[0].reply, /主代理还在做/)
  await env.dispose()
})

test('stop verdict cancels current activity and steers a stop/handoff directive', async () => {
  const env = harness(() => 'ACTION: stop\n先停，已经请求中止这次执行。')
  env.agent.steer(userMessage('stop-1', '立刻停下来，不要继续删除。'))
  await waitFor(async () => (await env.health()).completed === 1)
  const health = await env.health()
  assert.equal(health.lastVerdict, 'stop')
  assert.equal(health.delivered, 1)
  assert.equal(health.cancelled, 1)
  assert.deepEqual(env.agent.cancelCalls, [{ kind: 'user' }])
  assert.equal(env.agent.steers.length, 2)
  const directive = env.agent.steers[1].content[0].text
  assert.match(directive, /^\[实时反馈·监督建议\]/)
  assert.match(directive, /停止当前方向/)
  assert.match(directive, /立刻停下来，不要继续删除/)
  assert.equal((await env.state()).feedback[0].action, 'stop')
  await env.dispose()
})

test('streamed action header is parsed correctly and malformed prose degrades safely', async () => {
  const env = harness((_request, count) => count === 1
    ? ['ACTION: ad', 'just\n已收到，我让主代理优先处理新要求。']
    : '我认为可能应该继续。')
  env.agent.steer(userMessage('stream-1', '改成先回复我。'))
  await waitFor(async () => (await env.health()).completed === 1)
  const first = (await env.state()).feedback[0]
  assert.equal(first.action, 'adjust')
  assert.equal(first.delivered, true)
  assert.equal(first.reply, '已收到，我让主代理优先处理新要求。')

  env.agent.steer(userMessage('malformed-1', '还在吗？'))
  await waitFor(async () => (await env.health()).completed === 2)
  const second = (await env.state()).feedback[1]
  assert.equal(second.action, 'continue')
  assert.equal(second.delivered, false)
  assert.equal(second.reply, '我认为可能应该继续。')
  assert.equal(env.agent.cancelCalls.length, 0)
  assert.equal(env.agent.steers.length, 3) // two originals + one directive from the adjust verdict only
  assert.equal(env.agent.steers.filter((m) => m.content[0].text.startsWith('[实时反馈·监督建议]')).length, 1)
  await env.dispose()
})

test('duplicate inbox events are idempotent and supervisor errors do not touch the main task', async () => {
  const env = harness(() => new Error('simulated model outage'))
  const message = userMessage('dup-1', '顺便改一下标题。')
  env.agent.steer(message)
  env.agent.emit(message) // duplicate delivery of the exact same inbox message id
  await waitFor(async () => (await env.health()).errors === 1)
  const health = await env.health()
  assert.equal(health.started, 1)
  assert.equal(health.errors, 1)
  assert.equal(health.delivered, 0)
  assert.equal(health.cancelled, 0)
  assert.equal(env.agent.steers.length, 1)
  assert.equal(env.agent.cancelCalls.length, 0)
  const item = (await env.state()).feedback[0]
  assert.equal(item.phase, 'error')
  assert.match(item.error, /simulated model outage/)
  await env.dispose()
})

test('adjust + CANCEL: yes pre-empts the obsolete draft, remembers the correction, and retires it on a new turn', async () => {
  const env = harness(() => 'ACTION: adjust\nCANCEL: yes\n明白，改成海边看日落，不再写爬山。')
  const original = userMessage('preempt-1', '不要写爬山了，改成去海边看日落，只保留上午和傍晚两项。')
  env.agent.steer(original)

  await waitFor(async () => (await env.health()).completed === 1)
  const health = await env.health()
  assert.equal(health.delivered, 1)
  assert.equal(health.preempted, 1)
  assert.equal(health.constraintsRemembered, 1)
  assert.equal(health.constraintSections, 1)
  // The old generation is cancelled, but the user's next-step steer survives.
  assert.deepEqual(env.agent.cancelArgs, [[{ kind: 'user' }, { keepInbox: true }]])
  assert.equal(env.agent.steers.length, 2)
  const directive = env.agent.steers[1].content[0].text
  assert.match(directive, /已请求停止旧的生成/)
  assert.match(directive, /旧方向在本轮已经作废/)
  assert.match(directive, /完整、自包含的新版本/)
  assert.match(directive, /不要写爬山了，改成去海边看日落/)

  let state = await env.state()
  assert.equal(state.feedback[0].action, 'adjust')
  assert.equal(state.feedback[0].interruptRequested, true)
  assert.equal(state.feedback[0].interrupted, true)
  assert.equal(state.constraints.length, 1)
  assert.equal(state.constraints[0].id, 'C1')
  assert.equal(state.supervisorPending, 0)
  assert.equal(env.promptSections.length, 1)
  assert.equal(env.promptSections[0].name, 'dsh-live-feedback:active-constraints')
  assert.equal(env.promptSections[0].order, 9500)
  assert.equal(env.promptSections[0].interpolate, false)
  assert.match(env.promptSections[0].text(), /C1：不要写爬山了/)
  assert.match(env.promptSections[0].text(), /越靠后的条目在冲突时越优先/)
  assert.match(env.promptSections[0].text(), /以这里及用户更晚的明确要求为准/)

  // A pre-empted steer can reopen as a new turn. Its directive migrates the
  // dynamic constraint with it instead of losing it at the turn boundary.
  env.agent.emitClaimed(original, 2)
  assert.equal(env.promptSections[0].text().includes('C1：不要写爬山了'), true)
  env.agent.emitClaimed(env.agent.steers[1], 2)
  state = await env.state()
  assert.equal(state.constraints.length, 1)
  assert.equal(state.constraints[0].turn, 2)
  assert.match(env.promptSections[0].text(), /C1：不要写爬山了/)
  // Still the same turn: the constraint remains system-level and active.
  env.agent.emitClaimed(userMessage('same-turn-followup', '上午安排再早一点。'), 2)
  assert.match(env.promptSections[0].text(), /C1：不要写爬山了/)
  // A genuinely new user turn retires it; the section's dynamic text is empty.
  env.agent.emitClaimed(userMessage('brand-new-turn', '我们开始一个完全无关的新任务。'), 3)
  state = await env.state()
  assert.equal(state.constraints.length, 0)
  assert.equal(env.promptSections[0].text(), '')
  assert.equal((await env.health()).constraintsCleared, 1)
  await env.dispose()
  assert.equal(env.promptSections[0].retired, true)
})

test('streamed CANCEL control lines never leak into the visible reply', async () => {
  const env = harness(() => ['ACTION: adjust\n', 'CAN', 'CEL: ye', 's\n', '**以你最新一条为准**，只保留上午和傍晚。'])
  env.agent.steer(userMessage('stream-cancel', '取消爬山，改成海边看日落。'))
  await waitFor(async () => (await env.health()).completed === 1)
  const item = (await env.state()).feedback[0]
  assert.equal(item.action, 'adjust')
  assert.equal(item.interruptRequested, true)
  assert.equal(item.reply, '**以你最新一条为准**，只保留上午和傍晚。')
  assert.doesNotMatch(item.reply, /CANCEL|CAN|ye\b/i)
  assert.equal(env.agent.cancelArgs[0][1].keepInbox, true)
  await env.dispose()
})

test('turn-stopping awaits an in-flight verdict; adjust steers before release so the turn cannot go idle first', async () => {
  let release
  const env = harness((_request, count) => count === 1
    ? new Promise((resolve) => { release = resolve })
    : Promise.resolve('ACTION: continue\n收到。'))
  env.agent.steer(userMessage('closing-race-1', '停止写爬山，改成海边看日落。'))
  await waitFor(() => env.llmCalls.length === 1)
  await waitFor(() => typeof release === 'function')

  let settled = false
  const barrier = env.agent.stopping().then(() => { settled = true })
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(settled, false, 'turn-stopping must wait for the pending supervisor')
  assert.equal((await env.health()).barrierWaits, 1)
  assert.equal((await env.state()).supervisorPending, 1)

  release('ACTION: adjust\nCANCEL: yes\n明白，改成海边看日落，以你最新要求为准。')
  await barrier
  assert.equal(settled, true)
  const health = await env.health()
  assert.equal(health.completed, 1)
  assert.equal(health.delivered, 1)
  assert.equal(health.barrierReleases, 1)
  // At the closing edge generation has already ended, so there is nothing to
  // abort. The steer directive itself supplies fresh inbox input and keeps
  // this same turn open for another step.
  assert.equal(health.preempted, 0)
  assert.equal(env.agent.cancelCalls.length, 0)
  assert.equal(env.agent.steers.length, 2)
  assert.match(env.agent.steers[1].content[0].text, /^\[实时反馈·监督建议\]/)
  assert.match(env.agent.steers[1].content[0].text, /停止写爬山，改成海边看日落/)
  const state = await env.state()
  assert.equal(state.supervisorPending, 0)
  assert.equal(state.feedback[0].delivered, true)
  assert.equal(state.feedback[0].interrupted, false)
  assert.equal(state.constraints[0].text, '停止写爬山，改成海边看日落。')
  await env.dispose()
})

test('rapid interjections keep separate ordered cards; supervisors run FIFO and later verdict sees earlier constraints', async () => {
  const resolvers = []
  const env = harness(() => new Promise((resolve) => { resolvers.push(resolve) }))
  const first = userMessage('fifo-1', '第一条：改成海边看日落。')
  const second = userMessage('fifo-2', '第二条：在此基础上再准备两个备选。')
  env.agent.steer(first)
  env.agent.steer(second)

  await waitFor(() => resolvers.length === 1)
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal(env.llmCalls.length, 1, 'the second supervisor must wait for the first')
  let state = await env.state()
  assert.equal(state.feedback.length, 2)
  assert.deepEqual(state.feedback.map((item) => item.id), ['lf-1', 'lf-2'])
  assert.deepEqual(state.feedback.map((item) => item.text), [first.content[0].text, second.content[0].text])
  assert.deepEqual(state.feedback.map((item) => item.messageIds), [['fifo-1'], ['fifo-2']])
  assert.deepEqual(state.feedback.map((item) => item.phase), ['thinking', 'thinking'])
  assert.equal(state.supervisorPending, 2)
  assert.equal((await env.health()).started, 2)

  resolvers.shift()('ACTION: adjust\nCANCEL: no\n明白，改成海边看日落。')
  await waitFor(async () => (await env.health()).completed === 1)
  await waitFor(() => env.llmCalls.length === 2)
  state = await env.state()
  assert.equal(state.feedback[0].phase, 'done')
  assert.equal(state.feedback[0].reply, '明白，改成海边看日落。')
  assert.equal(state.feedback[1].phase, 'thinking')
  assert.equal(state.feedback[1].reply, '')
  assert.equal(env.agent.steers.length, 3)
  const firstDirective = env.agent.steers[2].content[0].text
  assert.match(firstDirective, /第一条：改成海边看日落。/)
  assert.doesNotMatch(firstDirective, /第二条：/)
  const secondPrompt = env.llmCalls[1].messages[0].content[0].text
  assert.match(secondPrompt, /第 2 条独立插话/)
  assert.match(secondPrompt, /以你最新一条为准/)
  assert.match(secondPrompt, /较早纠偏/)
  assert.match(secondPrompt, /第一条：改成海边看日落。/)

  resolvers.shift()('ACTION: adjust\nCANCEL: no\n明白，以你最新一条为准：主题仍是海边日落，再补充两个备选。')
  await waitFor(async () => (await env.health()).completed === 2)
  state = await env.state()
  assert.deepEqual(state.feedback.map((item) => item.id), ['lf-1', 'lf-2'])
  assert.equal(state.feedback[1].phase, 'done')
  assert.match(state.feedback[1].reply, /以你最新一条为准/)
  assert.equal(env.agent.steers.length, 4)
  assert.match(env.agent.steers[3].content[0].text, /第二条：在此基础上再准备两个备选。/)
  assert.deepEqual(state.constraints.map((item) => item.id), ['C1', 'C2'])
  const rendered = env.promptSections[0].text()
  assert.match(rendered, /C1：第一条：改成海边看日落。/)
  assert.match(rendered, /C2：第二条：在此基础上再准备两个备选。/)
  assert.ok(rendered.indexOf('C2：') > rendered.indexOf('C1：'))
  const health = await env.health()
  assert.equal(health.started, 2)
  assert.equal(health.delivered, 2)
  assert.equal(health.errors, 0)
  await env.dispose()
})

test('durable history survives restart: keeps all records, stable numbers, and deduplication keys', async () => {
  const backing = new Map()
  const firstRun = harness(() => 'ACTION: adjust\nCANCEL: no\n收到，转为只改一处。', { storage: true, backing })
  await waitFor(async () => (await firstRun.health()).storage === 'ready')
  const original = userMessage('persist-1', '只改这一处，别碰其他文件。')
  firstRun.agent.steer(original)
  await waitFor(async () => (await firstRun.health()).completed === 1)
  await waitFor(async () => (await firstRun.health()).persistPending === 0)
  let health = await firstRun.health()
  assert.equal(health.persisted, 2, 'one tiny write on acceptance and one final write; never per stream chunk')
  assert.equal(backing.get('session-test').feedback.length, 1)
  await firstRun.dispose()
  assert.equal(firstRun.opened, false)
  assert.equal(firstRun.storageCloses, 1)

  // A fresh plugin instance has no in-memory state, only the durable record.
  const secondRun = harness(() => 'ACTION: continue\n收到。', { storage: true, backing })
  await waitFor(async () => (await secondRun.health()).storage === 'ready')
  secondRun.agent.status = 'idle'
  let state = await secondRun.state()
  assert.equal(state.historyReady, true)
  assert.equal(state.feedback.length, 1)
  assert.equal(state.feedback[0].id, 'lf-1')
  assert.equal(state.feedback[0].text, original.content[0].text)
  assert.equal(state.feedback[0].reply, '收到，转为只改一处。')
  assert.equal(state.feedback[0].action, 'adjust')
  assert.equal(state.feedback[0].phase, 'done')
  assert.equal(state.feedback[0].delivered, true)
  assert.equal(state.running, false, 'old transient state is not mistaken for a live turn')
  assert.equal(state.constraints.length, 0, 'turn-scoped constraints are not resurrected')

  // Replaying the durable inbox id is idempotent, and the next genuine
  // interjection continues at #2 rather than resetting to #1.
  secondRun.agent.steer(original)
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal((await secondRun.state()).feedback.length, 1)
  secondRun.agent.status = 'running'
  secondRun.agent.steer(userMessage('persist-2', '再补一条。'))
  await waitFor(async () => (await secondRun.health()).completed === 1)
  await waitFor(async () => (await secondRun.health()).persistPending === 0)
  state = await secondRun.state()
  assert.deepEqual(state.feedback.map((item) => item.id), ['lf-1', 'lf-2'])
  assert.deepEqual(state.feedback.map((item) => item.text), [original.content[0].text, '再补一条。'])
  health = await secondRun.health()
  assert.equal(health.started, 1)
  assert.equal(health.restored, 1)
  assert.equal(health.storage, 'ready')
  await secondRun.dispose()
})

test('an interrupted durable record comes back as a saved error, not a spinner or lost words', async () => {
  const backing = new Map([['session-crashed', {
    rev: 4,
    nextId: 8,
    updatedAt: 1,
    feedback: [{
      id: 'lf-7', messageId: 'crash-7', messageIds: ['crash-7'], text: '先别发布，等我确认。', source: 'native',
      phase: 'replying', action: null, reply: '已收到，正在判断', error: '', delivered: false, cancelled: false,
      interrupted: false, interruptRequested: false, createdAt: 1, startedAt: 1, finishedAt: null,
    }],
  }]])
  const env = harness(() => 'ACTION: continue\n收到。', { storage: true, backing })
  await waitFor(async () => (await env.health()).storage === 'ready')
  const state = await env.state('session-crashed')
  assert.equal(state.historyReady, true)
  assert.equal(state.feedback.length, 1)
  assert.equal(state.feedback[0].text, '先别发布，等我确认。')
  assert.equal(state.feedback[0].phase, 'error')
  assert.match(state.feedback[0].error, /DSH 上次退出时反馈尚未完成/)
  await waitFor(async () => (await env.health()).persistPending === 0)
  assert.equal(backing.get('session-crashed').feedback[0].phase, 'error')
  env.agent.id = 'session-crashed'
  env.agentById.set(env.agent.id, env.agent)
  env.agent.steer(userMessage('after-crash', '继续。'))
  await waitFor(async () => (await env.health()).completed === 1)
  assert.deepEqual((await env.state('session-crashed')).feedback.map((item) => item.id), ['lf-7', 'lf-8'])
  await env.dispose()
})

test('storage failure degrades to in-memory live feedback without breaking the main task', async () => {
  const env = harness(() => 'ACTION: continue\n收到。', { storage: true, failOpen: 'disk unavailable' })
  await waitFor(async () => (await env.health()).storage === 'unavailable')
  env.agent.steer(userMessage('fallback-1', '只问一句进度。'))
  await waitFor(async () => (await env.health()).completed === 1)
  const state = await env.state()
  assert.equal(state.historyReady, true, 'memory-only fallback must not leave the UI waiting forever')
  assert.equal(state.feedback.length, 1)
  assert.equal(state.feedback[0].reply, '收到。')
  assert.equal(env.agent.status, 'running')
  await env.dispose()
})

test('FOLLOWUP: yes schedules one completion notice on the same root and holds the close barrier until it is ready', async () => {
  let releaseNotice
  const env = harness((request) => {
    if (request.maxTokens === 420) {
      return new Promise((resolve) => {
        releaseNotice = () => resolve([
          '写完了。最终交付的是约 150 字的海边日落版，已按你后来缩短篇幅的要求处理。',
          { type: 'finish', reason: { kind: 'stop' } },
        ])
      })
    }
    return 'ACTION: adjust\nCANCEL: no\nFOLLOWUP: yes\n明白，改成 150 字；写完后我会把最终结果追加通知给你。'
  })
  env.agent.steer(userMessage('notify-1', '写完后请把最终结果告诉我。'))
  await waitFor(async () => (await env.health()).completed === 1)
  let state = await env.state()
  assert.equal(state.feedback.length, 1)
  assert.equal(state.feedback[0].id, 'lf-1')
  assert.equal(state.feedback[0].reply, '明白，改成 150 字；写完后我会把最终结果追加通知给你。')
  assert.equal(state.feedback[0].followupRequested, true)
  assert.equal(state.feedback[0].notifications.length, 1)
  assert.equal(state.feedback[0].notifications[0].id, 'lf-1-n1')
  assert.equal(state.feedback[0].notifications[0].phase, 'waiting')
  assert.equal(env.llmCalls.length, 1, 'asking for a future notice does not spend a second call immediately')

  let closed = false
  const stopping = env.agent.stopping().then(() => { closed = true })
  await waitFor(() => typeof releaseNotice === 'function')
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal(closed, false, 'the main turn must not be allowed to close before its promised follow-up is produced')
  state = await env.state()
  assert.equal(state.feedback[0].notifications[0].phase, 'thinking')
  assert.equal(state.feedback[0].reply, '明白，改成 150 字；写完后我会把最终结果追加通知给你。', 'generating the notice never rewrites the immediate reply')
  assert.equal(env.llmCalls[1].maxTokens, 420)
  assert.match(env.llmCalls[1].messages[0].content[0].text, /用户当时插话：写完后请把最终结果告诉我/)

  releaseNotice()
  await stopping
  assert.equal(closed, true)
  state = await env.state()
  assert.equal(state.feedback.length, 1, 'the follow-up is nested, never a new top-level feedback card')
  assert.equal(state.feedback[0].id, 'lf-1')
  assert.equal(state.feedback[0].notifications[0].phase, 'done')
  assert.match(state.feedback[0].notifications[0].reply, /最终交付的是约 150 字/)
  assert.equal(state.feedback[0].notifications[0].id, 'lf-1-n1')
  const health = await env.health()
  assert.equal(health.notificationsScheduled, 1)
  assert.equal(health.notificationsCompleted, 1)
  assert.equal(health.barrierWaits, 1)
  await env.dispose()
})

test('multiple promised notices stay nested under their own roots and earlier roots see later corrections', async () => {
  const env = harness((request, call) => {
    if (request.maxTokens !== 420) {
      return `ACTION: continue\nFOLLOWUP: yes\n收到第 ${call} 条，先按计划做，结束后通知。`
    }
    const prompt = request.messages[0].content[0].text
    return prompt.includes('原反馈 #1')
      ? ['通知 #1：最终版本已缩短为 150 字，保留海边日落主题。']
      : ['通知 #2：150 字版本已经完成并交付。']
  })
  env.agent.steer(userMessage('multi-1', '写完请告诉我最终结果。'))
  await waitFor(async () => (await env.health()).completed === 1)
  env.agent.steer(userMessage('multi-2', '另外改成 150 字，写完后也告诉我。'))
  await waitFor(async () => (await env.health()).completed === 2)
  let state = await env.state()
  assert.deepEqual(state.feedback.map((item) => item.id), ['lf-1', 'lf-2'])
  assert.deepEqual(state.feedback.map((item) => item.notifications[0].id), ['lf-1-n1', 'lf-2-n1'])
  assert.equal(state.feedback[0].notifications[0].phase, 'waiting')
  assert.equal(state.feedback[1].notifications[0].phase, 'waiting')
  assert.equal(env.llmCalls.length, 2)

  await env.agent.stopping()
  state = await env.state()
  assert.equal(env.llmCalls.length, 4)
  assert.equal(state.feedback[0].notifications[0].phase, 'done')
  assert.equal(state.feedback[1].notifications[0].phase, 'done')
  assert.match(state.feedback[0].notifications[0].reply, /缩短为 150 字/)
  assert.match(state.feedback[1].notifications[0].reply, /150 字版本已经完成/)
  const firstPrompt = env.llmCalls[2].messages[0].content[0].text
  const secondPrompt = env.llmCalls[3].messages[0].content[0].text
  assert.match(firstPrompt, /原反馈 #1/)
  assert.match(firstPrompt, /之后用户又发过这些插话/)
  assert.match(firstPrompt, /#2 用户插话：另外改成 150 字/)
  assert.match(secondPrompt, /原反馈 #2/)
  assert.match(secondPrompt, /之后用户没有再发其他插话/)
  assert.equal(state.feedback[0].notifications[0].reply.includes('通知 #2'), false)
  await env.dispose()
})

test('follow-up control lines are stripped while streaming; no request and malformed prose remain safe', async () => {
  let calls = 0
  const env = harness(() => {
    calls += 1
    if (calls === 1) return [
      'ACTION: continue\nCANCEL: n', 'o\nFOLLOWUP: ye', 's\n', '收', '到，正在处理中。',
      { type: 'finish', reason: { kind: 'stop' } },
    ]
    return 'ACTION: continue\nCANCEL: no\nFOLLOWUP: no\n收到。'
  })
  env.agent.steer(userMessage('stream-control-1', '先继续，不需要完成后再提醒。'))
  await waitFor(async () => (await env.health()).completed === 1)
  let state = await env.state()
  assert.equal(state.feedback[0].reply, '收到，正在处理中。', 'partial CANCEL/FOLLOWUP headers never leak into visible text')
  assert.equal(state.feedback[0].notifications.length, 1)
  assert.equal(state.feedback[0].notifications[0].phase, 'waiting')
  await env.agent.stopping()
  assert.equal(env.llmCalls.length, 2, 'only the explicit yes scheduled a notice')

  env.agent.steer(userMessage('stream-control-2', '这条不要求追加。'))
  await waitFor(async () => (await env.health()).completed === 2)
  state = await env.state()
  assert.equal(state.feedback[1].reply, '收到。')
  assert.equal(state.feedback[1].followupRequested, false)
  assert.equal(state.feedback[1].notifications.length, 0)
  assert.equal(env.llmCalls.length, 3, 'FOLLOWUP: no never invokes the notifier')
  await env.dispose()
})

test('a failed or malformed final notice is shown as notice error, keeps the immediate reply, and never cancels the main task', async () => {
  let release
  const env = harness((request) => {
    if (request.maxTokens !== 420) return 'ACTION: continue\nFOLLOWUP: yes\n收到，做完告诉你最终结果。'
    return new Promise((resolve) => { release = () => resolve([
      { type: 'text-delta', text: '已写到一半，但' },
      { type: 'finish', reason: { kind: 'error', failure: { message: '通知模型断开' } } },
    ]) })
  })
  env.agent.steer(userMessage('notice-fail', '做完请通知我。'))
  await waitFor(async () => (await env.health()).completed === 1)
  const stopping = env.agent.stopping()
  await waitFor(() => typeof release === 'function')
  release()
  await stopping
  const state = await env.state()
  const notice = state.feedback[0].notifications[0]
  assert.equal(notice.phase, 'error')
  assert.match(notice.error, /通知模型断开/)
  assert.equal(notice.reply, '已写到一半，但', 'partial final notice is kept instead of lost')
  assert.equal(state.feedback[0].phase, 'done')
  assert.equal(state.feedback[0].reply, '收到，做完告诉你最终结果。')
  assert.equal(state.feedback[0].action, 'continue')
  assert.equal(env.agent.cancelCalls.length, 0)
  assert.equal((await env.health()).notificationsErrors, 1)
  await env.dispose()
})

test('completed notices and an interrupted notice both survive a restart with the right state', async () => {
  const backing = new Map()
  const replyFor = (request) => request.maxTokens === 420
    ? '最终稿已经完成，共 150 字，仍保留海边日落主题。'
    : 'ACTION: continue\nFOLLOWUP: yes\n收到，完成时告诉你结果。'
  const firstRun = harness(replyFor, { storage: true, backing })
  await waitFor(async () => (await firstRun.health()).storage === 'ready')
  firstRun.agent.steer(userMessage('durable-notice', '写完告诉我。'))
  await waitFor(async () => (await firstRun.health()).completed === 1)
  await firstRun.agent.stopping()
  await waitFor(async () => (await firstRun.health()).persistPending === 0)
  const saved = backing.get('session-test')
  assert.equal(saved.feedback[0].notifications[0].phase, 'done')
  await firstRun.dispose()

  const secondRun = harness(replyFor, { storage: true, backing })
  await waitFor(async () => (await secondRun.health()).storage === 'ready')
  const restored = await secondRun.state()
  assert.equal(restored.feedback[0].id, 'lf-1')
  assert.equal(restored.feedback[0].notifications[0].id, 'lf-1-n1')
  assert.equal(restored.feedback[0].notifications[0].phase, 'done')
  assert.match(restored.feedback[0].notifications[0].reply, /150 字/)
  assert.equal(secondRun.llmCalls.length, 0, 'a delivered notice is never re-generated on restart')
  await secondRun.dispose()

  const interruptedBacking = new Map([['session-interrupted-notice', {
    rev: 3, nextId: 2, updatedAt: 1,
    feedback: [{
      id: 'lf-1', messageId: 'interrupt-n1', messageIds: ['interrupt-n1'], text: '做完告诉我。', source: 'native',
      phase: 'done', action: 'continue', reply: '收到，做完告诉你。', followupRequested: true,
      notifications: [{ id: 'lf-1-n1', phase: 'replying', reply: '已经写好了', error: '', createdAt: 1, startedAt: 2, updatedAt: 2, finishedAt: null }],
      error: '', delivered: false, cancelled: false, interrupted: false, interruptRequested: false, createdAt: 1, startedAt: 1, finishedAt: 2,
    }],
  }]])
  const thirdRun = harness(replyFor, { storage: true, backing: interruptedBacking })
  await waitFor(async () => (await thirdRun.health()).storage === 'ready')
  const interrupted = await thirdRun.state('session-interrupted-notice')
  assert.equal(interrupted.feedback[0].reply, '收到，做完告诉你。')
  assert.equal(interrupted.feedback[0].notifications[0].phase, 'error')
  assert.match(interrupted.feedback[0].notifications[0].error, /追加通知尚未完成/)
  assert.equal(interrupted.feedback[0].notifications[0].reply, '已经写好了')
  assert.equal(thirdRun.llmCalls.length, 0)
  await thirdRun.dispose()
})

test('a progress question waits with reassurance, then mirrors real stage progress and ignores the final answer', async () => {
  const env = harness(() => 'ACTION: continue\nPROGRESS: yes\nFOLLOWUP: 0\n收到，还在处理；有真实进展我会更新在这张卡上。')
  env.agent.steer(userMessage('progress-1', '现在到哪一步了？'))
  await waitFor(async () => (await env.health()).completed === 1)
  let state = await env.state()
  assert.equal(state.feedback[0].progressWatch, true)
  assert.equal(state.feedback[0].reply, '收到，还在处理；有真实进展我会更新在这张卡上。')
  assert.equal(state.feedback[0].initialReply, state.feedback[0].reply)
  assert.equal(state.feedback[0].progressCount, 0)

  env.agent.emitAssistant({ seq: 1, text: '进展：修复代码已经完成，下一步运行测试。', toolCall: true })
  state = await env.state()
  assert.equal(state.feedback.length, 1)
  assert.equal(state.feedback[0].id, 'lf-1')
  assert.equal(state.feedback[0].reply, '进展：修复代码已经完成，下一步运行测试。')
  assert.equal(state.feedback[0].progressCount, 1)
  assert.equal(state.feedback[0].initialReply, '收到，还在处理；有真实进展我会更新在这张卡上。')
  assert.equal(env.llmCalls.length, 1, 'mirroring progress costs no extra model call')

  env.agent.emitAssistant({ seq: 2, text: '最终答案：全部都完成了。', toolCall: false })
  state = await env.state()
  assert.equal(state.feedback[0].reply, '进展：修复代码已经完成，下一步运行测试。', 'a final answer without tool calls must not overwrite the progress card')
  assert.equal(state.feedback[0].progressCount, 1)

  env.agent.emitStatus('idle')
  state = await env.state()
  assert.ok(state.feedback[0].progressEndedAt, 'idle finalizes the watch')
  assert.equal(state.feedback[0].reply, '进展：修复代码已经完成，下一步运行测试。')
  await env.dispose()
})

test('idle without a captured stage reply closes the progress watch honestly', async () => {
  const env = harness(() => 'ACTION: continue\nPROGRESS: yes\nFOLLOWUP: 0\n收到，还在处理，请稍等。')
  env.agent.steer(userMessage('progress-idle', '测试完了吗？'))
  await waitFor(async () => (await env.health()).completed === 1)
  env.agent.emitStatus('idle')
  const state = await env.state()
  assert.equal(state.feedback[0].progressWatch, true)
  assert.ok(state.feedback[0].progressEndedAt)
  assert.match(state.feedback[0].reply, /本轮没有捕获到可展示的新阶段进展/)
  await env.dispose()
})

test('PROGRESS only tracks continue verdicts so corrections are never overwritten by stage text', async () => {
  const env = harness(() => 'ACTION: adjust\nPROGRESS: yes\nFOLLOWUP: 0\n收到，我改成更短的版本。')
  env.agent.steer(userMessage('progress-adjust', '改成更短一点。'))
  await waitFor(async () => (await env.health()).completed === 1)
  env.agent.emitAssistant({ seq: 1, text: '进展：开始重写。', toolCall: true })
  const state = await env.state()
  assert.equal(state.feedback[0].action, 'adjust')
  assert.equal(state.feedback[0].progressWatch, false)
  assert.equal(state.feedback[0].reply, '收到，我改成更短的版本。')
  await env.dispose()
})

test('FOLLOWUP: 3 schedules milestones plus a completion notice; stage progress sends the next milestone and leftover milestones are skipped honestly', async () => {
  const env = harness((request) => {
    if (request.maxTokens !== 420) return 'ACTION: continue\nFOLLOWUP: 3\nPROGRESS: no\n收到，三个节点都会通知。'
    if ((request.system || '').includes('阶段节点')) return '阶段通知：修复和测试已经完成，正在上传。'
    return '完成通知：全部完成并已上传到 GitHub。'
  })
  env.agent.steer(userMessage('multi-notify-1', '修好告诉我、测试通过告诉我、上传后再告诉我。'))
  await waitFor(async () => (await env.health()).completed === 1)
  let state = await env.state()
  assert.equal(state.feedback[0].notifications.length, 3)
  assert.deepEqual(state.feedback[0].notifications.map((n) => n.kind), ['milestone', 'milestone', 'completion'])
  assert.deepEqual(state.feedback[0].notifications.map((n) => n.id), ['lf-1-n1', 'lf-1-n2', 'lf-1-n3'])
  assert.ok(state.feedback[0].notifications.every((n) => n.phase === 'waiting'))

  env.agent.emitAssistant({ seq: 1, text: '进展：代码已修好，测试通过，接下来上传 GitHub。', toolCall: true })
  await waitFor(async () => (await env.health()).notificationsCompleted === 1)
  state = await env.state()
  assert.equal(state.feedback[0].notifications[0].phase, 'done')
  assert.match(state.feedback[0].notifications[0].reply, /修复和测试已经完成/)
  assert.equal(state.feedback[0].notifications[1].phase, 'waiting')
  assert.equal(state.feedback[0].notifications[2].phase, 'waiting')
  assert.match(env.llmCalls[1].system, /阶段节点/)
  assert.match(env.llmCalls[1].messages[0].content[0].text, /进展：代码已修好，测试通过，接下来上传 GitHub/)
  assert.match(env.llmCalls[1].messages[0].content[0].text, /用户当时插话：修好告诉我/)

  await env.agent.stopping()
  state = await env.state()
  assert.equal(state.feedback[0].notifications[1].phase, 'skipped')
  assert.equal(state.feedback[0].notifications[2].phase, 'done')
  assert.match(state.feedback[0].notifications[2].reply, /完成通知/)
  const health = await env.health()
  assert.equal(health.notificationsScheduled, 3)
  assert.equal(health.notificationsCompleted, 2)
  assert.equal(health.notificationsSkipped, 1)
  await env.dispose()
})

test('PROGRESS control lines are stripped while streaming and FOLLOWUP numbers are clamped to 10', async () => {
  let call = 0
  const env = harness(() => {
    call += 1
    if (call === 1) {
      return [
        'ACTION: continue\nPROG', 'RESS: ye', 's\n',
        '收到，还在处理。',
        { type: 'finish', reason: { kind: 'stop' } },
      ]
    }
    return 'ACTION: continue\nFOLLOWUP: 12\n收到，多个节点都会通知。'
  })
  env.agent.steer(userMessage('progress-stream-1', '现在到哪一步了？'))
  await waitFor(async () => (await env.health()).completed === 1)
  let state = await env.state()
  assert.equal(state.feedback[0].reply, '收到，还在处理。')
  assert.equal(state.feedback[0].progressWatch, true)

  env.agent.steer(userMessage('progress-stream-2', '多个节点都告诉我。'))
  await waitFor(async () => (await env.health()).completed === 2)
  state = await env.state()
  assert.equal(state.feedback[1].notifications.length, 10, 'the raw 12 requested notices are clamped to the cap of 10')
  assert.equal(state.feedback[1].followupRequested, true)
  assert.equal(state.feedback[1].notifications[0].kind, 'milestone')
  assert.equal(state.feedback[1].notifications[9].kind, 'completion')
  await env.dispose()
})
