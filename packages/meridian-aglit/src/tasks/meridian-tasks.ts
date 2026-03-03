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
      'Run 3 simple Meridian app checks (open, send message, click+type in a cell) and update the results widget.',
    agentId: 'root-agent',
    categories: ['meridian', 'smoke-test', 'widget', 'on-demand'],
    autoApproveTools: true,
    message: `Run this Meridian smoke test flow with exactly these 3 checks:
1. Open Meridian app.
2. Send a simple message in Meridian chat.
3. Click a Meridian table/spreadsheet cell and type text into it.

Use custom_meridian_app for these actions when possible:
- open
- send_message
- click
- type

For each check, capture pass/fail and short evidence.

Return a markdown table with these columns:
| Feature/Test | Action | Result | Evidence |

${WIDGET_OUTPUT_LOCATION_INSTRUCTIONS}

Update this widget via p1_widget:
1. call action=list and find item where originalId is "meridian-feature-tests-widget"
2. use that item's id as widgetId in create/update
3. create/update with payload shape:
   {
     "columns": ["Feature/Test", "Action", "Result", "Evidence"],
     "rows": [
       ["Open Meridian", "custom_meridian_app open", "pass|fail", "<short evidence>"],
       ["Send message", "custom_meridian_app send_message", "pass|fail", "<short evidence>"],
       ["Click cell + type", "custom_meridian_app click + type", "pass|fail", "<short evidence>"]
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
