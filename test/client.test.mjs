import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

// Load the dependency-free browser half in a VM and render its real React tree
// with a tiny hook shim. This exercises the actual button handlers/localStorage
// code, without bundling a browser or adding a test dependency.
function createDock({ height = 924, saved = null, count = 6 } = {}) {
  const store = new Map()
  if (saved !== null) store.set('dsh-live-feedback:visible-limit', saved)
  let definition
  let hooks = []
  const effects = new Map()
  let pendingEffects = []
  let cursor = 0
  let dirty = false
  let currentSession = { sessionId: 'test-session', running: false }
  const React = {
    createElement(type, props, ...children) {
      return { type, props: props || {}, children: children.flat(Infinity) }
    },
    useState(initial) {
      const i = cursor++
      if (!(i in hooks)) hooks[i] = typeof initial === 'function' ? initial() : initial
      return [hooks[i], (next) => {
        const value = typeof next === 'function' ? next(hooks[i]) : next
        if (!Object.is(hooks[i], value)) { hooks[i] = value; dirty = true }
      }]
    },
    useRef(initial) {
      const i = cursor++
      if (!(i in hooks)) hooks[i] = { current: initial }
      return hooks[i]
    },
    useEffect(fn, deps) {
      pendingEffects.push({ i: cursor++, fn, deps })
    },
  }
  const window = {
    innerHeight: height,
    addEventListener() {},
    removeEventListener() {},
    localStorage: {
      getItem: (key) => store.has(key) ? store.get(key) : null,
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: (key) => store.delete(key),
    },
    __ModuleLoader__: { load(value) { definition = value } },
  }
  vm.runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), {
    window, fetch: () => new Promise(() => {}), setTimeout: () => 0, clearTimeout: () => {},
  })
  assert.equal(definition.id, 'dsh-live-feedback')
  const exports = definition.factory(() => React)
  const records = Array.from({ length: count }, (_, i) => ({
    id: 'lf-' + (i + 1), messageId: 'm' + (i + 1), text: '插话 ' + (i + 1),
    phase: 'done', action: 'adjust', reply: '回复 ' + (i + 1), delivered: true,
    cancelled: false, interrupted: false, createdAt: Date.now(), finishedAt: Date.now(),
  }))
  hooks[0] = { sid: currentSession.sessionId, feedback: records, running: false, historyReady: true }
  function renderOnce() {
    cursor = 0
    pendingEffects = []
    dirty = false
    const tree = exports.LiveFeedbackDock({ session: currentSession })
    for (const fx of pendingEffects) {
      const previous = effects.get(fx.i)
      const changed = !previous || !fx.deps || !previous.deps || fx.deps.length !== previous.deps.length ||
        fx.deps.some((value, index) => !Object.is(value, previous.deps[index]))
      if (!changed) continue
      if (previous && typeof previous.cleanup === 'function') previous.cleanup()
      const cleanup = fx.fn()
      effects.set(fx.i, { deps: fx.deps, cleanup })
    }
    return tree
  }
  function render() {
    let tree
    for (let pass = 0; pass < 30; pass++) {
      tree = renderOnce()
      if (!dirty) return tree
    }
    throw new Error('dock did not settle')
  }
  function walk(node, out = []) {
    if (!node || typeof node !== 'object') return out
    out.push(node)
    for (const child of node.children || []) walk(child, out)
    return out
  }
  function controls() {
    const tree = render()
    const nodes = walk(tree)
    return {
      tree,
      nodes,
      buttons: nodes.filter((n) => n.props.className === 'lf-limit-btn'),
      cards: nodes.filter((n) => String(n.props.className || '').startsWith('lf-card')),
      titles: nodes.filter((n) => n.props.className === 'lf-title').map((n) => n.children.join('')),
    }
  }
  return {
    store, controls, render,
    setSnapshot(snapshot) { hooks[0] = { ...snapshot, sid: currentSession.sessionId } },
    switchSession(sessionId, snapshot = { feedback: [], running: false, historyReady: true }) {
      currentSession = { ...currentSession, sessionId }
      hooks[0] = { ...snapshot, sid: sessionId }
    },
    dispose() {
      for (const effect of effects.values()) if (typeof effect.cleanup === 'function') effect.cleanup()
      effects.clear()
    },
  }
}

