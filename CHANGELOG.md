# Changelog

## 0.5.1 — 2026-12-23

### Security — explicit DSH route admission

- The read-only feedback endpoints now explicitly register with `webServer.register({ auth: 'required', ... })`. DSH owns authentication and route admission; anonymous requests never reach the plugin handler. The `/state` payload includes private correction text and replies, so this boundary belongs to the host, not ad-hoc credential parsing in the plugin.
- `package.json` declares `engines.dsh: ">=0.2.3"`, opting the package into DSH's route-admission contract and refusing older hosts. Verified with the installed DSH compatibility evaluator: `0.3.0-rc.4` and `0.2.3` are accepted; `0.2.2` is rejected.
- Added a regression assertion for the manifest range and registered `auth` policy. Existing supervisor, notices, persistence and UI behavior are unchanged; no new dependencies or model calls.

### Verified

- **40/40 automated tests pass** (28 host + 12 client).
- **Live DSH Desktop 0.3.0-rc.4 on Windows**: reloaded the plugin; the authenticated interface remained enabled and restored its 22 saved feedback records with controls intact. Direct unauthenticated `GET /health` and `GET /state?sessionId=any` returned `HTTP 401 unauthorized` from the host.
- Bumped `package.json`, runtime export, `/health` and the manifest-consistency test to 0.5.1.

## 0.5.0 — 2026-12-22

### Added — progress sync and multi-notice threads

- Ask for progress while a run is active and the supervisor now answers with `PROGRESS: yes`: the card shows a `等待进展` badge, a short reassurance and a dynamic waiting bar instead of pretending to know unknown status. The prompt also no longer asks the supervisor to restate the user's question.
- When the main agent emits a stage reply (an assistant message carrying text plus a tool call), the plugin reads that text from DSH's native assistant stream/session event and replaces the reply of the matching progress card. The same card switches to `进展更新` and keeps its original number and thread; no extra card or model call is created. Final answers without a tool call never overwrite progress, and an idle turn without any stage reply closes the card honestly as `本轮已结束`.
- `FOLLOWUP` now accepts a count from 0 to 10 (legacy `yes` still means 1). For multiple notices, all but the last are `milestone` notices triggered by successive stage replies; the last is a `completion` notice delivered at the turn-stopping boundary. Milestones that never get a matching stage are marked `未生成` with a clear reason instead of inventing a result.
- Multiple notices stay inside the original feedback card in a scrollable area (max height 260px) with the newest notice first; the header badge aggregates them as `追加通知 N 条 · …`. Progress cards, multi-notice threads and skipped states are covered by the browser-control tests.

### Verified

- **39/39 automated tests pass**: 27 host tests plus 12 browser-control tests. New coverage includes progress wait/mirror/final-answer guarding, idle honest closure, PROGRESS only on `continue`, numeric FOLLOWUP up to 10, stage-triggered milestone notices, skipped leftover milestones, streaming control-line stripping, and the progress/multi-notice UI.
- **Live Windows DSH 0.3.0-rc.4 new-session check**: a five-stage wait task received a progress question mid-run. The card first showed the waiting state (with the first real stage summary already visible), then updated in place as each later stage reply arrived, and closed cleanly when the run became idle. A second live message registered three notices: two stage milestones were delivered during the run and the completion notice was delivered at turn-stopping; the stored record confirmed the progress card and all three notices.
- Version bumped to 0.5.0 in `package.json`, `index.js` and the manifest-consistency test. The plugin bundle patch still defaults fresh profiles to `ui-conversation.busyEnter: steer`.

## 0.4.1 — 2026-12-22

### Added — zero-config install on a fresh profile

- The plugin's own bundle patch now sets `ui-conversation.busyEnter: steer`. DSH defaults to `queue`, so a freshly installed profile now gets live feedback from Enter mid-run without a manual settings change.
- A profile that explicitly overrides `busyEnter` still wins, because profile patches load after bundle layers. Existing users who explicitly set `queue` need to remove or change that override.
- Bumped the package, runtime export, `/health`, and manifest-consistency test to 0.4.1.

## 0.4.0 — 2026-12-22

