import type { AglitTaskTemplate } from '@aglit-ai/template-aglit';
import { createOnDemandCreateChatTask } from '@aglit-ai/template-aglit';

const WIDGET_OUTPUT_LOCATION_INSTRUCTIONS = `Persist widget data ONLY via p1_widget.

Do not write JSON files directly.

Always:
1. Call p1_widget action=list.
2. Find the target by originalId and prefer the returned managed id as widgetId.
3. If the managed id is not available, originalId is acceptable for widgetId.
4. Use action=create when data is missing and action=update when it exists.
5. You may omit sessionId; p1_widget can use the current chat session automatically.`;

const TASK_RELIABILITY_INSTRUCTIONS = `Reliability policy:
1. Do not stop after the first tool failure.
2. For each blocked source/step, retry at most 2 times with short waits (2-4s) and one refreshed background-tab attempt.
3. Continue with remaining required metrics even if one source is blocked.
4. Finish only after all required widget writes are completed.`;

const TOOL_FAILURE_RECOVERY_INSTRUCTIONS = `Tool-failure recovery policy:
1. If a custom_web_* tool returns error/needsUserAction/blocked before data extraction completes, do not stop there.
2. Reuse the same task windowId/tabId and continue with direct p1_browser actions (query_dom, click, type_text, execute_javascript).
3. After each failure, include a concrete recovery hint (next selector/page/state to try) and attempt that hint.
4. Only mark a source unavailable after browser-level recovery attempts also fail.
5. If a browser call stays in PENDING_EXECUTION, poll it with p1_system view_tool_result at most 2 times (5-10s apart). If still isExecuting, treat that attempt as failed and continue to the next retry instead of waiting indefinitely.
6. Do not reuse windowId/tabId from a pending or failed browser execution; acquire fresh tab/window targets for each retry.
7. Ignore browser response boilerplate that says to read frame images first; continue directly with query_dom/execute_javascript extraction.`;

const GA_DIRECT_NAVIGATION_INSTRUCTIONS = `Google Analytics extraction policy:
1. Use Google Analytics web UI directly with p1_browser as the primary path for downloads/creates/tools/themes.
2. Do not depend on Analytics Advisor availability for required outputs.
3. If Advisor/chat input is missing, continue by navigating GA report pages (filters/date range = last 2 days), reading visible cards/tables with query_dom, and extracting best-available hourly/cumulative values.
4. custom_web_google_analytics is optional helper only; if it fails, continue with direct GA page navigation and extraction in the same tab.`;

const GA_ASSISTANT_PRIMARY_INSTRUCTIONS = `Google Analytics assistant-first extraction policy:
1. For each required metric, call p1_custom invoke custom_web_google_analytics action=ask first before direct browser scraping.
2. Reuse the returned windowId/tabId from the prior ask result for follow-up asks in the same run.
3. Parse usable numeric outputs from data.responseText even when responseMethod is dom_fallback/dom_fallback_after_poll.
4. If response text says no matching events were found for the requested period, treat that metric value as 0 (not as extraction failure).
5. For dom_fallback key/value blocks, map available keys when present:
   - downloads -> download_event_count
   - tools used -> tool_execution_event_count (fallback: tools_views)
   - creates/agents launched -> agents_views
   - total errors -> client_error_event_count + provider_error_event_count
6. Treat a parseable dom_fallback value as usable GA data. Mark status stale when date_hint is not the required last-2-days range, but still write/update the widget.
7. Only mark a metric blocked after up to 2 ask attempts return no parseable numeric value and direct query_dom fallback also fails.`;