function expand(dock) {
  const folded = dock.controls()
  const button = folded.nodes.find((n) => n.props.className === 'lf-toggle-btn')
  assert.ok(button, 'the compact pill has an expand button')
  button.props.onClick()
  return dock.controls()
}

test('expanded client exposes Auto plus manual limits 1 through 5 and defaults to Auto', () => {
  const dock = createDock({ height: 924 })
  const { buttons, cards } = expand(dock)
  assert.deepEqual(buttons.map((b) => b.children.join('')), ['自动·1', '1', '2', '3', '4', '5'])
  assert.deepEqual(buttons.map((b) => b.props['aria-pressed']), ['true', 'false', 'false', 'false', 'false', 'false'])
  assert.equal(cards.length, 1)
  dock.dispose()
})

test('choosing five pins the five newest cards, persists, and Auto restores adaptation', () => {
  const dock = createDock({ height: 924 })
  let view = expand(dock)
  view.buttons.find((b) => b.children.join('') === '5').props.onClick()
  view = dock.controls()
  assert.equal(dock.store.get('dsh-live-feedback:visible-limit'), '5')
  assert.equal(view.buttons.find((b) => b.children.join('') === '5').props['aria-pressed'], 'true')
  assert.deepEqual(view.titles, ['实时反馈 #6', '实时反馈 #5', '实时反馈 #4', '实时反馈 #3', '实时反馈 #2'])
  view.buttons.find((b) => b.children.join('') === '自动·1').props.onClick()
  view = dock.controls()
  assert.equal(dock.store.has('dsh-live-feedback:visible-limit'), false)
  assert.equal(view.cards.length, 1)
  dock.dispose()
})

test('saved manual choices 1–5 restore; invalid values fall back to Auto', () => {
  for (const n of [1, 2, 3, 4, 5]) {
    const dock = createDock({ height: 924, saved: String(n) })
    const view = expand(dock)
    assert.equal(view.cards.length, n)
    assert.equal(view.buttons.find((b) => b.children.join('') === String(n)).props['aria-pressed'], 'true')
    dock.dispose()
  }
  for (const bad of ['0', '6', 'nine', '-1', '2.5']) {
    const dock = createDock({ height: 924, saved: bad })
    const view = expand(dock)
    assert.equal(view.cards.length, 1)
    assert.equal(view.buttons[0].props['aria-pressed'], 'true')
    dock.dispose()
  }
  const tall = createDock({ height: 1200 })
  assert.equal(expand(tall).cards.length, 2)
  tall.dispose()
})

test('never-used session starts as a folded pill, can open to see the idle hint, and can fold again', () => {
  const dock = createDock({ height: 924, count: 0 })
  let view = dock.controls()
  assert.ok(view.nodes.some((n) => n.props.className === 'lf-shell lf-mini'), 'no-feedback session defaults to the compact pill')
  assert.equal(view.nodes.some((n) => n.props.className === 'lf-hint'), false, 'folded by default, so the hint is hidden')
  const expander = view.nodes.find((n) => n.props.className === 'lf-toggle-btn')
  assert.ok(expander.children.some((n) => Array.isArray(n.children) && n.children.includes('实时反馈')))
  assert.equal(view.nodes.some((n) => n.props.className === 'lf-mini-count'), false, 'an unused session shows no misleading zero count')
  expander.props.onClick()
  view = dock.controls()
  assert.ok(view.nodes.some((n) => n.props.className === 'lf-hint'), 'an unused session can be opened to read the hint')
  assert.ok(view.nodes.some((n) => n.props.className === 'lf-toggle-btn' && n.children.join('').includes('收起')), 'an opened empty session can be folded again')
  view.nodes.find((n) => n.props.className === 'lf-toggle-btn' && n.children.join('').includes('收起')).props.onClick()
  view = dock.controls()
  assert.ok(view.nodes.some((n) => n.props.className === 'lf-shell lf-mini'), 'explicit folding returns to the pill')
  dock.dispose()
})