### Added — completion notices that stay with the original feedback

- When a running user explicitly asks to be told the result after the work is done, the supervisor records `FOLLOWUP: yes` without stopping the main task. The immediate card shows an amber `◷ 追加通知 · 待发送` badge and an indented `同一线程 · 追加通知` with a live status. No extra feedback number or immediate model call is created.
- At the original turn's closing boundary, DSH's awaited `agent/turn-stopping` hook first waits for active supervision, then runs one bounded independent notification call using the current conversation model. The notice reads the final visible result, later corrections, and still-active constraints; it reports a concise result or an honest failure instead of inventing completion.
- Notice states flow `waiting → thinking → replying → done|error`. The badge and nested thread update in place (`待发送 / 整理中 / 写入中 / 已送达 / 失败`), notices are searchable with their parent feedback, and a completed notice marks the parent active so it returns to the top of the newest-first live cards. Manual folding is still respected.
- Notices are persisted inside their parent feedback record. Completed notices survive reload/restart, and an interrupted notice is restored as an explicit error with any partial text retained. Failure never fails the main task and never cancels it.
- Added a privacy-safe feature illustration (`assets/demo-live-feedback.png`), reproducible from `scripts/render-demo.py` with Pillow; the image contains fictional UI copy only. Declared it in `screenshots.json`, embedded it in the README and marketplace copy, and refreshed listing text and package description for v0.4.0.

### Verified

- **32/32 automated tests pass**: 22 host tests plus 10 browser-control tests, including deferred notice scheduling, nested threads, streaming control-line stripping, failure isolation and durable recovery.
- **Live Windows DSH check**: in an existing weekend-outing session, a native Enter mid-run asked to append a completion notice. The card first showed `追加通知 · 待发送`, then updated after the main task ended to `追加通知 · 已送达` with the notice body. The on-disk record confirmed one feedback root and one `done` notice.

## 0.3.7 — 2026-12-22

### Changed — quiet sessions start folded, active histories keep the full hint

- A conversation with **no feedback history** now starts as the compact lower-left pill `✦ 实时反馈 ▸`. It shows no misleading `0` count and takes no card or footer space until opened.
- Clicking that pill expands the usual footer, including the `Enter 即时插话 · Ctrl+Enter 原生排队` hint and controls, even while there are still zero records. An explicit expansion stays open across status updates; an explicit `▾ 收起` stays folded.
- Sessions with feedback history (including records restored from durable storage) still open expanded under the v0.3.6 rule: the key hint remains visible while idle, and only folding hides it. If a fresh session receives its first real feedback while untouched, it opens automatically to show that feedback.
- Folding is a display choice for the current visit; no new storage key, model call or background work was added.

### Verified

- **22/22 tests pass** — the browser-control harness now covers a never-used session's default pill, opening it to see the idle hint, folding it again, persisted-history expansion, and automatic opening when the first feedback arrives. The host tests remain unchanged.

## 0.3.6 — 2026-12-22

### Fixed — keep the key hint visible whenever the panel is expanded

- The `✦ 实时反馈已接管　Enter 即时插话 · Ctrl+Enter 原生排队` hint no longer depends on `running`. It stays on the lower-left while the panel is expanded, including while DSH is idle or a new session has no feedback yet.
- Only collapsing the panel with `▾ 收起` hides the hint, together with the cards and controls; expanding the pill brings it back in the same place. The tooltip now also states that idle Enter sends normally.
- No model, storage, scoring, keyboard-handling or record-retention logic changed.

### Verified

- **21/21 tests pass** — the new browser-control regression renders the real `client.js` while idle with zero records and with saved records, asserts that the hint is present, clicks the real collapse button and confirms the hint/footer disappear, then clicks the pill and confirms the hint returns.
- Live DSH check: after switching to an already completed (idle) weekend-outing session with no cards showing, the expanded footer still displayed the two keyboard hints and the `自动·1｜1｜2｜3｜4｜5` control.

## 0.3.5 — 2026-12-22

### Added — choose how many live cards you want

