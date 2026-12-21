# Changelog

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
