# Handoff — OpenCode Session Widget

## Purpose

Windows Electron always-on-top overlay that monitors the local OpenCode background service and shows all active/finished sessions and subagents in a small pill (collapsed by default) that expands on hover/focus. It only reads the service API; the widget itself consumes no model tokens.

## Current status

Status: finished (2026-12-02). 92/92 unit tests pass (`npm test`), `npm run smoke` and the global `--smoke-test` pass, and the core flows have been checked live (see Verification status). Source: https://github.com/oddball07/opencode_notifier (branch `main`, working tree clean). Only dependency is Electron ^38 (devDependency); no UI framework, no bundler, no lint/build scripts.

The finished chime, its header volume slider, idle hover expansion, pending form/question alerts, and phone notifications were the last additions.

## Quick start / commands

Start any prompt (widget runs globally):

```
opencode-widget
```

Dev mode:

```
cd D:\AI\opencode_widget; npm start
```

Git (source of truth):

```
git pull
git status
```

Push after changes: `git add -A; git commit -m "..."; git push`.

Tests:

```
npm test
```

Smoke test:

```
npm run smoke
```

Demo (separate profile, tray-less, seeded fake finished family for testing family ×):

```
opencode-widget --demo-finished
```

Stop: tray icon → Quit. There is no `--stop` command. Note: the header × only collapses the pill; it does not quit.

Close all widget windows from PowerShell:

```powershell
Get-Process electron | Where-Object { $_.MainWindowTitle -eq 'OpenCode' } | ForEach-Object { $_.CloseMainWindow() }
```

Unlink the global command:

```
npm unlink -g opencode-session-widget
```

## Architecture / files

- `electron/main.js` — BrowserWindow/tray, top-right anchor, 164x38 pill / 340x(auto, max 420) expansion animation (340ms `cubic-bezier(.2,.8,.2,1)`, forced even under reduced motion; continuous motion still reduced), IPC (`widget:`-prefixed channels: `state`, `resize`, `expand`, `dismiss`, `dismiss-family`, `open-session`, `ready`), single instance, smoke mode, `--demo-finished`.
- `electron/preload.js` — context bridge exposing `window.widget` (state/resize/expand/dismiss/dismiss-family/open-session/clear-finished subscriptions, ready).
- `electron/monitor.js` — service discovery/sync, active session IDs, `Session.Info`, ancestors, child sessions, latest messages, pending permissions (`/api/permission/request`), pending forms (`/api/form` fetch + form events), SSE events, state push, demo seed.
- `electron/state.js` — reducer/snapshot (groups + subagents), model/tokens/permission/`form`, `rootActive`/`rootFinishedAt`, dismissed tombstones, prune, `applyForms` (fills the snapshot `form` field), `dismissSession`/`dismissFamily`, permissions.
- `electron/service.js` — `service.json` discovery, Basic auth, HTTP fetch, SSE parser.
- `electron/geometry.js` — placement/clamp math.
- `renderer/index.html`, `renderer/app.js`, `renderer/present.js`, `renderer/style.css` — UI. `app.js` handles default collapsed, hover/focus, 500ms hover grace, close suppression, needs/finished auto-open, persistent finished list, family ×/per-subagent ×, render signature, resize dedupe. Plays the soft finished chime (try/catch-guarded WebAudio, fires only on a new finished transition via the present.js autoOpen flag) and `playAttentionTone` for forms; the needs view has a form branch. Header volume slider persists in localStorage and previews the chime. `present.js` holds the pure view model (including derived `familyFinished`, `oldestAttention`, and the form variant of needsInput), signature, finished-notification and dismiss helpers. Local Inter + JetBrains Mono fonts. CSS panel-in fade and radius transition; 205x64 physical collapsed quirk at 125% DPI while the visible pill is 38 CSS. Idle hover expands a header-only panel so the volume slider is reachable (present.js `expanded = !collapsed`).
- `bin/opencode-widget.js` — global command. Package name `opencode-session-widget`, bin name `opencode-widget`.
- Tests — 92 total across geometry/state/present/monitor/service (`node --test`).
- Assets — `assets/tray.png`, `renderer/fonts/InterVariable.woff2`, `renderer/fonts/JetBrainsMonoVariable.woff2`.
- `README.md`.

## Behavior contract

- Collapsed by default in all states. The pill reflects idle / N running / needs input / finished.
- Hover or focus expands in every state, including idle; idle expands to a header-only strip (dot/summary + volume slider, no ×) at 340 wide and collapses ~500ms after the pointer leaves. Collapsed idle stays 164x38.
- Active work never auto-expands.
- A new permission auto-expands and stays open until Dismiss, answer, or close.
- A new form/question (Plan mode) behaves like a permission: auto-expand, show the question and its field count, play a descending "attention" chime, and offer Open session / Dismiss. Forms on inactive sessions are ignored, and the widget cannot answer them — open the session on the phone or terminal. The attention chime is separate from the ascending finished chime and respects the header volume slider.
- The finished transition auto-expands for 6s then collapses, but the finished list is NEVER cleared.
- A new finished transition plays a soft two-note chime (renderer WebAudio, no asset). The very first snapshot after launch never chimes, so restarting the widget stays silent even with old finished sessions listed.
- Chime volume is adjustable with a small slider in the expanded header (next to ×); it is persisted in localStorage (`widget.chimeVolume`, default 0.5, mapped to peak gain 0.2 × value) and previews the chime ~250ms after the last change. The slider does not exist in the collapsed pill.
- Persistent finished summary/list/footer/View.
- Family × appears only when the whole family is inactive, and removes that family from the UI only. Per-subagent × removes one.
- Dismissed items get tombstones; only tracked/current-run sessions are shown.
- The header close × is suppressed from re-expanding while the pointer stays; it re-expands after leave/re-enter.
- Idle pill is draggable across its whole surface. An active collapsed pill must be expanded first and is dragged by the header (the dot grip was removed).
- Tray has Open / Quit; single instance.
- Open Session/View runs `opencode mini --session <id>` in a new terminal at the session directory. There is no desktop deep link.

