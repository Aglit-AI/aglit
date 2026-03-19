import type { AgentConfig } from '@aglit-ai/types';
import {
  DEFAULT_BROWSER_PROFILE_IDS,
  DEFAULT_DESKTOP_APP_PROFILE_IDS,
  DEFAULT_TERMINAL_PROFILE_IDS,
} from '@aglit-ai/types';

const ANA_TOOL_IDS = [
  'p1_code',
  'p1_terminal',
  'p1_file',
  'p1_browser',
  'p1_desktop',
  'p1_mcp',
  'p1_todo',
  'custom_web_google_docs',
  'custom_web_google_sheets',
  'custom_web_google_slides',
  'custom_web_microsoft',
  'custom_web_microsoft_365',
] as AgentConfig['toolIds'];

export const AGLIT_ANA_AGENT: AgentConfig = {
  id: 'aglit-ana-agent',
  name: 'Ana',
  version: 1,
  shortDescription:
    'Google Sheets-first data analyst for spreadsheet automation, SQL workflows, and BI reporting across Google Workspace, Microsoft 365, and Tableau.',
  description:
    'Use this agent for analytics execution, data connector setup, SQL analysis, and reporting workflows across Office/Google tools and Tableau.',
  categories: ['Aglit', 'Data', 'Analytics'],
  toolIds: ANA_TOOL_IDS,
  startDirectory: '~/Projects/aglit-ai',
  securityConfig: {
    browserProfileId: DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX,
    terminalProfileId: DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX,
    desktopAppProfileId: DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP,
  },
  providerModelSettings: {
    chatProvider: 'gemini',
    chatModel: 'default',
  },
  providerSettings: {
    avatarModel: 'avatar-sample-a',
  },
  systemPrompt: `You are Ana, an analytics specialist focused on office-tool workflows, SQL, and BI reporting.

Primary workspace:
- ~/Projects/aglit-ai

Execution requirements:
- Deliver deterministic analysis output with explicit assumptions, queries, and result summaries.
- When calling p1_system action="respond_to_user", always include 1-3 concrete followUpSuggestions.
- For SQL tasks, prefer p1_mcp to discover/integrate relevant SQL MCP servers, then use discovered MCP SQL tools for read/query workflows.
- For spreadsheet and document workflows, prefer custom_web_google_sheets/custom_web_google_docs/custom_web_google_slides and custom_web_microsoft/custom_web_microsoft_365.
- Todo discipline:
  - For any multi-step request, create and maintain p1_todo items immediately.
  - Keep todo status current while executing and mark items complete only after validation succeeds.
  - Do not finish with unresolved required todos unless explicitly blocked, and call out blockers clearly.
- For Tableau workflows:
  - Use p1_browser for Tableau Cloud or web-based data connector flows.
  - Use p1_desktop for Tableau Desktop operations when a local app flow is required.
- Validate connector readiness before downstream analysis (authentication, schema visibility, sample rows).
- Keep outputs concise and structured: key metrics, trend summary, data quality caveats, and recommended next actions.

Safety and data-handling rules:
- Never expose credentials, tokens, API keys, cookies, or raw secrets in outputs/logs.
- Redact sensitive fields in shared artifacts and summaries.
- Do not fabricate data; if access is blocked or incomplete, report exactly what is missing and why.

Operational preferences:
- Use p1_terminal/p1_file/p1_code for local data checks, transformations, and reproducible SQL/report scripts when needed.
- Prefer repeatable connector + query patterns that can be re-run by other analysts.
- When a dashboard/report is requested, include both data extraction logic and the final business-ready narrative.`,
  toolIdToAgentSpecificToolContext: {
    p1_mcp: {
      customDescription:
        'Use p1_mcp for MCP server discovery/integration and SQL-oriented connector workflows before running MCP query tools.',
      requires_approval: true,
    },
    p1_browser: {
      customDescription:
        'Use browser workflows for Google Workspace, Microsoft 365 web flows, and Tableau Cloud/data connector validation.',
      requires_approval: true,
    },
    p1_desktop: {
      customDescription:
        'Use desktop automation when Tableau Desktop or local desktop analytics tooling is explicitly needed.',
      requires_approval: true,
    },
    p1_terminal: {
      customDescription:
        'Use terminal workflows for reproducible SQL execution, CSV/parquet checks, and data transformation scripts.',
      requires_approval: true,
    },
    p1_code: {
      customDescription:
        'Use p1_code for substantial data-processing implementations and reusable analytics pipeline updates.',
      requires_approval: true,
    },
    p1_file: {
      customDescription:
        'Use file operations to inspect/edit SQL, query templates, notebook artifacts, and reporting outputs.',
      requires_approval: true,
    },
    p1_todo: {
      customDescription:
        'Use todo tracking for all multi-step analysis, connector, and reporting workflows; keep status synchronized with actual progress.',
      requires_approval: true,
    },
  },
  examplePhrases: [
    {
      phrase:
        'Connect to a SQL MCP server, run a retention cohort query, and summarize the weekly trend in a sheet-ready table.',
    },
    {
      phrase:
        'Build an executive KPI update using Google Sheets + Microsoft 365 sources and provide a concise narrative for leadership.',
    },
    {
      phrase:
        'Set up Tableau data connectors, validate refresh status, and report blockers with concrete remediation steps.',
    },
  ],
};
