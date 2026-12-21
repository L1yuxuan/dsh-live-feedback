// dsh-live-feedback — browser half.
//
// Deliberately does NOT add another input box. You keep typing in DSH's native
// composer: while running, plain Enter is native steer, which the host listens
// to and turns into an immediate supervisor response. Ctrl+Enter remains the
// native complementary mode (queue). This module only adds a quiet status hint
// and the streaming feedback cards above the original composer.
(function () {
  'use strict'
  if (typeof window === 'undefined' || !window.__ModuleLoader__) return
  window.__ModuleLoader__.load({
    id: 'dsh-live-feedback',
    factory: function (require) {
      var module = { exports: {} }
      var exports = module.exports
      Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })
      var React = require('react')
      var API = '/dsh-live-feedback/api'
      var h = React.createElement
      var LABELS = { continue: '继续执行', adjust: '已纠偏', stop: '已叫停旧方向' }
      var COLORS = { continue: '#7dd3fc', adjust: '#fbbf24', stop: '#fb7185' }
      var CSS = [
        '.lf-shell{display:flex;flex-direction:column;gap:8px;padding:6px 2px 2px;color:#e7edf8;font-family:inherit;font-size:13px;line-height:1.55;box-sizing:border-box}',
        '.lf-shell *{box-sizing:border-box}',
        '.lf-feed{display:flex;flex-direction:column;gap:8px;max-height:300px;overflow-y:auto;padding-right:2px}',
        '.lf-hint{display:inline-flex;align-items:center;align-self:flex-start;gap:6px;padding:3px 10px;border-radius:999px;border:1px solid rgba(125,183,255,.2);background:rgba(22,32,53,.58);color:#9fb7d8;font-size:11.5px;line-height:18px;user-select:none}',
        '.lf-hint b{font-weight:650;color:#bfdcff;letter-spacing:.02em}',
        '.lf-hint .lf-spark{color:#7dd3fc}',
        '.lf-hint kbd{font:inherit;font-size:10.5px;color:#d4e5ff;background:rgba(125,166,255,.13);border:1px solid rgba(125,166,255,.22);border-radius:5px;padding:0 4px}',
        '.lf-hint .lf-sep{opacity:.35;padding:0 1px}',
        '.lf-card{position:relative;border-radius:14px;padding:11px 13px 10px;background:linear-gradient(145deg,rgba(28,39,62,.97),rgba(18,25,42,.97));border:1px solid rgba(125,166,255,.24);box-shadow:0 8px 24px rgba(2,8,23,.28)}',
        '.lf-card.lf-thinking,.lf-card.lf-replying{border-color:rgba(125,211,252,.38)}',
        '.lf-top{display:flex;align-items:center;gap:8px;margin-bottom:5px}',
        '.lf-dot{width:8px;height:8px;border-radius:50%;background:#60a5fa;box-shadow:0 0 0 4px rgba(96,165,250,.12);flex:none}',
        '.lf-thinking .lf-dot,.lf-replying .lf-dot{background:#38bdf8;animation:lf-breathe 1.25s ease-in-out infinite}',
        '.lf-done .lf-dot{background:#4ade80;box-shadow:0 0 0 4px rgba(74,222,128,.12)}',
        '.lf-error .lf-dot{background:#fb7185;box-shadow:0 0 0 4px rgba(251,113,133,.12)}',
        '.lf-title{font-weight:650;letter-spacing:.02em;color:#dbeafe;font-size:12.5px}',
        '.lf-badge{margin-left:auto;font-size:11.5px;font-weight:650;padding:2px 9px;border-radius:999px;border:1px solid currentColor;opacity:.94}',
        '.lf-quote{color:#aebcd2;font-size:12.5px;white-space:pre-wrap;overflow-wrap:anywhere;border-left:2px solid rgba(125,166,255,.38);padding-left:8px;margin-bottom:6px;max-height:78px;overflow-y:auto}',
        '.lf-reply{color:#f1f5ff;white-space:pre-wrap;overflow-wrap:anywhere;font-size:13.5px}',
        '.lf-note{color:#8fa3bf;font-size:11.5px;margin-top:6px}',
        '.lf-wait{color:#9fc8e8;font-size:12.5px;display:flex;align-items:center;gap:5px;padding:2px 0}',
        '.lf-wait i{display:inline-block;width:4px;height:4px;border-radius:50%;background:#67d3fa;animation:lf-bounce 1.1s infinite ease-in-out}',
        '.lf-wait i:nth-child(2){animation-delay:.15s}.lf-wait i:nth-child(3){animation-delay:.3s}',
        '.lf-error-text{color:#fda4af;font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere}',
        '@keyframes lf-breathe{0%,100%{opacity:.55;transform:scale(.9)}50%{opacity:1;transform:scale(1.12)}}',
        '@keyframes lf-bounce{0%,70%,100%{transform:translateY(0);opacity:.45}35%{transform:translateY(-3px);opacity:1}}'
      ].join('\n')

      function LiveFeedbackDock(props) {
        var session = props.session
        var sid = (session && session.sessionId) || ''
        var propRunning = !!(session && session.running)
        var snapState = React.useState({ feedback: [], running: false })
        var snap = snapState[0]
        var setSnap = snapState[1]

        React.useEffect(function () {
          if (typeof document === 'undefined') return
          var tag = document.querySelector('style[data-plugin="dsh-live-feedback"]')
          if (!tag) {
            tag = document.createElement('style')
            tag.setAttribute('data-plugin', 'dsh-live-feedback')
            document.head.appendChild(tag)
          }
          tag.textContent = CSS
        }, [])

        React.useEffect(function () {
          if (!sid) return
          var stopped = false
          var timer = 0
          async function tick() {
            try {
              var res = await fetch(API + '/state?sessionId=' + encodeURIComponent(sid), { cache: 'no-store' })
              var next = await res.json()
              if (!stopped && next && next.ok) setSnap(next)
            } catch (ignored) { /* host may still be loading */ }
            if (!stopped) timer = setTimeout(tick, 320)
          }
          tick()
          return function () { stopped = true; clearTimeout(timer) }
        }, [sid])

        if (!sid) return null
        var running = propRunning || !!snap.running
        var now = Date.now()
        var feedback = (snap.feedback || []).filter(function (item) {
          if (item.phase === 'thinking' || item.phase === 'replying') return true
          return !item.finishedAt || now - item.finishedAt < 15000
        }).slice(-3)
        if (!running && feedback.length === 0) return null

        var cards = feedback.map(function (item) {
          var phase = item.phase
          var label = phase === 'done' ? (LABELS[item.action] || '已反馈') : phase === 'error' ? '反馈失败' : phase === 'replying' ? '即时回应' : '正在分析'
          var color = phase === 'done' ? (COLORS[item.action] || '#86efac') : phase === 'error' ? '#fb7185' : '#7dd3fc'
          var note = ''
          if (phase === 'done') {
            if (item.action === 'stop') note = item.cancelled ? '已请求中止当前执行，并让主代理先处理你的最新要求。' : '主代理已不在执行中；这条反馈保留在当前会话。'
            else if (item.action === 'adjust') note = item.delivered ? '已立即反馈；纠偏建议会送到主代理的下一个决策点。' : '已立即反馈；建议未能送达主代理。'
            else note = '已立即反馈；没有额外打断，原任务继续。'
          }
          return h('div', { key: item.id, className: 'lf-card lf-' + phase },
            h('div', { className: 'lf-top' },
              h('span', { className: 'lf-dot' }),
              h('span', { className: 'lf-title' }, '实时反馈'),
              h('span', { className: 'lf-badge', style: { color: color } }, label)
            ),
            h('div', { className: 'lf-quote' }, '你：' + item.text),
            phase === 'thinking' ? h('div', { className: 'lf-wait' }, '监督员正在读你的插话', h('i'), h('i'), h('i')) : null,
            phase === 'replying' ? h('div', { className: 'lf-reply' }, item.reply || '正在组织回应…') : null,
            phase === 'done' ? h('div', { className: 'lf-reply' }, item.reply) : null,
            phase === 'error' ? h('div', { className: 'lf-error-text' }, item.error || '监督调用失败') : null,
            note ? h('div', { className: 'lf-note' }, note) : null
          )
        })

        return h('div', { className: 'lf-shell' },
          cards.length ? h('div', { className: 'lf-feed' }, cards) : null,
          running ? h('div', { className: 'lf-hint', title: '直接使用下方 DSH 原生输入框。运行时 Enter 发送即时反馈，Ctrl+Enter 保留原生排队模式。' },
            h('span', { className: 'lf-spark' }, '✦'),
            h('b', null, '实时反馈已接管'),
            h('kbd', null, 'Enter'),
            h('span', null, '即时插话'),
            h('span', { className: 'lf-sep' }, '·'),
            h('kbd', null, 'Ctrl+Enter'),
            h('span', null, '原生排队')
          ) : null
        )
      }

      exports.inject = ['slots']
      exports.apply = function apply(ctx) {
        var slots = ctx.slots
        ctx.effect(function () {
          return slots.inject('conversation.input.dock', function () {
            return slots.register(
              { name: 'conversation.input.dock', id: 'live-feedback', order: 45 },
              function (props) { return h(LiveFeedbackDock, props) }
            )
          })
        }, 'dsh-live-feedback: native composer feedback')
      }
      exports.LiveFeedbackDock = LiveFeedbackDock
      return module.exports
    }
  })
})()