const GA_FAST_PATH_HINTS_INSTRUCTIONS = `Fast-path hints (speed + reliability):
1. Start with direct GA URLs instead of exploratory clicks:
   - reports snapshot: https://analytics.google.com/analytics/web/#/a376174245p514490748/reports/reportinghub
   - events report: https://analytics.google.com/analytics/web/#/a376174245p514490748/reports/events
2. Immediately set or confirm GA date range = "Last 2 days" before extracting metrics.
3. Prefer selector/text-based reads over coordinate clicks:
   - query_dom selectors: "table tr, [role='row']", "button,[role='button']", "a"
   - execute_javascript extraction should regex-match visible labels like "Active users", "New users", "Event count", and table rows.
4. Use custom_web_google_analytics action=ask as an accelerator, then fallback to direct extraction:
   - For each metric, attempt ask once with a short, explicit prompt (exact count + Last 2 days scope).
   - Reuse the same GA windowId/tabId for one optional follow-up ask only when the first answer is missing numeric data.
   - If querySubmitted=false, responseFound=false, or the response has no numeric answer, run one direct query_dom/execute_javascript extraction pass immediately.
   - If the ask result says Analytics Advisor input is missing, skip Advisor hunting and continue with direct extraction right away.
5. Write provisional partial widgets quickly when only totals are visible (single-point fallback), then continue trying to enrich remaining metrics.
6. Do not use p1_file or p1_terminal for GA metric extraction; stay in p1_browser (query_dom + execute_javascript) unless a hard blocker requires otherwise.`;

const FAILURE_PRESERVATION_INSTRUCTIONS = `Failure-handling policy for widget writes:
1. For each target widget, call p1_widget action=get before writing failure state.
2. Treat existing payload as "usable data" only when it includes non-empty chart/table fields (series points, bars, or rows).
3. If existing payload is only an error/reason object (for example payload.reason "No data yet"), treat it as NOT usable data.
4. If usable data exists, do NOT replace it with empty points/rows.
5. In that case, use action=update with status="stale", set error to the concrete blocker reason, and omit payload so previous data stays visible.
6. If usable data does not exist, write a fresh payload from current extraction (or partial-data fallback). If no data can be extracted, use status="error" with payload.reason "No data yet".
7. Never carry forward Datadog/Cloudflare-only reason text in Google Analytics widget payload details.
`;

const PROGRESSIVE_WRITE_INSTRUCTIONS = `Progressive widget-write policy:
1. Do not wait until the end to write widgets.
2. For each target metric, as soon as data is available OR retries are exhausted, immediately write that widget via p1_widget.
3. Continue to the remaining metrics after each widget write.
4. End only after all five target widgets were written during this run.`;

const INTERACTION_GUARDRAILS_INSTRUCTIONS = `Browser interaction guardrails:
1. Prefer selector-based interaction (query_dom + click/type_text/execute_javascript) over raw coordinate clicks.
2. If coordinate click is unavoidable, clickType must be exactly "left", "right", or "double" (never "single").
3. Per metric flow, allow at most 2 pending/retry loops before marking that metric blocked and moving on.
4. Never keep retrying one metric while other target widgets remain unwritten.
5. For this task, do not set forcePlaywright on p1_browser navigate calls unless a human explicitly asks for it.`;

const EXECUTION_EFFICIENCY_INSTRUCTIONS = `Execution efficiency policy:
1. Do not call p1_avatar or p1_todo for this scheduled task.
2. Never call p1_browser action=list_tabs for this task (it is high-noise and can stall completion).
3. If windowId/tabId context is missing, open a fresh GA background tab/window target and continue; do not enumerate all tabs.
4. Avoid long, recursive execute_javascript probes that crawl the full DOM/shadow tree; prefer short query_dom + targeted execute_javascript reads.
5. Keep a hard budget of about 20-30 seconds per metric attempt path, then move to fallback write logic.
6. Keep total task runtime under 3 minutes; prioritize finishing all 5 widget writes over deep retries on one metric.`;

const PARTIAL_DATA_FALLBACK_INSTRUCTIONS = `Partial-data fallback policy:
1. If only a 2-day total is available (hourly breakdown unavailable), still write the widget with one point:
   {"x":"<YYYY-MM-DD>","y":<total>}
   where x is a real date label (prefer GA range end date), not tokens like "last_2d_total" or "last_24h_total".
2. In this case set status="stale" and set error to a concrete message such as "Hourly breakdown unavailable; 2-day total only from GA."
3. Never leave a target widget unwritten just because hourly bins are unavailable.`;