test('expanded idle hint stays visible; folding hides it and stays folded when a new answer arrives', () => {
  const dock = createDock({ height: 924 })
  let view = expand(dock)
  let hint = view.nodes.find((n) => n.props.className === 'lf-hint')
  assert.ok(hint, 'expanded idle view must include the key hint')
  assert.match(hint.children.map((n) => n.children?.join('') || '').join(' '), /Enter.*即时插话.*Ctrl\+Enter.*原生排队/)
  const collapse = view.nodes.find((n) => n.props.className === 'lf-toggle-btn' && n.children.join('').includes('收起'))
  assert.ok(collapse)
  collapse.props.onClick()
  view = dock.controls()
  assert.equal(view.nodes.some((n) => n.props.className === 'lf-hint'), false, 'collapsed pill hides the hint')
  assert.equal(view.nodes.some((n) => n.props.className === 'lf-footer'), false, 'collapsed pill hides the full footer')
  const expander = view.nodes.find((n) => n.props.className === 'lf-toggle-btn')
  assert.ok(expander.children.some((n) => Array.isArray(n.children) && n.children.includes('实时反馈')))
  expander.props.onClick()
  view = dock.controls()
  assert.ok(view.nodes.some((n) => n.props.className === 'lf-hint'), 'expanding brings the hint back while still idle')
  const collapseAgain = view.nodes.find((n) => n.props.className === 'lf-toggle-btn' && n.children.join('').includes('收起'))
  collapseAgain.props.onClick()
  dock.setSnapshot({
    feedback: [
      ...Array.from({ length: 6 }, (_, i) => ({ id: 'lf-' + (i + 1), text: '旧反馈', phase: 'done', action: 'adjust', reply: '旧回复', delivered: true })),
      { id: 'lf-7', text: '新反馈', phase: 'done', action: 'continue', reply: '收到', delivered: true },
    ],
    running: false, historyReady: true,
  })
  view = dock.controls()
  assert.ok(view.nodes.some((n) => n.props.className === 'lf-shell lf-mini'), 'manual folding is respected when more feedback arrives')
  assert.equal(view.nodes.find((n) => n.props.className === 'lf-mini-count').children.join(''), '7')
  dock.dispose()
})

test('existing history stays folded on entry; a genuinely new answer opens it once', () => {
  const dock = createDock({ height: 924 })
  let view = dock.controls()
  assert.ok(view.nodes.some((n) => n.props.className === 'lf-shell lf-mini'), 'six persisted records still start folded')
  assert.equal(view.nodes.find((n) => n.props.className === 'lf-mini-count').children.join(''), '6')
  const fresh = createDock({ height: 924, count: 0 })
  fresh.controls()
  fresh.setSnapshot({
    feedback: [{ id: 'lf-1', text: '第一次反馈', phase: 'done', action: 'continue', reply: '收到', delivered: true }],
    running: false, historyReady: true,
  })
  view = fresh.controls()
  assert.ok(view.nodes.some((n) => n.props.className === 'lf-hint'), 'the first new answer opens a session that was only auto-folded')
  assert.equal(view.cards.length, 1)
  assert.equal(view.nodes.filter((n) => n.props.className === 'lf-shell lf-mini').length, 0)
  dock.dispose()
  fresh.dispose()
})

