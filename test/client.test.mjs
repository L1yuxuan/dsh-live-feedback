import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

// Load the dependency-free browser half in a VM and render its real React tree
// with a tiny hook shim. This exercises the actual button handlers/localStorage
// code, without bundling a browser or adding a test dependency.
function createDock({ height = 924, saved = null } = {}) {
  const store = new Map()
  if (saved !== null) store.set('dsh-live-feedback:visible-limit', saved)
  let definition
  let hooks = []
  let cursor = 0
  const React = {
    createElement(type, props, ...children) {
      return { type, props: props || {}, children: children.flat(Infinity) }
    },
    useState(initial) {
      const i = cursor++
      if (!(i in hooks)) hooks[i] = typeof initial === 'function' ? initial() : initial
      return [hooks[i], (next) => { hooks[i] = typeof next === 'function' ? next(hooks[i]) : next }]
    },
    useEffect() {},
  }
  const window = {
    innerHeight: height,
    localStorage: {
      getItem: (key) => store.has(key) ? store.get(key) : null,
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: (key) => store.delete(key),
    },
    __ModuleLoader__: { load(value) { definition = value } },
  }
  vm.runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), { window })
  assert.equal(definition.id, 'dsh-live-feedback')
  const exports = definition.factory(() => React)
  const records = Array.from({ length: 6 }, (_, i) => ({
    id: 'lf-' + (i + 1), messageId: 'm' + (i + 1), text: '插话 ' + (i + 1),
    phase: 'done', action: 'adjust', reply: '回复 ' + (i + 1), delivered: true,
    cancelled: false, interrupted: false, createdAt: Date.now(), finishedAt: Date.now(),
  }))
  hooks[0] = { feedback: records, running: false, historyReady: true }
  function render() {
    cursor = 0
    return exports.LiveFeedbackDock({ session: { sessionId: 'test-session', running: false } })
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
      buttons: nodes.filter((n) => n.props.className === 'lf-limit-btn'),
      cards: nodes.filter((n) => String(n.props.className || '').startsWith('lf-card')),
      titles: nodes.filter((n) => n.props.className === 'lf-title').map((n) => n.children.join('')),
    }
  }
  return { store, controls }
}

test('client exposes Auto plus manual limits 1 through 5 and defaults to Auto', () => {
  const dock = createDock({ height: 924 })
  const { buttons, cards } = dock.controls()
  assert.deepEqual(buttons.map((b) => b.children.join('')), ['自动·1', '1', '2', '3', '4', '5'])
  assert.deepEqual(buttons.map((b) => b.props['aria-pressed']), ['true', 'false', 'false', 'false', 'false', 'false'])
  assert.equal(cards.length, 1)
})

test('choosing five pins the five newest cards, persists, and Auto restores adaptation', () => {
  const dock = createDock({ height: 924 })
  let view = dock.controls()
  view.buttons.find((b) => b.children.join('') === '5').props.onClick()
  view = dock.controls()
  assert.equal(dock.store.get('dsh-live-feedback:visible-limit'), '5')
  assert.equal(view.buttons.find((b) => b.children.join('') === '5').props['aria-pressed'], 'true')
  assert.deepEqual(view.titles, ['实时反馈 #6', '实时反馈 #5', '实时反馈 #4', '实时反馈 #3', '实时反馈 #2'])
  view.buttons.find((b) => b.children.join('') === '自动·1').props.onClick()
  view = dock.controls()
  assert.equal(dock.store.has('dsh-live-feedback:visible-limit'), false)
  assert.equal(view.cards.length, 1)
})

test('saved manual choices 1–5 restore; invalid values fall back to Auto', () => {
  for (const n of [1, 2, 3, 4, 5]) {
    const view = createDock({ height: 924, saved: String(n) }).controls()
    assert.equal(view.cards.length, n)
    assert.equal(view.buttons.find((b) => b.children.join('') === String(n)).props['aria-pressed'], 'true')
  }
  for (const bad of ['0', '6', 'nine', '-1', '2.5']) {
    const view = createDock({ height: 924, saved: bad }).controls()
    assert.equal(view.cards.length, 1)
    assert.equal(view.buttons[0].props['aria-pressed'], 'true')
  }
  assert.equal(createDock({ height: 1200 }).controls().cards.length, 2)
})