## Data / API / environment

- Windows, Node 24, Electron 38, OpenCode shared background service.
- Service registration: `join(XDG_STATE_HOME or ~/.local/state, 'opencode', 'service.json')`.
- Auth: Basic `opencode:<password>`.
- The API is experimental. Endpoints read: `/api/session/active`, `/api/session`, `/api/session/:id`, `/api/session/:id/message`, `/api/session?parentID`, `/api/permission/request`, `/api/form`, `/api/event` (SSE, data-only frames).

## Verification status

Verified:

- 92 tests pass.
- `npm run smoke` and global `opencode-widget --smoke-test` pass.
- Live: hover expands partially at ~100ms and fully by ~400ms with no second jump.
- Live: header close stays collapsed while the pointer remains; re-expands after leave/re-enter.
- Live: demo family × removed only the fake family and left real rows; summary/footer updated.
- Live: phone push confirmed — ntfy.sh cached root-finish pushes and a notification was received on the iPhone.

Not live-tested: the form/question card UI and the Plan-mode flow (covered by unit tests only), idle-pill drag (CSS app-region; test with no active agents), and tray/quit. The active collapsed pill is not draggable by the dot; expand and drag the header instead.

## Known caveats

- No lint or build scripts.
- No pre-launch history backfill.
- No `--stop` command; quit via tray.
- The demo is tray-less and uses a separate profile.
- The expanded animation intentionally overrides OS reduced motion; continuous motion remains reduced.
- Collapsed window measures ~205x64 physical at 125% DPI (Windows transparent-window minimum) while the visible pill is 38 CSS.
- `widget:clear-finished` / `monitor.clearFinished` exists in preload + monitor but is not wired to any UI control (dead path).
- The finished chime is skipped on the first snapshot (use a live finishing agent to test it, not the startup demo). Slider at 0 is silent with no preview; the slider lives only in the expanded header, and its value is per-profile (the demo profile has its own).
- Hovering an idle widget widens it from 164 to 340 (header-only); this is intentional so the volume slider is reachable.
- Plan-mode questions cannot be answered from the widget (no POST/form reply path); use the session in the terminal or the phone app. A form created on an idle session is ignored until that session is active.

## Phone notifications (ntfy)

Native phone control uses the official OpenCode iOS app (App Store, requires iOS 26) paired with `opencode pair --remote`; scan the code inside the app, not the Camera. No Apple developer account is needed.

Finish/prompt notifications are independent of the widget: a local OpenCode v2 plugin at `C:\Users\hiten\.config\opencode\plugins\phone-notify.ts` subscribes to the server event stream and POSTs to ntfy.

- Notifies on root `session.execution.succeeded` / `failed` / `interrupted`, plus `permission.asked` and `form.created`; subagent finishes are skipped.
- Dedupe: 30s TTL on `globalThis`, keyed by the event envelope id (the server loads one plugin instance per location).
- Requires the free ntfy iOS app subscribed to the plugin's topic. The topic is the secret and is deliberately NOT in this repo — read it from the plugin file.
- Messages pass through ntfy.sh; use a long random topic. If it leaks, edit the topic in the plugin and resubscribe.
- The phone only notifies while the PC is awake and the OpenCode service is running.
- Duplicate alerts can occur if the official app's own notifications are also on; turn one off.
- Native "always notify" for desktop/CLI sessions needs OpenCode >=2.4.3 plus an updated app. This machine is on 2.2.6 and the widget depends on the v2 API, so do not upgrade casually.
- Verified end-to-end: ntfy.sh accepted and cached "OpenCode finished" pushes on root completions; phone delivery depends on the ntfy app subscription and iOS notification settings. The plugin now dedupes on the event envelope id, not the data payload.

## How to continue

0. Source of truth: https://github.com/oddball07/opencode_notifier — pull before editing, push when done.
1. Start a fresh session in `D:\AI\opencode_widget`.
2. Read `handoff.md` + `README.md`.
3. Run `npm test` and `npm run smoke` first.
4. Use `opencode-widget --demo-finished` for finished/family-× changes.
5. Do not kill the user's OpenCode service or session.
6. Keep tracking-contract changes covered by state/present tests.
7. Restart the running widget after code changes; stop it with tray → Quit.

## Optional future work (project is finished)

- Live-test idle pill drag with no active agents.
- Live-test the needs-input/permission flow.
- Live-test tray/quit.
- Optional `--stop` command.
- Delete or wire up the unused `clearFinished`/`widget:clear-finished` path.
- Optional ESLint and build/packaging setup.
- Optional: hide/disable the volume slider when idle if header space gets tight; add a renderer test harness if slider logic grows.
- Answer forms from the widget (needs a POST/form reply helper and a field UI).

Status: finished on 2026-12-02; the list above is optional ideas, not open work.
