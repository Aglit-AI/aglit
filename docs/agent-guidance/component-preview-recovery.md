# Local component preview and recovery

Use the existing desktop Vite process when port 5174 is listening. If no
listener exists, change into `packages/desktop-app` and run
`pnpm exec vite --host 127.0.0.1 --port 5174 --strictPort`; stop that exact foreground process after the
preview check. The strict port prevents silently opening a second renderer.
Open http://127.0.0.1:5174/component-preview.html in a background browser tab;
this standalone entry imports only the previewed components and styles, not
`App` or the remote API startup path. Edit
`packages/desktop-app/src/component-preview/ComponentPreview.tsx` or its
imported components to get Vite Fast Refresh without a whole-app reload.
The local preview is not an authenticated product substitute: validate product
changes separately on https://console.aglit.app/ when that route is healthy.

For an hourly check:

1. Check the active Vite listener and its owner before starting anything:
   `Get-NetTCPConnection -LocalPort 5174 -State Listen` on Windows or
   `lsof -nP -iTCP:5174 -sTCP:LISTEN` on macOS. Reuse the existing process;
   do not kill another task's renderer or start a competing copy.
2. Open the component page in one background tab and verify the title,
   buttons, and a fresh screenshot. Click a pill; edit the isolated component
   while it is selected and check that the text updates while selection stays.
   This distinguishes Fast Refresh from a page reload.
   For task proof, open
   `http://127.0.0.1:5174/component-preview.html?surface=tasks` to fill the
   viewport with the original component. Capture the compact `TaskListPanel`
   rows, then select **Show recurring grid** to capture the original
   `TaskBoardPanel` with its recurring column and task card. Compare the
   imported component blobs against published source before labeling either
   image current. Detailed fixture rows do not prove the live product. Load
   `index.css` before
   `component-preview.css`; the reverse order hides overflow and clips rows.
3. For the full local product, inspect https://console.aglit.app/ separately.
   A `Found. Redirecting to /chats` remote-agent error at `/` is a failed
   proxy redirect, not proof of a dead renderer: inspect `/chats` on that same
   origin. If it opens setup, the UI is running but the requested authenticated
   Tasks journey remains unverified. Do not report a component preview as
   proof of that journey or change another profile's provider setup. Check the
   existing local Public API, desktop renderer, and route owner before any
   owned-service restart.
4. Treat a screenshot reused from a live stream, a null screenshot path, or
   terminal output showing an older command as stale evidence. Record capture
   time and source; retry one targeted fresh read and report the exact blocker
   if it remains stale. Never infer current UI health from yesterday's frame.

The web-app `predev` port check now refuses an occupied 5173/6173 port and
prints its PID instead of terminating it. Reuse the listener or coordinate
with its owner before restarting. On Windows, a check such as
`node packages/web-app/scripts/cleanup-dev-ports.mjs 49117` must exit 1
without changing the packaged runtime listener; an unused port must exit 0.
This check is diagnostic only and does not authorize restarting packaged
services or changing production traffic.

The isolated task fixture renders the real `TaskListPanel` and `TaskBoardPanel`
with cycleless, current-cycle, other-cycle, and hourly-trigger examples. Open
`?surface=page-controls` to render the extracted `TaskProjectHeading` consumed
by `TasksPage`, the exported `NewTaskDialog`, and the presentation view shared
with `TaskTriggerSettingsCard` next to the real `ChatInputPanel`. Click
**Show scheduled composer** to review the one-time date, time, and timezone;
click **Review** on the scheduled-task card to inspect active triggers, next
run, and scheduled message. The fixture supplies task data explicitly;
production still uses `useTaskQueryIdentity` and `useQuery` before rendering
the card. Neither fixture proves authenticated Project chat identity, trigger
delivery, or the live List/Board/Timeline cycle filter. Verify these in the
real product before reporting acceptance.

On the Windows development host, a native Windows Security firewall prompt for
Aglit AI can intercept background browser input. Inspect a fresh full-desktop
capture after an apparently ignored click. Do not grant public/private network
access or use global focus-stealing clicks merely to dismiss the prompt;
report the blocked interaction until the dialog can be resolved through
background-targeted controls or an authorized user action.

Observed Windows checkpoint (2026-09-30): the existing Vite listener on 5174
was owned by PID 23276. A warm request to the standalone HTML returned 200
and 591 bytes in 27 ms; this is not a cold-start measurement. A source edit to
the preview frame at 22:13:53 was visible in the same browser tab by 22:14:05,
with the selected task preview and detailed-row toggle retained. The roughly
12-second bound includes automation latency and is not an isolated Vite HMR
benchmark. Do not restart the shared listener merely to manufacture a cold
start. The inspected full-width image is retained with the task's proof.

The observed failure window begins at 20:20 with the local console root
returning a remote-agent `Found` redirect as an error. The port guard was
changed by 20:28 to report occupied listeners rather than terminate them. A
Windows Security firewall prompt was captured at 21:02 and remained an input
interceptor; its targeted 1×1 window did not safely accept dismissal. The
isolated component path recovered UI iteration without solving the full
console route, another profile's provider setup, or the original twelve-hour
delivery timeline. No historical wait/retry count is established by these
checks; an hourly manager report must read persisted task/run activity rather
than infer that count from this local preview.

On 2026-10-01, the local hosted `console.aglit.app` shell loaded with HTTP 200
but its root stayed empty. An early error listener in `packages/web-app/app.html`
captured `TypeError: _jsxDEV is not a function` while evaluating
`packages/web-app/src/App.tsx`, before `src/main.tsx` ran. The served
`react/jsx-dev-runtime` dependency was optimized from React's production
module, where `jsxDEV` is undefined, although Vite emitted development JSX.
This is a renderer launch/cache mismatch, not proof that the API listener is
down. Development web launchers must set `NODE_ENV=development`; if an already
running renderer has the production-optimized dependency, its owner can stop
only that renderer and use the existing one-time
`AGLIT_VITE_FORCE_OPTIMIZE_DEPS=1` recovery flag on restart. Do not restart
the Public API, alter production routing, or infer success from a 200 response.
Verify the served `jsxDEV` export is a function and the authenticated app
renders in a fresh owned tab before closing this recovery check.
Use the configured public origin (`https://console.aglit.app` by default),
not the Vite listener's loopback URL, for the authenticated journey. A
loopback navigation to `/app.html` can end at `/?login=1` without proving the
public-origin route. Check the optimized dependency response's content type
and actual JavaScript export before classifying `jsxDEV`: Vite can return its
HTML fallback with HTTP 200 for a guessed `/node_modules/.vite/deps/` URL.
The 2026-10-01 loopback check returned `text/html` at that guessed URL, so
its missing `jsxDEV` text is not evidence of the current module state.