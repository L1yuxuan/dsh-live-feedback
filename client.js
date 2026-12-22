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
      var NOTICE_LABELS = { waiting: '待发送', thinking: '整理中', replying: '写入中', done: '已送达', error: '失败', skipped: '未生成' }
      // No countdown, no manual dismissal, no hunting by scroll. The live
      // window is newest-first. Auto adapts to one/two by viewport height;
      // the user can pin any exact visible-card count from 1 through 5.
      var AUTO_WIDE = 2
      var LIMIT_OPTIONS = [1, 2, 3, 4, 5]
      var COMPACT_HEIGHT = 1000
      var LIMIT_KEY = 'dsh-live-feedback:visible-limit'
      function adaptiveLimit() {
        if (typeof window === 'undefined') return AUTO_WIDE
        return window.innerHeight < COMPACT_HEIGHT ? 1 : AUTO_WIDE
      }
      function readLimitChoice() {
        try {
          var saved = window.localStorage.getItem(LIMIT_KEY)
          var choice = Number(saved)
          if (LIMIT_OPTIONS.indexOf(choice) !== -1) return choice
        } catch (ignored) { /* storage may be unavailable */ }
        return null
      }
      var CSS = [
        '.lf-shell{display:flex;flex-direction:column;gap:8px;padding:6px 2px 2px;color:#e7edf8;font-family:inherit;font-size:13px;line-height:1.55;box-sizing:border-box}',
        '.lf-shell *{box-sizing:border-box}',
        '.lf-feed{display:flex;flex-direction:column;gap:8px;padding-right:2px}',
        '.lf-footer{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px}',
        '.lf-left{display:flex;align-items:center;flex-wrap:wrap;gap:8px;min-width:0}',
        '.lf-actions{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:6px;margin-left:auto}',
        '.lf-limit{display:inline-flex;align-items:center;gap:2px;padding:2px;border-radius:999px;border:1px solid rgba(125,166,255,.2);background:rgba(22,32,53,.58)}',
        '.lf-limit-btn{border:0;border-radius:999px;padding:1px 7px;background:transparent;color:#8fa3bf;font:inherit;font-size:11px;line-height:18px;cursor:pointer;transition:background .15s ease,color .15s ease}',
        '.lf-limit-btn:hover{background:rgba(125,166,255,.12);color:#dbeafe}',
        '.lf-limit-btn[aria-pressed="true"]{background:rgba(125,166,255,.22);color:#e6f4ff;font-weight:650}',
        '.lf-history-btn{display:inline-flex;align-items:center;gap:5px;cursor:pointer;border:1px solid rgba(125,166,255,.26);border-radius:999px;padding:3px 11px;background:rgba(24,36,60,.72);color:#b9d2f4;font:inherit;font-size:11.5px;line-height:18px;transition:background .15s ease,border-color .15s ease}',
        '.lf-history-btn:hover,.lf-history-btn[aria-expanded="true"]{background:rgba(41,64,104,.86);border-color:rgba(125,211,252,.48);color:#e0f2ff}',
        '.lf-history-btn .lf-count{color:#7dd3fc;font-weight:650}',
        '.lf-toggle-btn{display:inline-flex;align-items:center;gap:4px;cursor:pointer;border:1px solid rgba(125,166,255,.2);border-radius:999px;padding:3px 10px;background:rgba(22,32,53,.58);color:#a9c5e8;font:inherit;font-size:11.5px;line-height:18px;transition:background .15s ease,color .15s ease}',
        '.lf-toggle-btn:hover{background:rgba(41,64,104,.86);color:#e0f2ff}',
        '.lf-mini{align-self:flex-start;padding:6px 2px 2px}',
        '.lf-mini-count{color:#7dd3fc;font-weight:650}',
        '.lf-mini-caret{opacity:.72}',
        '.lf-history-panel{border:1px solid rgba(125,166,255,.24);border-radius:13px;padding:9px;background:rgba(13,21,37,.82);box-shadow:0 8px 24px rgba(2,8,23,.22)}',
        '.lf-history-head{display:flex;align-items:center;gap:7px;margin-bottom:6px}',
        '.lf-history-search{flex:1;min-width:0;border:1px solid rgba(125,166,255,.25);border-radius:8px;padding:5px 9px;outline:none;background:rgba(19,30,51,.9);color:#e7edf8;font:inherit;font-size:12.5px;line-height:20px}',
        '.lf-history-search::placeholder{color:#7187a6}',
        '.lf-history-search:focus{border-color:rgba(125,211,252,.58);box-shadow:0 0 0 2px rgba(56,189,248,.1)}',
        '.lf-clear{border:0;border-radius:7px;padding:3px 7px;background:rgba(125,166,255,.11);color:#a9c5e8;font:inherit;font-size:11.5px;cursor:pointer}',
        '.lf-clear:hover{background:rgba(125,166,255,.2);color:#e7edf8}',
        '.lf-history-meta{display:flex;justify-content:space-between;gap:8px;color:#8198b8;font-size:11px;line-height:18px;padding:0 2px 6px}',
        '.lf-history-list{display:flex;flex-direction:column;gap:8px;max-height:308px;overflow-y:auto;padding:1px 2px 1px 0;overscroll-behavior:contain}',
        '.lf-empty{padding:18px 8px;text-align:center;color:#8fa3bf;font-size:12px}',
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
        '.lf-badges{margin-left:auto;display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:5px}',
        '.lf-badge{font-size:11.5px;font-weight:650;padding:2px 9px;border-radius:999px;border:1px solid currentColor;opacity:.94;white-space:nowrap}',
        '.lf-notify-badge{color:#7dd3fc;background:rgba(56,189,248,.09)}',
        '.lf-notify-badge.lf-n-done{color:#5eead4;background:rgba(45,212,191,.1)}',
        '.lf-notify-badge.lf-n-error{color:#fda4af;background:rgba(251,113,133,.09)}',
        '.lf-notify-badge.lf-n-skipped{color:#94a3b8;background:rgba(148,163,184,.09)}',
        '.lf-thread{margin:9px 1px 1px 3px;padding:8px 10px 8px 11px;border-left:2px solid rgba(125,211,252,.58);border-radius:0 10px 10px 0;background:rgba(56,189,248,.065)}',
        '.lf-n-done .lf-thread{border-left-color:rgba(94,234,212,.68);background:rgba(45,212,191,.07)}',
        '.lf-n-error .lf-thread{border-left-color:rgba(251,113,133,.55);background:rgba(251,113,133,.06)}',
        '.lf-n-skipped .lf-thread{border-left-color:rgba(148,163,184,.35);opacity:.85}',
        '.lf-thread-head{display:flex;align-items:center;gap:6px;color:#8fdcf7;font-size:11.5px;font-weight:650;line-height:18px;margin-bottom:3px}',
        '.lf-thread-arrow{font-size:14px;line-height:16px;opacity:.9}',
        '.lf-thread-state{margin-left:auto;font-weight:500;opacity:.8}',
        '.lf-thread-reply{color:#f1f5ff;white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;line-height:1.6}',
        '.lf-thread-note{color:#88a2c4;font-size:11px;line-height:17px;margin-top:4px}',
        '.lf-notices{display:flex;flex-direction:column;gap:6px;margin-top:2px;max-height:260px;overflow-y:auto;overscroll-behavior:contain;padding-right:2px}',
        '.lf-notice-error{color:#fda4af;font-size:12px;line-height:18px;white-space:pre-wrap;overflow-wrap:anywhere}',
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
        var snapState = React.useState({ feedback: [], running: false, historyReady: false })
        var snap = snapState[0]
        var setSnap = snapState[1]
        var historyOpenState = React.useState(false)
        var historyOpen = historyOpenState[0]
        var setHistoryOpen = historyOpenState[1]
        var queryState = React.useState('')
        var query = queryState[0]
        var setQuery = queryState[1]
        // Every visit to a conversation starts as the compact pill. The
        // expanded/folded choice belongs to this visit only, not to the
        // conversation and not to DSH as a whole.
        var collapsedState = React.useState(true)
        var collapsed = collapsedState[0]
        var setCollapsed = collapsedState[1]
        // A manual fold stays folded when a new answer arrives. The automatic
        // fold on switching sessions may reopen for genuinely new feedback.
        var foldedByHandState = React.useState(false)
        var foldedByHand = foldedByHandState[0]
        var setFoldedByHand = foldedByHandState[1]
        var seenRef = React.useRef({ sid: null, count: 0, noticeSignature: '' })
        var choiceState = React.useState(readLimitChoice)
        var limitChoice = choiceState[0]
        var setLimitChoice = choiceState[1]
        var autoState = React.useState(adaptiveLimit)
        var autoLimit = autoState[0]
        var setAutoLimit = autoState[1]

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
          // Never expose the previous conversation's snapshot while the new
          // one is loading; it belongs to a different session window.
          setSnap(function (previous) {
            return previous.sid === sid ? previous : { sid: sid, feedback: [], running: false, historyReady: false }
          })
          var stopped = false
          var timer = 0
          async function tick() {
            try {
              var res = await fetch(API + '/state?sessionId=' + encodeURIComponent(sid), { cache: 'no-store' })
              var next = await res.json()
              if (!stopped && next && next.ok) {
                if (typeof next.historyReady === 'undefined') next.historyReady = true
                next.sid = sid
                setSnap(next)
              }
            } catch (ignored) { /* host may still be loading */ }
            if (!stopped) timer = setTimeout(tick, 320)
          }
          tick()
          return function () { stopped = true; clearTimeout(timer) }
        }, [sid])

        React.useEffect(function () {
          setHistoryOpen(false)
          setQuery('')
          setCollapsed(true)
          setFoldedByHand(false)
        }, [sid])

        var snapFeedbackCount = snap && Array.isArray(snap.feedback) ? snap.feedback.length : 0
        var snapNoticeSignature = (snap && Array.isArray(snap.feedback) ? snap.feedback : []).map(function (item) {
          return (item.notifications || []).map(function (notice) {
            return [notice.id, notice.phase, (notice.reply || '').length, (notice.error || '').length].join(':')
          }).join(',')
        }).join('|')
        React.useEffect(function () {
          if (!sid || !snap.historyReady || snap.sid !== sid) return
          var previous = seenRef.current
          if (previous.sid !== sid) {
            // Existing history is the baseline, not a reason to reopen after
            // switching back. Only feedback received during this visit opens.
            seenRef.current = { sid: sid, count: snapFeedbackCount, noticeSignature: snapNoticeSignature }
            return
          }
          var hasNewActivity = snapFeedbackCount > previous.count || snapNoticeSignature !== previous.noticeSignature
          if (hasNewActivity && collapsed && !foldedByHand) setCollapsed(false)
          seenRef.current = { sid: sid, count: snapFeedbackCount, noticeSignature: snapNoticeSignature }
        }, [sid, snap.sid, snap.historyReady, snapFeedbackCount, snapNoticeSignature, collapsed, foldedByHand])

        React.useEffect(function () {
          if (typeof window === 'undefined') return
          function syncAutoLimit() { setAutoLimit(adaptiveLimit()) }
          syncAutoLimit()
          window.addEventListener('resize', syncAutoLimit)
          return function () { window.removeEventListener('resize', syncAutoLimit) }
        }, [])

        if (!sid) return null
        // The host is still opening its durable table. Showing "0 条" during
        // that brief window looks like data loss; wait for hydration instead.
        if (!snap.historyReady) return null
        var running = propRunning || !!snap.running
        // Cards keep their stable submission number (#n). The live window is
        // newest-first; Auto shows up to two, or the user pins 1–5. Older
        // cards never expire and remain under the feedback-record button.
        var feedback = snap.feedback || []
        var visibleLimit = limitChoice === null ? autoLimit : limitChoice
        // A root card keeps its original #n for its whole life. When a
        // completion notice arrives on an older root, that thread moves to the
        // live window's top by activity time rather than creating a new card.
        var orderedFeedback = feedback.slice().sort(function (a, b) {
          return activityAt(b) - activityAt(a) || numericId(b) - numericId(a)
        })
        var visibleCards = orderedFeedback.slice(0, visibleLimit)
        var totalNotices = feedback.reduce(function (sum, item) { return sum + (item.notifications || []).length }, 0)
        function chooseLimit(next) {
          setLimitChoice(next)
          try {
            if (next === null) window.localStorage.removeItem(LIMIT_KEY)
            else window.localStorage.setItem(LIMIT_KEY, String(next))
          } catch (ignored) { /* manual choice still applies for this page */ }
        }
        function orderOf(item) {
          var found = /^lf-(\d+)$/.exec(String(item.id || ''))
          return found ? ' #' + found[1] : ''
        }
        function numericId(item) {
          var found = /^lf-(\d+)$/.exec(String(item && item.id || ''))
          return found ? Number(found[1]) : 0
        }
        function activityAt(item) {
          var latest = Number(item.finishedAt || item.createdAt || 0)
          latest = Math.max(latest, Number(item.progressUpdatedAt || 0))
          var notices = item.notifications || []
          for (var i = 0; i < notices.length; i++) {
            var notice = notices[i]
            latest = Math.max(latest, Number(notice.updatedAt || notice.finishedAt || notice.createdAt || 0))
          }
          return latest
        }
        function noticeBadgeText(notice, index, count) {
          var prefix = notice.phase === 'done' ? '✓ ' : notice.phase === 'error' ? '! ' : notice.phase === 'skipped' ? '– ' : '◷ '
          var ordinal = count > 1 ? ' #' + (index + 1) : ''
          return prefix + '追加通知' + ordinal + ' · ' + (NOTICE_LABELS[notice.phase] || NOTICE_LABELS.waiting)
        }
        function noticeSummary(notices) {
          var counts = {}
          for (var i = 0; i < notices.length; i++) {
            var phase = notices[i].phase || 'waiting'
            counts[phase] = (counts[phase] || 0) + 1
          }
          var parts = []
          if (counts.done) parts.push('已送达 ' + counts.done)
          var active = (counts.replying || 0) + (counts.thinking || 0)
          if (active) parts.push('生成中 ' + active)
          if (counts.waiting) parts.push('待发送 ' + counts.waiting)
          if (counts.error) parts.push('失败 ' + counts.error)
          if (counts.skipped) parts.push('未生成 ' + counts.skipped)
          var phase = counts.error ? 'error' : active ? 'replying' : counts.waiting ? 'waiting' : counts.done ? 'done' : 'skipped'
          var prefix = phase === 'done' ? '✓ ' : phase === 'error' ? '! ' : phase === 'skipped' ? '– ' : '◷ '
          return { phase: phase, text: prefix + '追加通知 ' + notices.length + ' 条 · ' + parts.join(' · ') }
        }
        function makeNotice(item, notice, index, count) {
          var phase = notice.phase || 'waiting'
          var kind = notice.kind === 'milestone' ? 'milestone' : 'completion'
          var ordinal = count > 1 ? ' #' + (index + 1) : ''
          var rows = []
          if (phase === 'waiting') {
            rows.push(h('div', { key: 'wait', className: 'lf-wait' }, kind === 'milestone' ? '已登记，主代理出现下一阶段进展时会在同一线程追加这条通知' : '已登记，主代理完成后会在这里追加最终结果', h('i'), h('i'), h('i')))
          } else if (phase === 'thinking') {
            rows.push(h('div', { key: 'wait', className: 'lf-wait' }, kind === 'milestone' ? '主代理到达阶段节点，监督员正在整理阶段通知' : '主代理正在收尾，监督员正在整理最终结果', h('i'), h('i'), h('i')))
          } else if (phase === 'replying') {
            rows.push(h('div', { key: 'reply', className: 'lf-thread-reply' }, notice.reply || '正在写入追加通知…'))
          } else if (phase === 'done') {
            rows.push(h('div', { key: 'reply', className: 'lf-thread-reply' }, notice.reply))
            rows.push(h('div', { key: 'note', className: 'lf-thread-note' }, kind === 'milestone' ? '这是主代理到达阶段节点后追加的结果；仍属于上面这条反馈，不是新的插话。' : '这是主代理完成后追加的结果；仍属于上面这条反馈，不是新的插话。'))
          } else if (phase === 'error') {
            if (notice.reply) rows.push(h('div', { key: 'reply', className: 'lf-thread-reply' }, notice.reply))
            rows.push(h('div', { key: 'error', className: 'lf-notice-error' }, notice.error || '追加通知失败；原即时反馈仍然保留。'))
          } else if (phase === 'skipped') {
            rows.push(h('div', { key: 'note', className: 'lf-thread-note' }, notice.error || '主代理本轮没有再出现对应的阶段节点；这条追加通知未生成。'))
          }
          return h('div', { key: notice.id || 'notice', className: 'lf-thread lf-n-' + phase },
            h('div', { className: 'lf-thread-head' },
              h('span', { className: 'lf-thread-arrow', 'aria-hidden': 'true' }, '↳'),
              h('span', null, '同一线程 · 追加通知' + ordinal),
              h('span', { className: 'lf-thread-state' }, NOTICE_LABELS[phase] || NOTICE_LABELS.waiting)
            ),
            ...rows
          )
        }
        function makeCard(item) {
          var phase = item.phase
          var notices = Array.isArray(item.notifications) ? item.notifications : []
          var progressMode = phase === 'done' && item.action === 'continue' && !!item.progressWatch
          var progressCount = progressMode ? Number(item.progressCount || 0) : 0
          var hasProgress = progressMode && progressCount > 0
          var waitingProgress = progressMode && !hasProgress && !item.progressEndedAt
          var endedProgress = progressMode && !hasProgress && !!item.progressEndedAt
          var label = phase === 'done'
            ? (item.action === 'adjust' && item.interrupted
              ? '已纠偏 · 已停旧稿'
              : hasProgress ? '进展更新' : waitingProgress ? '等待进展' : endedProgress ? '本轮已结束' : (LABELS[item.action] || '已反馈'))
            : phase === 'error' ? '反馈失败' : phase === 'replying' ? '即时回应' : '正在分析'
          var color = phase === 'done'
            ? (hasProgress ? '#86efac' : waitingProgress ? '#7dd3fc' : endedProgress ? '#94a3b8' : (COLORS[item.action] || '#86efac'))
            : phase === 'error' ? '#fb7185' : '#7dd3fc'
          var note = ''
          if (phase === 'done') {
            if (progressMode) {
              if (hasProgress) note = '已同步主代理在主界面给出的最新阶段进展；有新的进展时会继续覆盖更新。'
              else if (waitingProgress) note = '已收到，先让你安心等待；主代理出现真实阶段进展时会更新这张卡。'
              else note = '主代理已结束本轮；这张卡没有捕获到新的阶段进展，请查看主界面里的最终结果。'
            } else if (item.action === 'stop') note = item.cancelled ? '已请求中止当前执行，并让主代理先处理你的最新要求。' : '主代理已不在执行中；这条反馈保留在当前会话。'
            else if (item.action === 'adjust') note = !item.delivered ? '已立即反馈；建议未能送达主代理。' : item.interrupted ? '已请求停止旧的生成并保留纠偏要求；修正后的结果将接续交付。' : '已立即反馈；纠偏要求会在下一步合入，并继续约束本轮决策。'
            else note = '已立即反馈；没有额外打断，原任务继续。'
            if (item.delivered) note += ' 若与更早的纠偏冲突，以你最新一条为准。'
          }
          var topBadges = [
            h('span', { key: 'action', className: 'lf-badge', style: { color: color } }, label)
          ]
          if (notices.length === 1) {
            var onlyNotice = notices[0]
            var nphase = onlyNotice.phase || 'waiting'
            topBadges.push(h('span', {
              key: onlyNotice.id || 'notice', className: 'lf-badge lf-notify-badge lf-n-' + nphase,
              title: '这条反馈登记了追加通知：' + (NOTICE_LABELS[nphase] || NOTICE_LABELS.waiting)
            }, noticeBadgeText(onlyNotice, 0, 1)))
          } else if (notices.length > 1) {
            var summary = noticeSummary(notices)
            topBadges.push(h('span', {
              key: 'notice-summary', className: 'lf-badge lf-notify-badge lf-n-' + summary.phase,
              title: '同一条反馈下共有 ' + notices.length + ' 条追加通知；卡片内列表可滚动查看'
            }, summary.text))
          }
          return h('div', { key: item.id, className: 'lf-card lf-' + phase },
            h('div', { className: 'lf-top' },
              h('span', { className: 'lf-dot' }),
              h('span', { className: 'lf-title' }, '实时反馈' + orderOf(item)),
              h('div', { className: 'lf-badges' }, topBadges)
            ),
            h('div', { className: 'lf-quote' }, '你：' + item.text),
            phase === 'thinking' ? h('div', { className: 'lf-wait' }, '监督员正在读你的插话', h('i'), h('i'), h('i')) : null,
            phase === 'replying' ? h('div', { className: 'lf-reply' }, item.reply || '正在组织回应…') : null,
            phase === 'done' ? h('div', { className: 'lf-reply' }, item.reply) : null,
            waitingProgress ? h('div', { className: 'lf-wait' }, '等待主代理的真实进展', h('i'), h('i'), h('i')) : null,
            phase === 'error' ? h('div', { className: 'lf-error-text' }, item.error || '监督调用失败') : null,
            note ? h('div', { className: 'lf-note' }, note) : null,
            notices.length ? h('div', { className: 'lf-notices' }, notices.map(function (notice, index) { return { notice: notice, index: index } }).reverse().map(function (entry) {
              return makeNotice(item, entry.notice, entry.index, notices.length)
            })) : null
          )
        }
        var cards = visibleCards.map(makeCard)
        var searchTerms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
        var filteredCards = orderedFeedback.filter(function (item) {
          if (!searchTerms.length) return true
          var status = item.phase === 'done' ? (LABELS[item.action] || '') + (item.progressWatch ? ' 进展更新 等待进展 本轮已结束' : '') : item.phase === 'error' ? '反馈失败' : '正在分析 即时回应'
          var noticeSearch = (item.notifications || []).map(function (notice) {
            return ['追加通知', NOTICE_LABELS[notice.phase] || '', notice.reply || '', notice.error || ''].join(' ')
          }).join('\n')
          var haystack = ['实时反馈' + orderOf(item), status, item.text || '', item.reply || '', item.error || '', noticeSearch].join('\n').toLowerCase()
          return searchTerms.every(function (term) { return haystack.indexOf(term) !== -1 })
        }).map(makeCard)

        if (collapsed) {
          return h('div', { className: 'lf-shell lf-mini' },
            h('button', {
              type: 'button', className: 'lf-toggle-btn', 'aria-expanded': 'false',
              title: feedback.length ? '展开实时反馈（' + feedback.length + ' 条记录，不丢失）' : '展开实时反馈（暂无记录，可查看按键提示）',
              onClick: function () { setCollapsed(false); setFoldedByHand(false) }
            },
              h('span', { className: 'lf-spark' }, '✦'),
              h('span', null, '实时反馈'),
              feedback.length ? h('span', { className: 'lf-mini-count' }, feedback.length) : null,
              h('span', { className: 'lf-mini-caret' }, '▸')
            )
          )
        }

        return h('div', { className: 'lf-shell' },
          historyOpen
            ? h('div', { className: 'lf-history-panel', role: 'region', 'aria-label': '实时反馈记录' },
                h('div', { className: 'lf-history-head' },
                  h('input', {
                    className: 'lf-history-search', type: 'search', value: query, autoFocus: true,
                    placeholder: '搜索原话、监督回复或编号…', 'aria-label': '搜索反馈记录',
                    onChange: function (event) { setQuery(event.target.value) },
                    onKeyDown: function (event) { if (event.key === 'Escape') { event.preventDefault(); setHistoryOpen(false) } }
                  }),
                  query ? h('button', { type: 'button', className: 'lf-clear', title: '清空搜索', onClick: function () { setQuery('') } }, '清空') : null
                ),
                h('div', { className: 'lf-history-meta' },
                  h('span', null, (searchTerms.length ? '找到 ' + filteredCards.length + ' 条，共 ' + feedback.length + ' 条' : '本会话共 ' + feedback.length + ' 条反馈') + (totalNotices ? ' · ' + totalNotices + ' 条追加通知' : '')),
                  h('span', null, '最新的在最上面')
                ),
                filteredCards.length
                  ? h('div', { className: 'lf-history-list' }, filteredCards)
                  : h('div', { className: 'lf-empty' }, '没有找到匹配的反馈。换个关键词试试，或清空搜索。')
              )
            : cards.length ? h('div', { className: 'lf-feed' }, cards) : null,
          h('div', { className: 'lf-footer' },
            h('div', { className: 'lf-left' },
              // Keep the expand/collapse toggle pinned to the lower-left in both
              // states, so it never jumps across the footer while being used.
              h('button', {
                type: 'button', className: 'lf-toggle-btn', 'aria-expanded': 'true',
                title: '折叠实时反馈，只留一个小图标；记录仍会保留',
                onClick: function () { setCollapsed(true); setFoldedByHand(true); setHistoryOpen(false) }
              }, '▾ 收起'),
              h('div', { className: 'lf-hint', title: '直接使用下方 DSH 原生输入框。工作时 Enter 发送即时反馈，Ctrl+Enter 保留原生排队模式；空闲时 Enter 正常发送。只有收起面板时才隐藏这条提示。' },
                h('span', { className: 'lf-spark' }, '✦'),
                h('b', null, '实时反馈已接管'),
                h('kbd', null, 'Enter'),
                h('span', null, '即时插话'),
                h('span', { className: 'lf-sep' }, '·'),
                h('kbd', null, 'Ctrl+Enter'),
                h('span', null, '原生排队')
              )
            ),
            h('div', { className: 'lf-actions' },
              h('div', { className: 'lf-limit', role: 'group', 'aria-label': '常驻实时卡片显示数量', title: '常驻卡片数量：自动或手动 1–5 条。自动：窗口高度小于 ' + COMPACT_HEIGHT + 'px 时显示 1 条，否则 2 条；手动选择会被记住。' },
                h('button', { type: 'button', className: 'lf-limit-btn', 'aria-pressed': limitChoice === null ? 'true' : 'false', title: '按当前窗口高度自动适配（目前 ' + autoLimit + ' 条）', onClick: function () { chooseLimit(null) } }, '自动·' + autoLimit),
                LIMIT_OPTIONS.map(function (n) {
                  return h('button', {
                    key: n, type: 'button', className: 'lf-limit-btn',
                    'aria-pressed': limitChoice === n ? 'true' : 'false',
                    title: '始终常驻显示最新的 ' + n + ' 条',
                    onClick: function () { chooseLimit(n) }
                  }, String(n))
                })
              ),
              feedback.length ? h('button', {
                type: 'button', className: 'lf-history-btn', 'aria-expanded': historyOpen ? 'true' : 'false',
                title: historyOpen ? '收起反馈记录，回到常驻实时卡片' : '打开全部反馈记录，可以滚动翻阅和搜索',
                onClick: function () {
                  if (historyOpen) setHistoryOpen(false)
                  else { setCollapsed(false); setFoldedByHand(false); setHistoryOpen(true) }
                }
              },
                h('span', null, historyOpen ? '收起记录' : '⌕ 反馈记录'),
                h('span', { className: 'lf-count' }, feedback.length + ' 条')
              ) : null
            )
          )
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