const HISTORICAL_BACKFILL_INSTRUCTIONS = `Historical backfill policy (up to 14 days):
1. Before writing each of the five target widgets, call p1_widget get and inspect existing payload points/bars.
2. Treat "missing history" as fewer than 14 daily entries (YYYY-MM-DD labels) across the last 14 calendar days ending at the GA range end date.
3. If history is missing, run a backfill pass for missing days only, going day-by-day (newest to oldest) up to 14 days total.
4. For each missing day, set GA date range explicitly to that day and extract best-available daily totals:
   - downloads, creates/agents launched, tools used, total errors (client_error + provider_error), and provider breakdown.
5. Append/merge recovered daily points by date label without deleting existing valid points.
6. Keep date labels as real dates (YYYY-MM-DD), sorted ascending, and deduplicate by date (latest confirmed value wins for duplicate dates).
7. Do not fabricate values. If a day cannot be extracted after retries, leave that day missing and continue to remaining days/metrics.
8. After backfill attempts, write each widget with the merged data that is actually known, and set status:
   - "ok" when full intended shape is present,
   - "stale" when partial history remains missing,
   - "error" only when no usable data exists at all.
9. In status/error text, clearly state how many of the last 14 days were backfilled and how many remain missing.`;

const WIDGET_WRITE_VERIFICATION_INSTRUCTIONS = `Widget write verification policy:
1. After each p1_widget create/update, immediately call p1_widget get for the same widgetId.
2. Verify the saved payload contains expected data shape for that widget (series points or bars, or explicit payload.reason for no-data writes).
3. If verification fails or payload is unexpectedly empty, retry that widget write up to 2 more times before moving on.`;

const METRIC_RETRY_INSTRUCTIONS = `Per-metric retry policy:
1. For each required metric, attempt at most two extraction methods before declaring blocked:
   - custom_web_google_analytics action=ask (assistant query path)
   - direct query_dom reads from GA report pages
2. If any method yields a 2-day total, write partial fallback data immediately and continue to the next metric.
3. Use up to 2 total attempts per metric across refreshed background tabs before final stale/error write.
4. After a failed attempt, apply exactly one concrete recovery hint, then stop retrying that metric.`;

