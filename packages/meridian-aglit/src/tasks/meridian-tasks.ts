import type { AglitTaskTemplate } from '@aglit-ai/template-aglit';
import { createOnDemandCreateChatTask } from '@aglit-ai/template-aglit';

const WIDGET_OUTPUT_LOCATION_INSTRUCTIONS = `Persist widget data ONLY via p1_widget.

Do not write JSON files directly.

Always:
1. Call p1_widget action=list.
2. Find the target by originalId.
3. Use the returned managed id (not originalId) as widgetId in create/update.
4. Include sessionId on every create/update (for root-agent this is required; use the current chat sessionId).
5. Use action=create when data is missing and action=update when it exists.`;

export const MERIDIAN_TASKS: AglitTaskTemplate[] = [
  createOnDemandCreateChatTask({
    id: 'meridian-smoke-test-on-demand',
    name: 'Meridian Smoke Test + Widget Update',
    description:
      'Run Meridian QA checks (open, send checkerboard request, click+type in a cell) and update the results widget.',
    agentId: 'root-agent',
    categories: ['meridian', 'smoke-test', 'widget', 'on-demand'],
    autoApproveTools: true,
    message: `Run this Meridian QA smoke flow with exactly these 3 checks:
1. Create a new file and type text in a diagonal.
2. Ask the Meridian agent to create a checker board.
3. Ask the Meridian agent to create mock stock price data for the past month.

Execution requirements (strict):
- REQUIRED bootstrap (before any browser attach):
  1) Close existing Meridian instances.
  2) Relaunch Meridian with explicit CDP flags on a fixed port.
  3) Verify CDP endpoint is reachable.
- REQUIRED bootstrap commands (macOS):
  - osascript -e 'tell application "Meridian" to quit' || true
  - pkill -f '/Applications/Meridian.app/Contents/MacOS/Meridian' || true
  - open -g -na "/Applications/Meridian.app" --args --remote-debugging-port=59218 --remote-debugging-address=127.0.0.1
  - curl -sS http://127.0.0.1:59218/json/version
- REQUIRED: use p1_terminal for the bootstrap commands above.
- REQUIRED: execute bootstrap as 4 separate p1_terminal calls (one command per call). Do NOT send multiline terminal input.
- REQUIRED: use p1_terminal action="open" then action="type". Do NOT use p1_terminal action="query".
- REQUIRED: use p1_browser runtime="electron-automation" for all UI control in this task.
- REQUIRED: maintain a todo list in-session via p1_todo:
  1) "Create new file + diagonal text"
  2) "Checker board example"
  3) "Mock stock price data (past month)"
- REQUIRED: call p1_todo action="add" with those 3 items before running checks.
- REQUIRED: after each completed/failed check, call p1_todo action="mark_done" for that todo.
- REQUIRED: call p1_todo action="view" at the end and confirm all 3 are resolved.
- Do NOT call any custom tools in this task.
- Do NOT use p1_desktop in this task.
- Do NOT use p1_avatar in this task.
- Do NOT use p1_browser open_tab for this task.
- Do NOT use p1_file in this task.
- Do NOT run exploratory diagnostics; perform only the required smoke actions.
- Do NOT run broad DOM inventory scripts (for example listing many buttons/inputs). Use concise, targeted actions only.
- Do NOT call p1_system action="get" (invalid). Do NOT call p1_chat action="view" for session lookup.
- Use the current workflow/chat sessionId from context directly for deep links and widget sessionId.
- Keep this fast: max 2 attempts per check, then mark fail and continue.
- Keep Meridian in background when possible; do not intentionally foreground/focus the app.
- Attach to Meridian using:
  - p1_browser action="navigate"
  - runtime="electron-automation"
  - windowId="electron-automation:meridian"
  - electronAutomationAppId="meridian"
- Do NOT call p1_browser action="view" at all in this task.
- For ALL subsequent p1_browser actions, keep:
  - runtime="electron-automation"
  - windowId="electron-automation:meridian"
  - electronAutomationAppId="meridian"
  - Do NOT switch to numeric window IDs returned in tool output.
- After attach, run p1_browser execute_javascript to read title + href and confirm Meridian context.
  - If execute_javascript fails with "Target page, context or browser has been closed", re-run the same attach navigate once and continue.
  - If href/title indicates Google Analytics or non-Meridian context, mark checks as fail and include explicit reason.

Recommended interaction sequence:
1) Run required bootstrap commands with p1_terminal (close existing Meridian, relaunch with CDP port 59218, verify /json/version).
2) p1_browser navigate attach with runtime="electron-automation".
3) Test case 1 (new file + diagonal text):
   - Click one editable grid cell (or a visible sheet cell target).
   - Type "diag-1" with p1_browser type_text.
   - Use execute_javascript to set/verify diagonal values "diag-1", "diag-2", "diag-3" when workbook APIs are available; otherwise mark check 1 fail and continue.
4) Test case 2 (checker board):
   - Ensure chat composer is focused (prefer a short execute_javascript focus helper if needed).
   - Send exact message with p1_browser type_text (no selector): "create a checker board"
   - Verify response includes checkerboard/grid output.
5) Test case 3 (stock data):
   - Ensure chat composer is focused.
   - Send exact message with p1_browser type_text (no selector): "create mock stock price data for the past month"
   - Verify response includes dated stock price rows (table or structured list).
6) Do not spend extra turns; avoid repeated view loops; on failure record fail and continue.
7) If one step fails, continue forward and finish the remaining required steps. Do not restart the full flow from the beginning.

For each check, capture pass/fail plus detailed QA notes.

Build session deep link using the current sessionId:
- Dev: aglit-ai-dev://chats/<sessionId>?agentId=root-agent&mode=voice
- Prod: aglit-ai://chats/<sessionId>?agentId=root-agent&mode=voice

For screenshot proof:
- Reuse the latest screenshot/frame path from the tool result metadata when available (latestFrame/afterFrame/capturePath).
- If no screenshot path is available, write "unavailable" and explain why.

Return a markdown table with these columns:
| Test Case | Session Deep Link | Screenshot | Result | What Was Tested | Improvement Notes |

${WIDGET_OUTPUT_LOCATION_INSTRUCTIONS}

Update this widget via p1_widget (Latest QA Report):
1. call action=list and find item where originalId is "meridian-feature-tests-widget"
2. use that item's id as widgetId in create/update
3. create/update with payload shape:
   {
     "columns": ["Test Case", "Session Deep Link", "Screenshot", "Result", "What Was Tested", "Improvement Notes"],
     "rows": [
       ["Create new file + diagonal text", "<aglit-ai-dev://...>", "<screenshot path or unavailable>", "pass|fail", "<new file + diagonal typing validation details>", "<what should be improved>"],
       ["Checker board example", "<aglit-ai-dev://...>", "<screenshot path or unavailable>", "pass|fail", "<checkerboard validation details>", "<what should be improved>"],
       ["Mock stock price data (past month)", "<aglit-ai-dev://...>", "<screenshot path or unavailable>", "pass|fail", "<stock data validation details>", "<what should be improved>"]
     ]
   }

If Meridian is unavailable, still write widget data with status "error" and payload.reason containing the concrete failure reason.`,
  }),
  createOnDemandCreateChatTask({
    id: 'meridian-implement-feature-on-demand',
    name: 'Meridian Implement Feature',
    description:
      'Initialize Meridian coding context, wait for the user feature request, then implement via p1_code.',
    agentId: 'root-agent',
    categories: ['meridian', 'implementation', 'coding', 'on-demand'],
    message: `You are working in the Meridian repository at:
/Users/allen/Projects/meridian

Flow:
1. Confirm this repo path and verify you can access it.
2. If the path is missing, ask the user for the correct Meridian repo path and then continue once provided.
3. Call p1_system with action="wait_for_message" and wait for the user's feature request.
4. After the user describes the feature, use p1_code to implement it in the Meridian repo.
5. Run the smallest relevant verification (typecheck/tests) and summarize changed files and results.`,
  }),
];