test('every session switch folds again, even when the next conversation has history', () => {
  const dock = createDock({ height: 924 })
  let view = expand(dock)
  assert.ok(view.nodes.some((n) => n.props.className === 'lf-hint'))
  dock.switchSession('another-session', {
    feedback: [
      { id: 'lf-1', text: '另一个会话的旧反馈', phase: 'done', action: 'continue', reply: '收到', delivered: true },
      { id: 'lf-2', text: '另一条旧反馈', phase: 'done', action: 'continue', reply: '收到', delivered: true },
    ],
    running: false, historyReady: true,
  })
  view = dock.controls()
  assert.ok(view.nodes.some((n) => n.props.className === 'lf-shell lf-mini'), 'history does not force the next window open')
  assert.equal(view.nodes.find((n) => n.props.className === 'lf-mini-count').children.join(''), '2')
  view = expand(dock)
  assert.equal(view.cards.length, 1, 'opening the new conversation works and respects the saved Auto limit')
  dock.switchSession('test-session')
  view = dock.controls()
  assert.ok(view.nodes.some((n) => n.props.className === 'lf-shell lf-mini'), 'switching back folds the original conversation again')
  dock.dispose()
})

function rootWithNotice(notice, overrides = {}) {
  return {
    id: 'lf-1', messageId: 'm1', text: '写完请告诉我最终结果。', phase: 'done', action: 'continue',
    reply: '收到，写完后我会追加通知给你。', delivered: true, cancelled: false, interrupted: false,
    createdAt: 1000, finishedAt: 1100, notifications: notice ? [notice] : [], ...overrides,
  }
}

test('completion notices stay nested under their original root and move that thread to the top by activity', () => {
  const dock = createDock({ height: 1200, count: 2 })
  dock.setSnapshot({
    feedback: [
      rootWithNotice(null),
      { id: 'lf-2', text: '另一条插话', phase: 'done', action: 'continue', reply: '收到。', delivered: true, createdAt: 2000, finishedAt: 2000 },
    ],
    running: false, historyReady: true,
  })
  let view = expand(dock)
  assert.deepEqual(view.titles, ['实时反馈 #2', '实时反馈 #1'], 'before a notice finishes the newest root is on top')
  const notice = { id: 'lf-1-n1', phase: 'waiting', reply: '', error: '', createdAt: 1200, startedAt: null, updatedAt: 1300, finishedAt: null }
  dock.setSnapshot({
    feedback: [
      rootWithNotice(notice),
      { id: 'lf-2', text: '另一条插话', phase: 'done', action: 'continue', reply: '收到。', delivered: true, createdAt: 2000, finishedAt: 2000 },
    ],
    running: false, historyReady: true,
  })
  view = dock.controls()
  assert.deepEqual(view.titles, ['实时反馈 #2', '实时反馈 #1'], 'a waiting notice does not jump ahead of live activity')
  assert.ok(view.nodes.some((n) => n.props.className === 'lf-badge lf-notify-badge lf-n-waiting' && n.children.join('') === '◷ 追加通知 · 待发送'))
  assert.ok(view.nodes.some((n) => String(n.props.className).includes('lf-thread lf-n-waiting')))
  assert.match(view.nodes.find((n) => n.props.className === 'lf-wait').children.join(''), /已登记.*完成后.*追加最终结果/)

  // New activity on the older thread lifts it without renumbering or cloning it.
  notice.phase = 'thinking'
  notice.startedAt = 2500
  notice.updatedAt = 2500
  dock.setSnapshot({
    feedback: [
      rootWithNotice(notice),
      { id: 'lf-2', text: '另一条插话', phase: 'done', action: 'continue', reply: '收到。', delivered: true, createdAt: 2000, finishedAt: 2000 },
    ],
    running: false, historyReady: true,
  })
  view = dock.controls()
  assert.deepEqual(view.titles, ['实时反馈 #1', '实时反馈 #2'], 'the older root returns to the top when its completion notice starts')
  assert.equal(view.cards.length, 2, 'one root with a notice is still one card')
  let badge = view.nodes.find((n) => String(n.props.className).includes('lf-notify-badge'))
  assert.equal(badge.children.join(''), '◷ 追加通知 · 整理中')
  assert.match(view.nodes.find((n) => n.props.className === 'lf-wait').children.join(''), /主代理正在收尾.*整理最终结果/)
  assert.equal(view.nodes.find((n) => n.props.className === 'lf-reply').children.join(''), '收到，写完后我会追加通知给你。', 'streaming the notice never overwrites the original immediate reply')

  notice.phase = 'replying'
  notice.reply = '已经完成初稿，正在'
  notice.updatedAt = 2600
  dock.setSnapshot({ feedback: [rootWithNotice(notice), { id: 'lf-2', text: '另一条插话', phase: 'done', action: 'continue', reply: '收到。', delivered: true, createdAt: 2000, finishedAt: 2000 }], running: false, historyReady: true })
  view = dock.controls()
  assert.ok(view.nodes.some((n) => n.props.className === 'lf-badge lf-notify-badge lf-n-replying' && n.children.join('') === '◷ 追加通知 · 写入中'))
  assert.equal(view.nodes.find((n) => n.props.className === 'lf-thread-reply').children.join(''), '已经完成初稿，正在')

  notice.phase = 'done'
  notice.reply = '已经完成。最终稿是约 150 字的海边日落版，已按你后来缩短篇幅的要求处理。'
  notice.finishedAt = 2800
  notice.updatedAt = 2800
  dock.setSnapshot({ feedback: [rootWithNotice(notice), { id: 'lf-2', text: '另一条插话', phase: 'done', action: 'continue', reply: '收到。', delivered: true, createdAt: 2000, finishedAt: 2000 }], running: false, historyReady: true })
  view = dock.controls()
  badge = view.nodes.find((n) => String(n.props.className).includes('lf-notify-badge'))
  assert.equal(badge.children.join(''), '✓ 追加通知 · 已送达')
  assert.equal(view.nodes.find((n) => n.props.className === 'lf-thread-reply').children.join(''), notice.reply)
  assert.match(view.nodes.find((n) => n.props.className === 'lf-thread-note').children.join(''), /完成后追加.*仍属于上面这条反馈.*不是新的插话/)
  assert.equal(view.nodes.filter((n) => n.props.className === 'lf-title').length, 2, 'no extra top-level card is created for the notice')
  assert.equal(view.nodes.find((n) => n.props.className === 'lf-count').children.join(''), '2 条', 'the record count still counts roots, not notices')
  dock.dispose()
})