- The live-card limit control is now `自动·N｜1｜2｜3｜4｜5`. Manual choices pin exactly that many newest cards from 1 through 5; `自动` keeps the previous viewport rule (one card below 1000px, otherwise two).
- Manual preferences persist in the same single `localStorage` key. Existing `1`/`2` choices remain valid; missing, non-numeric or out-of-range values fall back to Auto. Choosing more cards changes display only: records, numbering, supervision and history search are untouched.
- README and the marketplace listing copy now describe Auto 1–2 and manual 1–5.

### Verified

- Full suite: **20/20 tests pass** — 17 host tests plus 3 new browser-control tests that run the real `client.js` in a VM and exercise its rendered buttons and saved preference handling.
- Live DSH check on Windows: the footer showed `自动·1｜1｜2｜3｜4｜5`; choosing `5` displayed all five retained feedback cards newest-first, choosing `3` showed only the three newest, and choosing `自动·1` restored the compact single-card view. No host restart was needed for this client-only update.

## 0.3.4 — 2026-12-22

### Added — the record survives the app

- Feedback history is now durably stored per session through DSH's built-in `storageDomain` JSON backend (`dsh_live_feedback` → `sessions/<sessionId>.json`). Accepted interjections and final verdicts are written once each (never per stream chunk); after a DSH restart or plugin reload the original words, reply, phase, delivered/cancelled flags, stable `#N` numbers and deduplication keys come back. Unfinished records are restored explicitly as interrupted errors; turn-scoped constraints remain memory-only.
- `▾ 收起` and the collapsed `✦ 实时反馈 N ▸` pill now live in the same bottom-left slot of the composer area. The adaptive/manual live-card controls and the bottom record button keep their places.
- Storage failures (open/read/write) fall back to the previous in-memory live mode, surface through `/health`, and never block native steering or the main task. Invalid record files are backed up and skipped by the host storage layer.

### Fixed

- The first durable build tried to open domain `dsh-live-feedback`; DSH's JSON backend rejects hyphens (`invalid unit name`). The domain is now the valid slug `dsh_live_feedback`.
- While a reload is still opening/hydrating the table, `/state` now reports `historyReady:false`; the UI waits instead of flashing `0 条`. A memory-only fallback reports ready so it cannot leave the UI blank forever.

### Verified

- `node --check index.js`, `node --check client.js`, and **17/17** host tests pass. New cases cover all-record retention across a simulated restart, restoration of an interrupted record as a saved error, hydration readiness, and storage failure fallback.
- Real DSH Desktop 0.3.0-rc.4 on Windows: a live steer in an existing weekend-outing session produced `已纠偏 · 已停旧稿`; the host created a real record under `.dsh/storages/dsh_live_feedback/sessions/`. After disabling and re-enabling the plugin (fresh in-memory state), three saved records (all `continue`, all `done`) were still on disk and the UI returned with history `#3` and `反馈记录 3 条`. Earlier persisted reload also restored `#1`.
- Collapse control and restored history were exercised in the live DSH UI. Live model verdict quality and timing remain model-dependent; file mtime is not a cloud sync or backup.

## 0.3.3 — 2026-12-21

### Added — fold it out of the way

- When feedback is showing, a `▾ 收起` control now folds the whole live feedback area to one small `✦ 实时反馈 N ▸` pill above the native composer. Clicking the pill restores the cards/controls/history unchanged. Collapsing is display-only: native typing, Enter supervision and retained records keep working. Opening feedback records expands the UI again.
- `Ctrl/Cmd+Enter`, normal idle sending, drafts and attachments remain untouched. The adaptive `自动·N｜1｜2` control and searchable record list are unchanged.

### Changed — keep every feedback record in this session

- Removed the per-session feedback eviction limit. Earlier releases deliberately capped the in-memory list (development builds 8, later published source 16) to keep the plugin small; the live HMR instance kept showing the older cap at 8 records while serial numbers continued rising. That explained “#35 but only 8 records”. Stable `#N` is a submission serial; `N 条` is the number currently retained. Existing evicted records cannot be recovered from memory.
- v0.3.3 now keeps all feedback records and their deduplication keys for the lifetime of the host process, so the count grows with every accepted interjection and never wraps or stays pinned at a cap. Records are still in-memory only and are cleared by a host/plugin restart; memory and the local `/state` polling payload now grow linearly with the number of interjections. Constraint storage is still capped separately at 8 current-turn constraints.

