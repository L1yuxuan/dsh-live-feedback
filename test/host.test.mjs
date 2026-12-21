import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, name } from '../index.js'

const API = '/dsh-live-feedback/api'

function userMessage(id, text, source = { kind: 'user' }) {
  return { id, role: 'user', source, content: [{ type: 'text', text }] }
}

function harness(replyFor) {
  const handlers = new Map()
  const services = { agents: { get: (id) => env.agentById.get(id) } }
  const env = { handlers, llmCalls: [], route: null, agentById: new Map() }
  services.llm = {
    stream(request) {
      env.llmCalls.push(request)
      const raw = replyFor(request, env.llmCalls.length)
      return (async function* () {
        const pieces = Array.isArray(raw) ? raw : [raw]
        for (const piece of pieces) {
          if (piece instanceof Error) throw piece
          if (typeof piece === 'object' && piece && piece.type) yield piece
          else yield { type: 'text-delta', text: String(piece) }
        }
        yield { type: 'finish', reason: { kind: 'stop' } }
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
    effect(fn) { const off = fn(); env.dispose = off },
  }
  apply(ctx)

  class FakeAgent {
    constructor(id) {
      this.id = id
      this.status = 'running'
      this.inbox = { nextStep: [], nextTurn: [] }
      this.model = { current: () => ({ provider: 'test-provider', model: 'test-model' }) }
      this.session = { snapshotEvents: () => [] }
      this.cancelCalls = []
      this.steers = []
      this.followups = []
      env.agentById.set(id, this)
    }
    emit(message) {
      for (const fn of handlers.get('agent/inbox/inserted') || []) fn({ agent: this, message })
    }
    // Mirror the order in DSH's ReactLoopInbox: splice into the projection
    // first, then publish agent/inbox/inserted.
    steer(message) { this.inbox.nextStep.push(message); this.steers.push(message); this.emit(message) }
    followup(message) { this.inbox.nextTurn.push(message); this.followups.push(message); this.emit(message) }
    inject(message, lane = 'nextTurn') { this.inbox[lane === 'nextStep' ? 'nextStep' : 'nextTurn'].push(message); this.emit(message) }
    cancel(options) { this.cancelCalls.push(options) }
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
  env.dispose = () => {}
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
  env.dispose()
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
  env.dispose()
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
  env.dispose()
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
  env.dispose()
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
  env.dispose()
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
  env.dispose()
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
  env.dispose()
})
