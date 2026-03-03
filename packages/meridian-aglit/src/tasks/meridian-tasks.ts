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

Fast execution rules (strict):
- Use only p1_terminal, p1_browser, p1_todo, p1_widget.
- Do NOT use p1_desktop, p1_avatar, p1_file, p1_custom, p1_browser open_tab, or p1_browser view.
- Do NOT run exploratory diagnostics/DOM inventories.
- Single attempt per step; retry once only if the tool call errors.
- If a step fails, record fail and continue; do not restart the whole flow.
- Keep Meridian in background when possible; do not intentionally foreground/focus it.

Required bootstrap (before browser attach):
1) Open one terminal with p1_terminal action="open".
2) Run these commands with 4 separate p1_terminal action="type" calls, in order:
   - osascript -e 'tell application "Meridian" to quit' || true
   - pkill -f '/Applications/Meridian.app/Contents/MacOS/Meridian' || true
   - open -g -na "/Applications/Meridian.app" --args --remote-debugging-port=59218 --remote-debugging-address=127.0.0.1
   - sleep 1 && curl -sS http://127.0.0.1:59218/json/version
3) If command #4 fails, run command #4 exactly one more time after 2 seconds.

CDP attach requirements:
- Attach with p1_browser action="navigate" using:
  - runtime="electron-automation"
  - windowId="electron-automation:meridian"
  - electronAutomationAppId="meridian"
- Keep these exact runtime/window/app fields on all later p1_browser calls.
- Do not switch to numeric window IDs from tool output.
- Run one short execute_javascript check for { title, href }.
- If href/title shows Google Analytics or a non-Meridian context, mark all checks fail with that reason.

Todo requirements:
- Add exactly these todos via p1_todo action="add" before checks:
  1) "Create new file + diagonal text"
  2) "Checker board example"
  3) "Mock stock price data (past month)"
- After each check (pass or fail), mark its todo done.
- Call p1_todo action="view" once at the end.

Run the 3 checks quickly:
1) Click one editable grid cell, then p1_browser type_text "diag-1".
2) Send exact p1_browser type_text (submit_command=true): "create a checker board"
3) Send exact p1_browser type_text (submit_command=true): "create mock stock price data for the past month"

Pass/fail criteria:
- Check 1 PASS = click succeeded and type_text sent "diag-1" without tool error.
- Check 2 PASS = exact checker board message sent without tool error.
- Check 3 PASS = exact stock data message sent without tool error.
- Response-content verification is optional notes only and must not change PASS to FAIL.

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