### Verified

- Syntax checks pass; all 14 host tests pass, including a new regression that submits 24 interjections, asserts that all 24 ordered IDs/texts are retained, and confirms deduplication still rejects a replay of the oldest one.
- Live DSH hot-reload verified the fold control: expanded cards collapsed to the single pill and the native composer remained empty and usable. Backend reload of the all-retained policy still needs final installed-runtime verification after release.

## 0.3.2 — 2026-12-21

### Fixed — release audit found a stale version and dead code

- The host runtime still advertised `0.3.0` even though package.json and the installed bundle were `0.3.1`. Version is now a single exported constant (`0.3.2`) used by `/health`; a manifest-consistency test prevents the package, host runtime and diagnostics from drifting again.
- Removed the legacy `POST /interject` write endpoint and its body parser. The unified native-composer version never used it; only read-only GET diagnostics and the original composer remain. This removes an unnecessary write surface and dead code.

### Audit

- `node --check index.js`, `node --check client.js`, and all host tests pass; tracked files match the published bundle list and the working tree is clean. No third-party runtime dependencies, `eval`, `innerHTML`, child process or environment-token access in the plugin.
- Live UI-verified on DSH: auto sets one card at the compact 1424×924 viewport; manual 2 shows two (#14,#13); manual 1 shows one; Auto restores one and the accessibility tree confirms its `aria-pressed="true"`. Feedback history count remains 8 while only one/two cards are pinned.

## 0.3.1 — 2026-12-21

### Changed — less screen coverage

- The live card window is now responsive and capped at two cards. In **Auto** (default), a viewport shorter than `1000px` shows only the newest **one** card; taller viewports show up to two. It re-evaluates on window resize.
- Added a compact `自动·N｜1｜2` control beside the feedback-record button. Users can pin one or two live cards regardless of viewport; choosing Auto restores responsive behavior and removes the preference. The hard upper limit stays two because the newest reply is the actionable one and additional cards give diminishing value while covering more of the conversation.
- Manual choices persist in one browser `localStorage` key (`dsh-live-feedback:visible-limit`); no feedback text enters that storage. History and local keyword search still include all retained feedback regardless of the live limit.

### Verified

- Client syntax check passes; the 12 existing host tests still pass unchanged.
- Live DSH at a 1424×924 window shows `自动·1` active and exactly one card (#14); choosing `2` immediately shows two cards (#14, #13); choosing `1` returns to one; choosing `自动` resets the preference and shows one again on the compact window.

## 0.3.0 — 2026-12-21

### Changed — correction that lasts

- `adjust` now asks the supervisor for a second protocol line, `CANCEL: yes|no`. A directional/format/length rewrite that makes the current draft obsolete cancels only that obsolete generation (`agent.cancel({kind:'user'}, {keepInbox:true})`) before steering the correction. Small additive changes use `CANCEL: no` and merge at the next step without killing useful work.
- Confirmed corrections are remembered for the current turn. A host-owned dynamic system-prompt section lists the original words (latest wins on conflict) and tells the main agent to replace conflicting old drafts with a complete, self-contained corrected deliverable. The section is refreshed at each assembly, survives history compaction for that turn, and clears on the next real user turn or a stop verdict.
- Added an awaited `agent/turn-stopping` barrier. If a supervisor verdict is still pending when the main agent is about to become idle, the boundary waits for it. An `adjust`/`stop` steers before release, so DSH sees fresh inbox input and keeps working; a verdict can no longer arrive after the turn was already allowed to finish. Verdicts arriving at the closing edge skip cancelling finished generation and just hand off.
- The correction directive now requires a full corrected result, not a bare acknowledgement. Existing regression wording remains covered.

### Changed — readable bursts

- One interjection still produces one independently readable card with a stable submission number (`实时反馈 #10`, `#11`, …). Supervisors run FIFO per session so replies cannot overtake each other; later verdicts see earlier confirmed corrections and are told to say when the latest instruction overrides an earlier one.
- The live window holds exactly **two** cards, newest first. A new card takes the top slot immediately and pushes the oldest out of the live view; no countdown, no manual dismissal, no scrolling to discover the newest reply. Older cards remain available through the feedback-record button.
- Added a compact `⌕ 反馈记录 · N 条` button next to the status capsule. It opens a scrollable, collapsible panel containing every feedback card in the current session, newest first, with instant local search across original wording, supervisor reply, number and status. Empty search shows all; multiple terms are AND-ed; Escape or “收起记录” returns to the two-card live window. No extra chat input, no model call, no index, no added storage.
- Streamed control lines (`CANCEL: yes|no`) are hidden until complete and never leak into the user-facing reply.

### Verified

- 12 host tests pass, covering native steer/queue lanes, immediate streaming, pre-emption with `keepInbox`, dynamic constraint lifecycle and teardown, partial control-line parsing, the awaited turn-stopping barrier, duplicate events, failures, and rapid two-card FIFO ordering.
- DSH hot-reload in a real session shows the numbered cards, newest-first two-card window, latest-wins note, the feedback-record button/panel, keyword filtering (for example “内存” narrowed 8 cards to the matching card), and Escape collapsing back to the two live cards.
- A fresh real DSH session sent the original “hiking” article request, then a natural correction to “beach sunset”. The supervisor streamed an immediate `已纠偏` reply, the directive entered the transcript, and the main agent delivered a complete new sunset article. In that run the supervisor chose not to cancel mid-generation (`CANCEL: no`), so the first draft was still visible before the corrected article; pre-emption and the awaited barrier are covered deterministically by the host tests, not guaranteed for every live model decision.

## 0.2.1 — 2026-12-21

### Fixed

- Removed the `adjust` directive tail “先简短确认你如何调整；不要机械重复…”. A real DSH demo showed the main agent followed that wording literally: after “篇幅改成400字吧” it replied only “已按新要求调整…约400字” and did not output the revised article. The directive now requires an immediately delivered, complete, self-contained corrected result for direction/length/format changes, explicitly forbids a bare acknowledgement or claiming a change without delivering it, and marks conflicting old-direction content as superseded. It also preserves a user's “只输出正文” constraint instead of forcing a meta confirmation.
- Added wording regression checks to the native adjust host test. All 8 tests still pass.

## 0.2.0 — 2026-12-21

### Changed

- Unified interjection around DSH's native composer. The extra textarea, send button and browser-side send path are gone.
- With the tested profile's `busyEnter: steer`, plain Enter in the running composer is native next-step steering. The host observes that steer and starts the independent supervisor. Ctrl/Cmd+Enter stays native queue and is deliberately ignored.
- A small status capsule above the untouched composer explains the two modes; feedback cards appear there only while relevant.
- Supersedes the separate input bar from `dsh-improved-inline-edit`. That plugin is disabled in the test profile; its phrase pool, attachment buttons and recall UI are intentionally not reproduced. Native drafts, attachments and send controls continue to belong to DSH.
- Supervisor verdicts: `continue` acknowledges only; `adjust` appends a next-step supervision directive; `stop` requests `agent.cancel({kind:'user'})` and hands off with a directive.

### Fixed

- The first verdict regex consumed the newline after the `ACTION:` header, so a valid reply body could be discarded and replaced with a fallback. Horizontal whitespace is now bounded to the protocol line; a real streamed fragment (`ACTION: ad` + `just\n…`) is covered by tests.

### Verified

- 8 host integration tests pass using the real `apply(ctx)` with fake DSH inbox/LLM adapters.
- Installed with `plugin_manager`: `application: applied`. Old Inline disabled.
- Live DSH UI: status capsule replaced the old extra input bar. Typing into the native composer and pressing Enter delivered the native user message and produced a supervisor feedback card before the main agent's next step.

## 0.1.0 — 2026-12-21

- Initial host supervisor, streaming feedback cards and temporary standalone dock input. Superseded by 0.2.0 before public release.
