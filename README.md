# OpenCode Session Widget

A compact, always-on-top Windows overlay for OpenCode. It starts collapsed as a small state pill and expands on hover or keyboard focus to show every visible root session and subagent tracked across projects. It is read-only: it reports phase, tool, steps, elapsed time, tokens, and completion state without sending prompts or controlling sessions.

## Requirements

- Windows
- Node.js 18+ (for installation and the `opencode-widget` command)
- OpenCode 2.x with its background service running

## Setup

```powershell
cd D:\AI\opencode_widget
npm install
npm link
```

Launch from any directory:

```powershell
opencode-widget
```

The widget lives in the notification tray. Tray **Open** (or a left click) pins the panel open and focuses it; **Quit** exits. The close × collapses back to the pill. A second launch also expands the existing widget. The widget is collapsed by default in every state; hovering or focusing expands it, and leaving collapses it unless a notification is auto-open or the panel was pinned.

## Window

The widget is anchored to the top-right of the primary monitor. It is 164px wide when idle or collapsed and 340px wide when expanded, with content height growing up to 420px before the session list scrolls. The expanded header is draggable, transitions are 340ms, and the top-right anchor is remembered across launches. Display changes re-clamp it to the visible work area.

## States

- **Idle** — a 164×38 pill with a dim hollow dot, the OpenCode name, and `idle`. It is a header only.
- **Running** — the pill shows `N running`; active work never auto-expands. Hovering, focusing, clicking the pill, or using tray Open reveals one active session in detail, or rows for every tracked root and subagent. Rows include status icons and labels, monospace agent names, tasks, elapsed time, and a fixed footer with agent/done counts and total tokens.
- **Needs input** — a new pending permission auto-expands the panel with an amber border and gentle glow. It shows the requesting agent, the request text, other running agents without their own request, an **Open session** button, and **Dismiss**. Opening a session starts a new terminal at that directory running `opencode mini --session <id>` against the shared service. Dismiss acknowledges that permission locally; if another permission remains pending, the next alert stays open, and the auto-open is released only when none remain.
- **Finished** — completed work auto-expands once for 6 seconds with a 2px drain bar, then collapses to the finished pill without clearing anything. Hovering or clicking the pill shows the persistent summary, all finished rows, footer, and a **View** button that opens the most recently finished root. New active work resets the notification cycle.

Finished work stays visible until dismissed. Hover a finished root row to reveal a family × that hides that whole inactive family; finished subagent rows have their own × for just that subagent. Active rows and active families never show the ×. Only sessions tracked while running participate.

Offline and connecting states show a compact red/amber pill and a small banner over the last known content when expanded. The service error is available on the banner tooltip.

## Fonts

The UI bundles Inter for interface text and JetBrains Mono for agent names, models, timers, and numbers as local woff2 files under `renderer/fonts/`. Nothing is loaded from the network at runtime.

## Development

```powershell
npm start      # visible widget
npm test       # unit tests for state, monitor, SSE parsing and the view model
npm run smoke  # hidden smoke test, exits 0
```

To test the finished-family hover × without touching real sessions:

```powershell
opencode-widget --demo-finished
```

This opens a second widget using its own profile and no tray. It seeds a fake finished root plus one finished subagent. Hover the fake root row and click its family × to confirm only that fake notification disappears; the real widget and sessions are unaffected. The demo's View session is intentionally not backed by a real OpenCode session.

## Remove

```powershell
npm unlink -g opencode-session-widget
```

The unlink target is the package name `opencode-session-widget`, **not** the bin name `opencode-widget`. After unlinking, optionally delete the project folder.

## Troubleshooting

- The widget says it is offline: check the OpenCode background service with `opencode service status`.
- The project folder moved: run `npm link` again from the new location.
- `opencode-widget` is not found: make sure `%APPDATA%\npm` is on your `PATH`.
- **Open session** does nothing: ensure `opencode` is on your `PATH` and the session directory still exists.

## Limitations

- Requires the local shared OpenCode service.
- Supports one service instance only.
- OpenCode only, using its experimental API.
- No installer or auto-start entry.