test('record search includes nested notice text and state; invalid notices show a recoverable error', () => {
  const dock = createDock({ height: 924, count: 2 })
  dock.setSnapshot({
    feedback: [
      rootWithNotice({ id: 'lf-1-n1', phase: 'done', reply: '最终稿已经完成，关键词是海风与晚霞。', error: '', createdAt: 1200, updatedAt: 3000, finishedAt: 3000 }),
      { id: 'lf-2', text: '另一条插话', phase: 'done', action: 'continue', reply: '收到。', delivered: true, createdAt: 2000, finishedAt: 2000 },
    ],
    running: false, historyReady: true,
  })
  let view = expand(dock)
  const history = view.nodes.find((n) => n.props.className === 'lf-history-btn')
  assert.ok(history)
  history.props.onClick()
  view = dock.controls()
  let search = view.nodes.find((n) => n.props.className === 'lf-history-search')
  search.props.onChange({ target: { value: '海风与晚霞' } })
  view = dock.controls()
  assert.deepEqual(view.titles, ['实时反馈 #1'], 'search finds the appended final result that is not part of the original supervisor reply')
  assert.ok(view.nodes.some((n) => n.props.className === 'lf-thread-reply' && n.children.join('').includes('关键词是海风与晚霞')))
  assert.match(view.nodes.find((n) => n.props.className === 'lf-history-meta').children.map((n) => n.children.join('')).join(' '), /找到 1 条，共 2 条.*1 条追加通知/)

  search = view.nodes.find((n) => n.props.className === 'lf-history-search')
  search.props.onChange({ target: { value: '追加通知' } })
  view = dock.controls()
  assert.deepEqual(view.titles, ['实时反馈 #1'], 'searching by notice type returns only threads that have one')
  search = view.nodes.find((n) => n.props.className === 'lf-history-search')
  search.props.onChange({ target: { value: '失败' } })
  view = dock.controls()
  assert.equal(view.titles.length, 0)

  dock.setSnapshot({
    feedback: [
      rootWithNotice({ id: 'lf-1-n1', phase: 'error', reply: '已经写了一半', error: '追加通知生成超时；主任务不受影响。', createdAt: 1200, updatedAt: 3100, finishedAt: 3100 }),
      { id: 'lf-2', text: '另一条插话', phase: 'done', action: 'continue', reply: '收到。', delivered: true, createdAt: 2000, finishedAt: 2000 },
    ],
    running: false, historyReady: true,
  })
  view = dock.controls()
  search = view.nodes.find((n) => n.props.className === 'lf-history-search')
  search.props.onChange({ target: { value: '' } })
  view = dock.controls()
  assert.ok(view.nodes.some((n) => n.props.className === 'lf-badge lf-notify-badge lf-n-error' && n.children.join('') === '! 追加通知 · 失败'))
  assert.equal(view.nodes.find((n) => n.props.className === 'lf-thread-reply').children.join(''), '已经写了一半')
  assert.match(view.nodes.find((n) => n.props.className === 'lf-notice-error').children.join(''), /追加通知生成超时/)
  assert.equal(view.nodes.find((n) => n.props.className === 'lf-reply').children.join(''), '收到，写完后我会追加通知给你。')
  dock.dispose()
})

