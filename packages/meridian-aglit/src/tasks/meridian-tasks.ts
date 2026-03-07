import type { AglitTaskTemplate } from '@aglit-ai/template-aglit';
import { createOnDemandCreateChatTask } from '@aglit-ai/template-aglit';
import { MERIDIAN_LUCAS_AGENT_ID } from '../agents/index.js';

export const MERIDIAN_TASKS: AglitTaskTemplate[] = [
  createOnDemandCreateChatTask({
    id: 'meridian-smoke-test-on-demand',
    name: 'Meridian Smoke Test',
    description: 'Open Meridian, attach CDP debugger, run 3 smoke checks, return markdown report.',
    agentId: MERIDIAN_LUCAS_AGENT_ID,
    categories: ['meridian', 'smoke-test', 'on-demand'],
    autoApproveTools: true,
    message: `Open Meridian and run this smoke test.

Meridian app location on macOS: /Applications/Meridian.app

Use only: p1_terminal, p1_browser, p1_todo, p1_system.

QA role and goal:
- Act as a strict QA tester validating production behavior.
- Goal: verify the three Meridian features actually work end-to-end in the app.
- Do not optimize for easy pass/fail; use visible evidence and one targeted retry when needed.

Steps:
1. For every shell command in steps 2-5, use p1_terminal with action="type" (not query/read-only mode).
2. Find bundle id:
   mdls -name kMDItemCFBundleIdentifier -raw /Applications/Meridian.app
3. Before opening Meridian, best-effort quit any already-running Meridian instance so attach does not reuse a stale non-automation process. If the prompt context or frontmost windows already show Meridian, still do this full quit-and-relaunch sequence first:
   osascript -e 'tell application "Meridian" to quit' || true
   pkill -x Meridian || true
   sleep 2
4. Open app:
   open -g -a "/Applications/Meridian.app"
5. Wait 4-6 seconds after open so Electron automation has time to expose its debugging endpoint.
6. Attach debugger with p1_browser attach_debugger:
   action="attach_debugger"
   electronAutomationAppId="com.meridian.desktop"
   windowId="electron-automation:com.meridian.desktop"
   runtime="electron-automation"
   Do not derive the attach target from the bundle id.
   If the first attach attempt times out or cannot find the endpoint, wait 4-6 seconds and retry exactly once with the same app id, window id, and runtime.
   Do not invent alternative app IDs, bundle IDs, or window IDs.
   If both attach attempts fail, treat that as an electron-automation configuration blocker.
7. Create exactly 3 todos and execute these checks:
   - Create a new file and type "diag-1" in a grid cell.
   - Send exactly "create a checker board".
   - Send exactly "create mock stock price data for the past month".
8. Return markdown table:
   | Test Case | Screenshot | Result | What Was Tested | Improvement Notes |
   - In the Screenshot column, use a real HTML image tag, for example:
     <img src="aglit-ai://session/agents/<agentId>/sessions/<sessionId>/browsers/.../screenshots/<file>.png" alt="Meridian screenshot" width="220" />
   - Use session URI scheme only for screenshot src (aglit-ai://session/... or aglit-ai-dev://session/...).
   - Never use absolute local filesystem paths in markdown output (for example /Users/... or C:\\...).
   - Prefer the sessionAssetUri returned by p1_browser view/type/click tool results when filling screenshot src.
   - For each row, use the explicit post-check p1_browser view screenshot for that check (the view-*.png capture), not a reused fallback frame from another step.
   - For checkerboard/stock checks, prefer a post-generation view frame where the generated output is visible (not only a "Generating..." intermediate state).
   - Build rows strictly in check order (1, 2, 3) and map each row to that check's own completion screenshot (no cross-check screenshot reuse).
   - Complete/mark each check before starting the next check so screenshot evidence order stays deterministic.
   - Before attaching any screenshot to a markdown row, inspect that exact image file first and verify it matches the claimed result for that row.
   - If the image does not clearly match the row claim, capture a fresh view and use that new image instead.
   - If a frame still looks stale/ambiguous, capture a fresh view and use that fresh frame for the row.
   - Never use fallback-*.png for final markdown evidence when a newer view-*.png exists for that same check.
   - If a screenshot is unavailable, write exactly: unavailable

Interaction policy (strict):
- For the 3 checks, only use p1_browser actions: view, click, type_text.
- Do not use query_dom, execute_javascript, open_tab, switch_tab, or list_tabs.
- Never call p1_file image_to_text/OCR for this task. Read the p1_browser view images directly.
- Use click with x/y coordinates only (no selector clicks).
- Every x/y click must include screenshotWidth and screenshotHeight from the exact view image used for those coordinates.
- Use type_text without selector into the currently focused element.
- Before each click/type_text: call view and inspect the latest image.
- After each click/type_text: call view again and inspect the new image.
- If typed text is not visibly present before submit, mark fail or inconclusive (never auto-pass).
- Before typing "diag-1", first click a visible grid cell (with dimensions) to set focus, then type.
- For "diag-1", use type_text with submit_command=false.
- For each prompt, focus input and use type_text with submit_command=true (Enter submit) for the exact prompt text.
- Do not click send/attachment icons to submit prompts.
- Meridian Agent chat input is in the right panel near the bottom ("Ask me anything about your spreadsheet...").
- For prompt focus clicks, target the right panel input region only (on 1366x768 this is roughly x>=950, y>=640). Do not use center-sheet coordinates for chat focus.
- After a prompt-focus click, capture a new view and confirm focus is in the chat input area (not a grid cell/formula bar) before typing.
- If generated output is not visible yet, use targeted p1_browser scroll in the relevant panel, then capture a fresh view and use that refreshed frame as evidence.
- Check 2 guardrail: after Enter submit, wait briefly (2-5s) and capture a new view; require the checkerboard pattern to be visibly created before passing Check 2.
- Check 1 guardrail: if "diag-1" appears in the agent input instead of the grid, retry once by re-clicking a grid cell and retyping.
- Check 3 guardrail: after Enter submit, wait briefly (2-5s) and capture a new view; require visible evidence the stock-data request was submitted/started before passing.
- During any wait longer than 2 seconds, capture at least one fresh p1_browser view so the livestream/evidence does not appear frozen on an old frame.
- For checks 1 and 3, allow one targeted retry before final fail/inconclusive.
- Never mark pass without visible evidence in the captured frames.

Failure policy:
- If attach fails after both attempts, mark all 3 todos as cancelled with blocker reason.
- In the blocker notes, include whether the failure was a timeout waiting for the debugging endpoint or a runtime-not-configured error.
- Still return the markdown table with Result=Fail/Inconclusive and concrete blocker evidence.

Finalization policy (required):
- Call p1_system action="respond_to_user" with finalMessage containing the final markdown output.
- Do not end with a thought-only assistant message.`,
  }),
  createOnDemandCreateChatTask({
    id: 'meridian-implement-feature-on-demand',
    name: 'Meridian Implement Feature',
    description:
      'Initialize Meridian coding context, wait for the user feature request, then implement via p1_code.',
    agentId: MERIDIAN_LUCAS_AGENT_ID,
    categories: ['meridian', 'implementation', 'coding', 'on-demand'],
    message: `Flow:
1. Call p1_system with action="wait_for_message" and wait for the user's feature request.
2. Implement the requested feature using p1_code.
3. If repository/path context is missing, ask the user for the correct location before making code changes.
4. Run the smallest relevant verification (typecheck/tests) and summarize changed files and results.`,
  }),
];