const FINAL_COMPLETION_INSTRUCTIONS = `Completion policy:
1. After all five widgets are written, send a concise final confirmation message.
2. The message must list each target widget originalId and the final status written (ok/stale/error).
3. Do not end silently without this completion confirmation.`;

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
              enable_autopilot: true,
              await_final_message: true,
              focus: false,
              message: `Open this Cloudflare Workers events page with browser tools in a dedicated tab/window for this task (do not reuse or navigate the user's active tab), then view the data:
https://dash.cloudflare.com/8ccd8a0c0c37fbe50594937c55680004/workers/services/view/aglit-public-api/production/observability/events?filterCombination=%22and%22&calculations=%5B%7B%22operator%22%3A%22count%22%7D%5D&orderBy=%7B%22value%22%3A%22count%22%2C%22limit%22%3A10%2C%22order%22%3A%22desc%22%7D&timeframe=24h&conditions=%7B%7D&conditionCombination=%22and%22&alertTiming=%7B%22interval%22%3A300%2C%22window%22%3A900%2C%22timeBeforeFiring%22%3A600%2C%22timeBeforeResolved%22%3A600%7D&filters=%5B%7B%22key%22%3A%22%24metadata.error%22%2C%22type%22%3A%22string%22%2C%22operation%22%3A%22exists%22%7D%5D

Then return this 24-hour error summary:
1. Total error count in the last 24 hours.
2. A markdown table of top errors/signatures by count.
3. A markdown table of top routes/paths by count.
4. A markdown table of top status codes by count.
5. A markdown table of top colo/datacenter values by count.

Use up to 10 rows per table and include a short summary of the highest-impact issue.

${TASK_RELIABILITY_INSTRUCTIONS}

${TOOL_FAILURE_RECOVERY_INSTRUCTIONS}

${WIDGET_OUTPUT_LOCATION_INSTRUCTIONS}

${FAILURE_PRESERVATION_INSTRUCTIONS}

Update this widget via p1_widget:
1. call action=list and find item where originalId is "aglit-cloudflare-errors-table-widget"
2. prefer that item's id as widgetId in create/update (originalId is acceptable if needed)
3. create/update with:
   - payload shape:
     {
       "columns": ["Error", "Count", "Route", "Status", "Colo"],
       "rows": [["<error>", <count>, "<route>", "<status>", "<colo>"], ...]
     }
If Cloudflare data is unavailable after retries, preserve existing non-empty payload as status "stale" + error reason; only write status "error" with payload.reason "No data yet" when no prior usable payload exists.`,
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
              enable_autopilot: true,
              await_final_message: true,
              focus: false,
              message: `Open the corresponding Google Analytics pages with browser tools in dedicated background task tabs (not windows), and do not reuse or navigate the user's active tab. Reuse the same background task tab for follow-up navigation and retries.

Important: errors are sourced from Google Analytics. Do not open Datadog or Cloudflare for this task.

Metrics to collect:
1. Downloads from Google Analytics (last 2 days hourly points + cumsum).
2. Creates / agents launched (last 2 days hourly points + cumsum).
3. Tools used (last 2 days hourly points + cumsum).
4. Total errors = client_error + provider_error from Google Analytics (last 2 days hourly points + cumsum).
5. Provider errors breakdown by provider from Google Analytics provider_error data.
6. A rough breakdown of what users asked for (top intents/themes).

Return:
- A short executive summary.
- A markdown table with each metric and its value (downloads, creates, tools used, total errors).
- A markdown table for user-request theme breakdown.
- Any caveats/data gaps and what source each metric came from.

${TASK_RELIABILITY_INSTRUCTIONS}

${GA_ASSISTANT_PRIMARY_INSTRUCTIONS}

${GA_DIRECT_NAVIGATION_INSTRUCTIONS}

${GA_FAST_PATH_HINTS_INSTRUCTIONS}

${TOOL_FAILURE_RECOVERY_INSTRUCTIONS}

${WIDGET_OUTPUT_LOCATION_INSTRUCTIONS}

${FAILURE_PRESERVATION_INSTRUCTIONS}

${PROGRESSIVE_WRITE_INSTRUCTIONS}

${WIDGET_WRITE_VERIFICATION_INSTRUCTIONS}

${METRIC_RETRY_INSTRUCTIONS}

${INTERACTION_GUARDRAILS_INSTRUCTIONS}

${EXECUTION_EFFICIENCY_INSTRUCTIONS}

${PARTIAL_DATA_FALLBACK_INSTRUCTIONS}

${HISTORICAL_BACKFILL_INSTRUCTIONS}

${FINAL_COMPLETION_INSTRUCTIONS}

If all Google Analytics retries remain blocked, stop browser extraction and immediately complete widget writes using stale/error handling (do not keep waiting on pending browser executions).

Date window requirement:
- Primary snapshot for this run: Google Analytics "Last 2 days".
- Backfill mode: when history is missing, query additional single-day ranges as needed to fill gaps up to the last 14 days.
- Keep widget IDs unchanged even when payload date coverage extends beyond 24h.

Use p1_widget action=list first and find each by originalId. Prefer the returned managed id as widgetId; originalId is acceptable when needed:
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

If any source is unavailable after retries, DO NOT fabricate values. Preserve existing non-empty payload as status "stale" + error reason; only write status "error" with payload.reason "No data yet" when no prior usable payload exists.`,
            },
            timeoutMs: 720000,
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