test('a new notice update auto-opens an auto-folded session, while an explicit fold is respected', () => {
  const dock = createDock({ height: 924, count: 1 })
  dock.setSnapshot({ feedback: [rootWithNotice(null)], running: false, historyReady: true })
  let view = dock.controls()
  assert.ok(view.nodes.some((n) => n.props.className === 'lf-shell lf-mini'), 'reopening a saved session starts folded')
  const notice = { id: 'lf-1-n1', phase: 'thinking', reply: '', error: '', createdAt: 1200, startedAt: 1300, updatedAt: 1300, finishedAt: null }
  dock.setSnapshot({ feedback: [rootWithNotice(notice)], running: false, historyReady: true })
  view = dock.controls()
  assert.ok(view.cards.length === 1, 'a newly active completion notice opens an automatically folded session')
  const collapse = view.nodes.find((n) => n.props.className === 'lf-toggle-btn')
  collapse.props.onClick()
  notice.phase = 'done'
  notice.reply = '最终结果已经送达。'
  notice.updatedAt = 1400
  notice.finishedAt = 1400
  dock.setSnapshot({ feedback: [rootWithNotice(notice)], running: false, historyReady: true })
  view = dock.controls()
  assert.ok(view.nodes.some((n) => n.props.className === 'lf-shell lf-mini'), 'manual folding stays folded even when a notice finishes')
  assert.equal(view.nodes.some((n) => n.props.className === 'lf-notify-badge'), false)
  dock.dispose()
})

