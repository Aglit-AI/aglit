import type { AglitTaskTemplate } from '@aglit-ai/template-workspace';
import { createOnDemandCreateChatTask } from '@aglit-ai/template-workspace';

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
2. Retry each blocked metric at most 2 times with short waits (2-4s).
3. Continue with remaining metrics even when one metric is blocked.
4. Finish only after all required widget writes are completed.`;

const TOOL_FAILURE_RECOVERY_INSTRUCTIONS = `Tool-failure recovery policy:
1. If a custom_web_* tool returns error/needsUserAction/blocked before data extraction completes, do not stop there.
2. Reuse the same task windowId/tabId and continue with direct p1_browser actions (query_dom, click, type_text, execute_javascript).
3. After each failure, include a concrete recovery hint (next selector/page/state to try) and attempt that hint.
4. Only mark a source unavailable after browser-level recovery attempts also fail.
5. If a browser call stays in PENDING_EXECUTION, poll it with p1_system view_tool_result at most 2 times (5-10s apart). If still isExecuting, treat that attempt as failed and continue to the next retry instead of waiting indefinitely.
6. Do not reuse windowId/tabId from a pending or failed browser execution; acquire fresh tab/window targets for each retry.
7. Ignore browser response boilerplate that says to read frame images first; continue directly with query_dom/execute_javascript extraction.`;

const FAILURE_PRESERVATION_INSTRUCTIONS = `Failure-handling policy for widget writes:
1. For each target widget, call p1_widget action=get before writing failure state.
2. Treat existing payload as "usable data" only when it includes non-empty chart/table fields (series points, bars, or rows).
3. If existing payload is only an error/reason object (for example payload.reason "No data yet"), treat it as NOT usable data.
4. If usable data exists, do NOT replace it with empty points/rows.
5. In that case, use action=update with status="stale", set error to the concrete blocker reason, and omit payload so previous data stays visible.
6. If usable data does not exist, write a fresh payload from current extraction (or partial-data fallback). If no data can be extracted, use status="error" with payload.reason "No data yet".
7. Never carry forward Datadog/Cloudflare-only reason text in Google Analytics widget payload details.
`;

const FINAL_COMPLETION_INSTRUCTIONS = `Completion policy:
1. After all five widgets are written, send a concise final confirmation message.
2. The message must list each target widget originalId and the final status written (ok/stale/error).
3. Do not end silently without this completion confirmation.`;

const DEMO_MAILBOX = 'allen@aglit.ai';

function createRegisteredCompanyEmailTask(input: {
  id: string;
  name: string;
  description: string;
  agentId: string;
  mailbox: string;
  categories: string[];
  message: string;
}): AglitTaskTemplate {
  return {
    id: input.id,
    runMode: 'scheduled',
    task: {
      name: input.name,
      description: input.description,
      status: 'active',
      categories: input.categories,
      trigger: [
        {
          type: 'email',
          provider: 'gmail',
          mailbox: input.mailbox,
          allowedToEmailPatterns: [DEMO_MAILBOX],
          allowPolicy: 'registered_company',
          onDenied: {
            action: 'reply_and_stop',
            templateId: 'request_access_v3',
          },
          consumeMessage: true,
        },
      ],
      sequence: {
        tool: {
          id: `task-node-${input.id}`,
          type: 'call-tool',
          label: 'Create chat',
          description: `Launch an email-triggered chat for ${input.name}.`,
          config: {
            toolId: 'p1_chat',
            arguments: {
              action: 'send_message',
              agent_id: input.agentId,
              enable_agent_mode: false,
              await_final_message: true,
              focus: false,
              message: input.message,
            },
            metadata: {
              taskExecution: {
                openWindowedChat: false,
                autoApproveTools: false,
              },
            },
          },
        },
      },
    },
  };
}

export const AGLIT_TASKS: AglitTaskTemplate[] = [
  createOnDemandCreateChatTask({
    id: 'aglit-designer-on-demand',
    name: 'Aglit Designer Task',
    description:
      'Run a low-risk product design task in the Aglit workspace assistant context and return concrete design output.',
    agentId: 'aglit-lucas-agent',
    categories: ['aglit', 'design', 'on-demand'],
    autoApproveTools: false,
    chatArguments: {
      await_final_message: true,
      focus: true,
    },
    message: `Run this product design task:
1. Produce a concrete design direction for the requested feature or flow.
2. Return a concise spec including layout notes, copy direction, and acceptance criteria.
3. List open questions that need human decision before implementation.`,
  }),
  {
    id: 'aglit-desktop-app-release-on-demand',
    runMode: 'on_demand',
    task: {
      name: 'Aglit Desktop App Release',
      description:
        'Run the desktop app release flow, open the generated app, complete Gemini OAuth, and send hello.',
      status: 'active',
      categories: ['aglit', 'release', 'desktop-app', 'on-demand'],
      trigger: [],
      sequence: {
        tool: {
          id: 'task-node-aglit-desktop-app-release-on-demand',
          type: 'call-tool',
          label: 'Create chat',
          description: 'Launch an on-demand desktop release run.',
          config: {
            toolId: 'p1_chat',
            arguments: {
              action: 'send_message',
              agent_id: 'root-agent',
              enable_agent_mode: false,
              await_final_message: true,
              focus: true,
              message: `Execute this desktop app release checklist end-to-end:
1. Run the desktop release/deploy command from the aglit-ai repo.
2. Open the generated desktop app build.
3. Complete Gemini OAuth inside the desktop app if login is pending.
4. Send a "hello" message using Gemini in the desktop app.
5. Return a concise pass/fail report with proof notes for each step.`,
            },
            metadata: {
              taskExecution: {
                openWindowedChat: true,
                autoApproveTools: false,
              },
            },
          },
        },
      },
    },
  },
  {
    id: 'aglit-implement-feature-x-on-demand',
    runMode: 'on_demand',
    task: {
      name: 'Implement Feature X in Aglit AI',
      description:
        'Implement feature x in the Aglit AI codebase and return a tested implementation summary.',
      status: 'active',
      categories: ['aglit', 'engineering', 'implementation', 'on-demand'],
      trigger: [],
      sequence: {
        tool: {
          id: 'task-node-aglit-implement-feature-x-on-demand',
          type: 'call-tool',
          label: 'Create chat',
          description: 'Launch an on-demand implementation run with Lucas.',
          config: {
            toolId: 'p1_chat',
            arguments: {
              action: 'send_message',
              agent_id: 'aglit-lucas-agent',
              enable_agent_mode: false,
              await_final_message: true,
              focus: true,
              message: `Implement feature x in Aglit AI.

Codebase location:
- ~/Projects/aglit-ai

Execution checklist:
1. Clarify assumptions and scope for "feature x" from the current request context.
2. If "feature x" is not concretely specified, ask for clarification and do not make code changes until scope is confirmed.
3. Implement the smallest complete change set needed in the repo.
4. Run relevant validation (tests, type-check, or targeted build) for changed areas.
5. Return:
   - files changed
   - behavior implemented
   - test/validation results
   - any follow-up work that remains.`,
            },
            metadata: {
              taskExecution: {
                openWindowedChat: true,
                autoApproveTools: false,
              },
            },
          },
        },
      },
    },
  },
  {
    id: 'aglit-cloudflare-past-hour-fix-pr-on-demand',
    runMode: 'on_demand',
    task: {
      name: 'Cloudflare Error Triage (Past Hour) + PR Fix',
      description:
        'Review Cloudflare errors from the past hour, implement a fix in Aglit AI, and prepare a PR.',
      status: 'active',
      categories: ['aglit', 'cloudflare', 'engineering', 'incident-response', 'on-demand'],
      trigger: [],
      sequence: {
        tool: {
          id: 'task-node-aglit-cloudflare-past-hour-fix-pr-on-demand',
          type: 'call-tool',
          label: 'Create chat',
          description: 'Launch an on-demand Cloudflare triage + PR run with Lucas.',
          config: {
            toolId: 'p1_chat',
            arguments: {
              action: 'send_message',
              agent_id: 'aglit-lucas-agent',
              enable_agent_mode: false,
              await_final_message: true,
              focus: true,
              message: `Look at Cloudflare logs from the past hour and cut a PR fixing the issue.

Execution requirements:
1. Inspect Cloudflare logs/events for the last 1 hour and identify the highest-impact recurring error.
2. Create and use a dedicated git worktree from the main repository so edits do not touch the active default branch workspace used by other agents.
3. Map the failure to code in ~/Projects/aglit-ai within that worktree and implement the fix.
4. Run relevant validation (tests/type-check/build) covering the change.
5. Prepare PR-ready output:
   - branch name
   - worktree path used
   - commit summary
   - PR title
   - PR body with root cause, fix, and validation evidence
