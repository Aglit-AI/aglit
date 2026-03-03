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

export const AGLIT_TASKS: AglitTaskTemplate[] = [
  createOnDemandCreateChatTask({
    id: 'aglit-designer-on-demand',
    name: 'Aglit Designer Task',
    description:
      'Run a low-risk product design task in root agent context and return concrete design output.',
    agentId: 'root-agent',
    categories: ['aglit', 'design', 'on-demand'],
    message: `Run this product design task:
1. Produce a concrete design direction for the requested feature or flow.
2. Return a concise spec including layout notes, copy direction, and acceptance criteria.
3. List open questions that need human decision before implementation.`,
  }),
  createOnDemandCreateChatTask({
    id: 'aglit-release-canary-on-demand',
    name: 'Aglit Release Canary Validation',
    description:
      'Run the release flow, open the generated canary app, complete Gemini OAuth, and send hello.',
    agentId: 'root-agent',
    categories: ['aglit', 'release', 'canary', 'on-demand'],
    message: `Execute this release canary checklist end-to-end:
1. Run the desktop release/deploy command from the aglit-ai repo.
2. Open the generated canary desktop app build.
3. Complete Gemini OAuth inside the canary app if login is pending.
4. Send a "hello" message using Gemini in the canary app.
5. Return a concise pass/fail report with proof notes for each step.`,
  }),
  {
    id: 'aglit-cloudflare-error-log-breakdown-on-demand',
    runMode: 'scheduled',
    task: {
      name: 'Aglit Cloudflare Error Log Breakdown',
      description:
        'Review Cloudflare error logs from the last 24 hours and return a table-based breakdown.',
      status: 'active',
      categories: ['aglit', 'cloudflare', 'observability', 'scheduled', 'hourly'],
      trigger: [
        {
          type: 'time',
          frequency: 'hourly',
          startDate: '2024-01-01',
          timeOfDay: '00:05',
          timezone: 'UTC',
        },
      ],
      sequence: {
        tool: {
          id: 'task-node-aglit-cloudflare-error-log-breakdown-on-demand',
          type: 'call-tool',
          label: 'Create chat',
          description: 'Launch a scheduled Cloudflare observability run.',
          config: {
            toolId: 'p1_chat',
            arguments: {
              action: 'send_message',
              agent_id: 'root-agent',
              enable_agent_mode: true,
              message: `Open this Cloudflare Workers events page with browser tools in a dedicated tab/window for this task (do not reuse or navigate the user's active tab), then view the data:
https://dash.cloudflare.com/8ccd8a0c0c37fbe50594937c55680004/workers/services/view/aglit-public-api/production/observability/events?filterCombination=%22and%22&calculations=%5B%7B%22operator%22%3A%22count%22%7D%5D&orderBy=%7B%22value%22%3A%22count%22%2C%22limit%22%3A10%2C%22order%22%3A%22desc%22%7D&timeframe=24h&conditions=%7B%7D&conditionCombination=%22and%22&alertTiming=%7B%22interval%22%3A300%2C%22window%22%3A900%2C%22timeBeforeFiring%22%3A600%2C%22timeBeforeResolved%22%3A600%7D&filters=%5B%7B%22key%22%3A%22%24metadata.error%22%2C%22type%22%3A%22string%22%2C%22operation%22%3A%22exists%22%7D%5D

Then return this 24-hour error summary:
1. Total error count in the last 24 hours.
2. A markdown table of top errors/signatures by count.
3. A markdown table of top routes/paths by count.
4. A markdown table of top status codes by count.
5. A markdown table of top colo/datacenter values by count.

Use up to 10 rows per table and include a short summary of the highest-impact issue.

${WIDGET_OUTPUT_LOCATION_INSTRUCTIONS}

Update this widget via p1_widget:
1. call action=list and find item where originalId is "aglit-cloudflare-errors-table-widget"
2. use that item's id as widgetId in create/update
3. create/update with:
   - payload shape:
     {
       "columns": ["Error", "Count", "Route", "Status", "Colo"],
       "rows": [["<error>", <count>, "<route>", "<status>", "<colo>"], ...]
     }
If Cloudflare data is unavailable, still write widget data with status "error" and payload.reason "No data yet" with the concrete source/auth reason.`,
            },
            metadata: {
              taskExecution: {
                openWindowedChat: false,
                autoApproveTools: true,
              },
            },
          },
        },
      },
    },
  },
  {
    id: 'aglit-key-metrics-24h-on-demand',
    runMode: 'scheduled',
    task: {
      name: 'Aglit Key Metrics (24h)',
      description:
        'Collect key product and reliability metrics from the last 24 hours and summarize trends.',
      status: 'active',
      categories: ['aglit', 'analytics', 'metrics', 'scheduled', 'hourly'],
      trigger: [
        {
          type: 'time',
          frequency: 'hourly',
          startDate: '2024-01-01',
          timeOfDay: '00:10',
          timezone: 'UTC',
        },
      ],
      sequence: {
        tool: {
          id: 'task-node-aglit-key-metrics-24h-on-demand',
          type: 'call-tool',
          label: 'Create chat',
          description: 'Launch a scheduled analytics snapshot run.',
          config: {
            toolId: 'p1_chat',
            arguments: {
              action: 'send_message',
              agent_id: 'root-agent',
              enable_agent_mode: true,
              message: `Open the corresponding analytics/observability pages with browser tools in dedicated task tabs/windows (do not reuse or navigate the user's active tab) and gather a 24-hour snapshot.

Datadog hint: this workspace is on US5. Prefer https://app.us5.datadoghq.com for Datadog dashboards/queries.

Metrics to collect:
1. Downloads from Google Analytics (24h hourly points + cumsum).
2. Creates / agents launched (24h hourly points + cumsum).
3. Tools used (24h hourly points + cumsum).
4. Total errors = client_error + provider_error from analytics/observability (24h hourly points + cumsum).
5. Provider errors breakdown by provider.
6. A rough breakdown of what users asked for (top intents/themes).

Return:
- A short executive summary.
- A markdown table with each metric and its value (downloads, creates, tools used, total errors).
- A markdown table for user-request theme breakdown.
- Any caveats/data gaps and what source each metric came from.

${WIDGET_OUTPUT_LOCATION_INSTRUCTIONS}

Use p1_widget action=list first, find each by originalId, and use the returned managed id as widgetId:
1. aglit-cumsum-downloads-24h-widget
   - payload:
     {
       "series": [
         {
           "name": "Total Downloads (Cumsum)",
           "points": [{"x": "<hour label>", "y": <cumulative_downloads_count>}, ...]
         }
       ]
     }
2. aglit-cumsum-creates-24h-widget
   - payload:
     {
       "series": [
         {
           "name": "Total Creates (Cumsum)",
           "points": [{"x": "<hour label>", "y": <cumulative_creates_count>}, ...]
         }
       ]
     }
3. aglit-cumsum-tools-used-24h-widget
   - payload:
     {
       "series": [
         {
           "name": "Total Tools Used (Cumsum)",
           "points": [{"x": "<hour label>", "y": <cumulative_tools_used_count>}, ...]
         }
       ]
     }
4. aglit-total-errors-24h-widget
   - payload:
     {
       "series": [
         {
           "name": "Total Errors (Client + Provider)",
           "points": [{"x": "<hour label>", "y": <cumulative_total_errors_count>}, ...]
         }
       ]
     }
5. aglit-provider-breakdown-widget
   - payload:
     {
       "bars": [{"label":"<provider or error group>","value":<count>}, ...]
     }

If any source is unavailable, DO NOT fabricate values. Still update each widget with status "error" and payload.reason "No data yet" plus the concrete reason.`,
            },
            metadata: {
              taskExecution: {
                openWindowedChat: false,
                autoApproveTools: true,
              },
            },
          },
        },
      },
    },
  },
  createOnDemandCreateChatTask({
    id: 'aglit-marketing-video-on-demand',
    name: 'Aglit Marketing Video Task',
    description: 'Run a low-risk marketing content generation task in root agent context.',
    agentId: 'root-agent',
    categories: ['aglit', 'marketing', 'video', 'on-demand'],
    message: `Run this marketing video task:
1. Draft a short-form launch video concept with script and shot plan.
2. Generate final production-ready prompt copy for the selected style.
3. Return the final deliverable package: concept, script, prompt, and publish checklist.`,
  }),
];