test('progress watch shows a waiting bar and reassurance, then becomes a mirrored progress update', () => {
  const dock = createDock({ height: 924, count: 1 })
  const base = {
    id: 'lf-1', messageId: 'm1', text: '现在到哪一步了？', phase: 'done', action: 'continue',
    reply: '收到，还在处理；有进展会更新。', initialReply: '收到，还在处理；有进展会更新。',
    delivered: false, cancelled: false, interrupted: false,
    progressWatch: true, progressCount: 0, progressUpdatedAt: null, progressEndedAt: null,
    createdAt: 1000, finishedAt: 1100, notifications: [],
  }
  dock.setSnapshot({ feedback: [base], running: true, historyReady: true })
  let view = expand(dock)
  assert.ok(view.nodes.some((n) => n.props.className === 'lf-badge' && n.children.join('') === '等待进展'))
  assert.equal(view.nodes.find((n) => n.props.className === 'lf-reply').children.join(''), '收到，还在处理；有进展会更新。')
  assert.match(view.nodes.find((n) => n.props.className === 'lf-wait').children.join(''), /等待主代理的真实进展/)
  assert.match(view.nodes.find((n) => n.props.className === 'lf-note').children.join(''), /先让你安心等待/)

  dock.setSnapshot({
    feedback: [{ ...base, reply: '进展：代码已修复，正在测试。', progressCount: 1, progressUpdatedAt: 2000 }],
    running: true, historyReady: true,
  })
  view = dock.controls()
  assert.ok(view.nodes.some((n) => n.props.className === 'lf-badge' && n.children.join('') === '进展更新'))
  assert.equal(view.nodes.find((n) => n.props.className === 'lf-reply').children.join(''), '进展：代码已修复，正在测试。')
  assert.equal(view.nodes.some((n) => n.props.className === 'lf-wait'), false)
  assert.match(view.nodes.find((n) => n.props.className === 'lf-note').children.join(''), /已同步主代理在主界面给出的最新阶段进展/)

  dock.setSnapshot({
    feedback: [{ ...base, reply: '主代理已结束本轮；本轮没有捕获到可展示的新阶段进展，请查看主界面里的最终结果。', progressCount: 0, progressEndedAt: 3000 }],
    running: false, historyReady: true,
  })
  view = dock.controls()
  assert.ok(view.nodes.some((n) => n.props.className === 'lf-badge' && n.children.join('') === '本轮已结束'))
  assert.equal(view.nodes.some((n) => n.props.className === 'lf-wait'), false)
  dock.dispose()
})

test('multiple notices collapse into one summary badge, scroll inside the card, and render newest first', () => {
  const dock = createDock({ height: 924, count: 1 })
  const notices = [
    { id: 'lf-1-n1', kind: 'milestone', phase: 'done', reply: '阶段通知：修好并测试通过。', error: '', createdAt: 1200, updatedAt: 1500, finishedAt: 1500 },
    { id: 'lf-1-n2', kind: 'milestone', phase: 'skipped', reply: '', error: '主代理本轮没有再出现对应的阶段节点；这条追加通知未生成。', createdAt: 1200, updatedAt: 1600, finishedAt: 1600 },
    { id: 'lf-1-n3', kind: 'completion', phase: 'waiting', reply: '', error: '', createdAt: 1200, updatedAt: 1700, finishedAt: null },
  ]
  dock.setSnapshot({
    feedback: [rootWithNotice(null, { notifications: notices })],
    running: false, historyReady: true,
  })
  const view = expand(dock)
  const summary = view.nodes.find((n) => String(n.props.className).includes('lf-notify-badge'))
  assert.equal(summary.children.join(''), '◷ 追加通知 3 条 · 已送达 1 · 待发送 1 · 未生成 1')
  assert.ok(view.nodes.some((n) => n.props.className === 'lf-notices'))
  assert.equal(view.nodes.filter((n) => String(n.props.className).startsWith('lf-thread lf-n-')).length, 3)
  const heads = view.nodes.filter((n) => n.props.className === 'lf-thread-head')
  assert.deepEqual(
    heads.map((n) => n.children[1].children.join('')),
    ['同一线程 · 追加通知 #3', '同一线程 · 追加通知 #2', '同一线程 · 追加通知 #1'],
  )
  assert.ok(view.nodes.some((n) => String(n.props.className).includes('lf-thread lf-n-skipped')))
  assert.match(view.nodes.find((n) => n.props.className === 'lf-thread-note' && /阶段节点/.test(n.children.join(''))).children.join(''), /本轮没有再出现对应的阶段节点/)
  const clientSource = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(clientSource, /\.lf-notices\{[^}]*max-height:260px[^}]*overflow-y:auto/)
  dock.dispose()
})