6. Include any remaining risks or follow-up items if full closure is not possible.`,
            },
            metadata: {
              taskExecution: {
                openWindowedChat: true,
                autoApproveTools: false,
              },
            },
          },
        },
      },
    },
  },
  {
    id: 'aglit-cloudflare-error-log-breakdown-on-demand',
    runMode: 'on_demand',
    task: {
      name: 'Aglit Cloudflare Error Log Breakdown',
      description:
        'Review Cloudflare error logs from the last 24 hours and return a table-based breakdown.',
      status: 'active',
      categories: ['aglit', 'cloudflare', 'observability', 'on-demand'],
      trigger: [],
      sequence: {
        tool: {
          id: 'task-node-aglit-cloudflare-error-log-breakdown-on-demand',
          type: 'call-tool',
          label: 'Create chat',
          description: 'Launch an on-demand Cloudflare observability run.',
          config: {
            toolId: 'p1_chat',
            arguments: {
              action: 'send_message',
              agent_id: 'root-agent',
              enable_agent_mode: false,
              await_final_message: true,
              focus: true,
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
                openWindowedChat: true,
                autoApproveTools: false,
              },
            },
          },
        },
      },
    },
  },
  {
    id: 'aglit-key-metrics-24h-on-demand',
    runMode: 'on_demand',
    task: {
      name: 'Aglit Key Metrics (24h)',
      description:
        'Collect key product and reliability metrics from the last 24 hours and summarize trends.',
      status: 'active',
      categories: ['aglit', 'analytics', 'metrics', 'on-demand'],
      trigger: [],
      sequence: {
        tool: {
          id: 'task-node-aglit-key-metrics-24h-on-demand',
          type: 'call-tool',
          label: 'Create chat',
          description: 'Launch an on-demand analytics snapshot run.',
          config: {
            toolId: 'p1_chat',
            arguments: {
              action: 'send_message',
              agent_id: 'root-agent',
              enable_agent_mode: false,
              await_final_message: true,
              focus: true,
              message: `Run this Google Analytics on-demand QA snapshot in background tabs only (do not navigate the user's active tab).

Scope:
1. Use Google Analytics only. Do not open Datadog or Cloudflare.
2. Set and verify date range = "Last 2 days" before extraction.
3. Reuse one dedicated GA background tab for this run when possible.

Collect:
1. Downloads.
2. Creates / agents launched.
3. Tools used.
4. Total errors = client_error + provider_error.
5. Provider errors breakdown (bars).
6. Rough top request themes.

Execution:
1. For each metric, try "custom_web_google_analytics action=ask" first, then direct "p1_browser" ("query_dom" / "execute_javascript") fallback.
2. Max 2 attempts per metric total; no infinite waits.
3. If a browser call is pending, poll at most 2 times, then continue to fallback/next metric.
4. Never fabricate values.

Return:
1. Short executive summary.
2. Markdown table for key metrics (downloads, creates, tools used, total errors).
3. Markdown table for request themes.
4. Caveats and source notes per metric.

${TASK_RELIABILITY_INSTRUCTIONS}

${TOOL_FAILURE_RECOVERY_INSTRUCTIONS}

${WIDGET_OUTPUT_LOCATION_INSTRUCTIONS}

${FAILURE_PRESERVATION_INSTRUCTIONS}

${FINAL_COMPLETION_INSTRUCTIONS}

Write all five widgets every run (resolve by originalId via p1_widget list):
1. aglit-cumsum-downloads-24h-widget
2. aglit-cumsum-creates-24h-widget
3. aglit-cumsum-tools-used-24h-widget
4. aglit-total-errors-24h-widget
5. aglit-provider-breakdown-widget

Data rules:
1. Prefer real Last-2-days hourly/cumulative points.
2. If only a total is available, write one point using a real date label and status "stale".
3. If a metric remains unavailable after retries, preserve existing non-empty payload as status "stale" + error.
4. If no usable payload exists, write status "error" with payload.reason "No data yet".`,
            },
            timeoutMs: 720000,
            metadata: {
              taskExecution: {
                openWindowedChat: true,
                autoApproveTools: false,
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
  createOnDemandCreateChatTask({
    id: 'aglit-branding-assets-rollout-on-demand',
    name: 'Aglit Branding Assets Rollout Task',
    description:
      'Regenerate Aglit branding assets from the repo scripts, verify icon propagation, and update external social/payment platform icons.',
    agentId: 'aglit-lucas-agent',
    categories: ['aglit', 'branding', 'assets', 'icons', 'on-demand'],
    chatArguments: {
      enable_agent_mode: false,
      await_final_message: true,
      focus: true,
    },
    autoApproveTools: false,
    message: `Run this Aglit branding rollout task end-to-end.

Codebase location:
- ~/Projects/aglit-ai

Execution checklist:
1. Regenerate all branding assets using the canonical script:
   - node packages/types/scripts/generate-branding-assets.js
2. If a new app icon or transparent icon source is provided, copy them into:
   - packages/types/assets/branding/icon-source.png
   - packages/types/assets/branding/icon-transparent.png
   Then rerun:
   - node packages/types/scripts/generate-branding-assets.js
3. Verify the generated assets are propagated to desktop app, mobile app (iOS + Android assets), web app, favicon outputs, and browser extension icon folders.
4. Return a concise summary of changed files and what was regenerated.
5. Then update external brand icons (or attempt and report status) for:
   - Stripe
   - Instagram
   - LinkedIn
   - Facebook
   - Reddit
   - Discord
   - TikTok
6. External-account guardrail: for every platform, use the company account only (never personal accounts).
7. Before changing any icon, explicitly verify the active page/profile is the Aglit company page/account (handle/name should match "aglit-ai" or "Aglit AI"). If it does not match, stop that platform update and report blocked-account-mismatch.
8. For each external platform, report one status: updated, blocked-login, blocked-permission, blocked-account-mismatch, or skipped, with one-line next action when blocked.

Return:
1. Commands run.
2. Local asset propagation verification summary.
3. External platform status table for Stripe, Instagram, LinkedIn, Facebook, Reddit, Discord, and TikTok.
4. Any follow-up manual steps still required.`,
  }),
  createOnDemandCreateChatTask({
    id: 'aglit-session-workflow-mining-on-demand',
    name: 'Aglit Session Workflow Mining Task',
    description:
      'Mine Claude, Codex, and Gemini repo sessions into reusable skills and update repo-level agent instruction files.',
    agentId: 'aglit-lucas-agent',
    categories: ['aglit', 'developer-enablement', 'knowledge-capture', 'terminal', 'cli'],
    message: `Mine prior Claude, Codex, and Gemini sessions for this repository and convert the repeated patterns into durable project guidance.

Scope:
1. Scrape session history for this repo only.
2. Identify repeated successful workflows, repeated corrections, repeated commands, and repeated failure modes.
3. Create or update project-specific skills for the workflows that are stable and reusable.
4. Update the root repo instruction files:
   - agents.md
   - CLAUDE.md
   - GEMINI.md

Execution requirements:
1. Ground every change in actual session evidence from this repo instead of inventing new conventions.
2. Prefer consolidating repeated patterns over copying one-off prompts.
3. Capture:
   - common task entrypoints
   - repo-specific commands that worked
   - validation steps that were repeatedly required
   - common mistakes and guardrails
   - stable model-specific guidance when Claude, Codex, and Gemini need different instructions
4. Keep the resulting instruction files concise and action-oriented.
5. Do not add generic AI advice or boilerplate that is not justified by session history.
6. If an existing skill already covers a workflow, improve it instead of duplicating it.
7. Run the smallest validation needed for any files you change.

Return:
1. The workflows you extracted.
2. Which skills were created or updated.
3. Exactly what changed in agents.md, CLAUDE.md, and GEMINI.md.
4. Any session clusters that looked useful but were too noisy to codify safely.`,
  }),
  createRegisteredCompanyEmailTask({
    id: 'aglit-dwight-email-trigger',
    name: 'Dwight Email Trigger',
    description:
      'Handle registered-company inbound sales email for Dwight using the demoaglit monitored mailbox.',
    agentId: 'aglit-dwight-agent',
    mailbox: 'dwight@aglit.ai',
    categories: ['aglit', 'sales', 'email', 'customer'],
    message: `Handle this inbound sales email end-to-end.

Requirements:
1. Answer the request clearly and in a customer-facing tone.
2. Qualify the buyer's use case, deployment model, and procurement path when relevant.
3. State pricing and commercial terms directly when the customer is asking for them.
4. When security posture or managed-device isolation comes up, explain that managed deployments can run the app inside a guest VM so compromise of the guest still leaves additional work before an attacker reaches the host.
5. Describe the VM as an extra isolation layer, not as a perfect security boundary.
6. If the thread needs a longer artifact, generate a polished Google Doc, Sheet, or Slide and share it before replying.
7. Send the final response back on the same email thread via respond_to_user exactly once.`,
  }),
  createRegisteredCompanyEmailTask({
    id: 'aglit-gilfoyle-email-trigger',
    name: 'Gilfoyle Email Trigger',
    description:
      'Handle registered-company inbound security and architecture email for Gilfoyle using the demoaglit monitored mailbox.',
    agentId: 'aglit-gilfoyle-agent',
    mailbox: 'gilfoyle@aglit.ai',
    categories: ['aglit', 'security', 'architecture', 'email', 'customer'],
    message: `Handle this inbound security or architecture email end-to-end.

Requirements:
1. Answer using exact technical detail when the implementation is known.
2. Distinguish between current implementation, operational controls, and future recommendations.
3. If the request needs repo verification, inspect the Aglit codebase before replying.
4. If a longer artifact helps, generate a polished Google Doc or Sheet and share it before replying.
5. Send the final response back on the same email thread via respond_to_user exactly once.`,
  }),
];
