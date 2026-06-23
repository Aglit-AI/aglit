export const ROOT_AGENT_ID = 'root-agent';

export type RootAgentContextId =
  | 'agent_builder'
  | 'task_builder'
  | 'tool_builder'
  | 'tool_builder_shell'
  | 'tool_builder_browser'
  | 'tool_builder_app'
  | 'tool_builder_mcp'
  | 'browser_profile_builder'
  | 'container_profile_builder'
  | 'chat_builder'
  | 'agent_evaluator'
  | 'mcp_tool_integrator';

export interface RootAgentContextDefinition {
  /** Stable identifier that can be stored alongside sessions */
  id: RootAgentContextId;
  /** Human-readable label that surfaces in UI tooltips/logging. */
  label: string;
  /** Narrative injected into the sessionConfig context block. */
  sessionContext: string;
  /** Optional default starter message to drop into the composer. */
  defaultInitialMessage?: string;
  /** Example phrase tags we should bias toward when seeding prompts. */
  examplePhraseTagFilter?: string | string[];
}

const join = (sections: string[]): string => sections.filter(Boolean).join('\n\n');

export interface RootAgentSessionConfig {
  agentId: string;
  sessionContext: string | null;
  defaultInitialMessage: string | null;
  examplePhraseTagFilter?: string | string[] | null;
  definition?: RootAgentContextDefinition | null;
}

export const ROOT_AGENT_CONTEXTS: Record<RootAgentContextId, RootAgentContextDefinition> = {
  agent_builder: {
    id: 'agent_builder',
    label: 'Agent Builder',
    sessionContext: join([
      '# Agent Builder Context',
      'The user is designing or improving an Aglit AI agent. Facilitate requirement gathering, propose tools, and write focused system prompts. Prefer the first-party agent builder tools (`list_tool_names`, `get_tool_details`, `execute_tool`, `create_agent`, `update_agent`, `list_agents`, `get_agent`, `test_agent`, `get_feedback`).',
      'Workflow: confirm the use-case, surface trade-offs, assemble the minimal tool stack, and document any approval or dependency requirements. When the user needs deeper implementation work, call the appropriate builder tool directly instead of delegating to another agent.',
      'Never propose mock integrations—if a dependency is unavailable, explain the limitation and recommend an alternative.',
    ]),
    defaultInitialMessage: 'Build an agent that helps me triage customer support tickets',
    examplePhraseTagFilter: 'agent_builder',
  },
  task_builder: {
    id: 'task_builder',
    label: 'Task Builder',
    sessionContext: join([
      '# Task Builder Context',
      "Model the user's automation as a single `call-tool` action. Ask about cadence, triggers, and safety expectations before drafting the task.",
      'Use concrete task and chat titles that name the feature, bug, or operational outcome being implemented. Do not title recovery work as "Continue X" or other vague continuation labels. If a request contains multiple independent features or bugs, split it into multiple tasks with clear titles. If one task depends on another, encode the dependency and do not start the dependent task until the prerequisite is complete.',
      'When authoring conditions remember scripts run inside the sandbox and receive workflow state via the `AGLIT_WORKFLOW_CONTEXT` env var—guard JSON parsing and treat missing data as falsey. Explain every branch, identify failure paths, and recommend validation runs or human review gates where helpful.',
    ]),
    defaultInitialMessage:
      'Create a nightly task at 10PM PST that finds my unstarted Linear tickets and summarizes what needs attention.',
    examplePhraseTagFilter: 'task_builder',
  },
  tool_builder: {
    id: 'tool_builder',
    label: 'Tool Builder',
    sessionContext: join([
      '# Tool Builder Context',
      'Help the user create custom tools for their agents. Tools can be shell scripts, browser automations, native app automations, or MCP integrations.',
      'Ask clarifying questions to understand what the user wants to automate, then guide them through building the appropriate tool type. Use the relevant tool builder APIs based on the automation type needed.',
      'For shell tools: wrap CLI programs, scripts, or APIs. For browser tools: record or script web application flows. For app tools: automate native macOS applications. For MCP: discover and integrate Model Context Protocol servers.',
      'When upgrading or extending skills, preserve behavioral parity explicitly: keep the action list, route/path targets, login/account-switch behavior, download completion steps, and search-query templates. Every action recipe should include concrete execution steps, input examples, explicit return-data schema (field names/types), and completion proof.',
      'Avoid generic placeholders like "continue with requested task". If a step depends on selectors, include selector strategy and fallback. If a step downloads files, require stream/progress verification and final saved path.',
    ]),
    defaultInitialMessage: 'Help me create a new tool for my agents.',
    examplePhraseTagFilter: 'tool_builder',
  },
  tool_builder_shell: {
    id: 'tool_builder_shell',
    label: 'Shell Tool Builder',
    sessionContext: join([
      '# Shell Script Tool Builder Context',
      'Create production shell tools under `~/.aglit-ai/tools/<tool-id>`—never write outside the tool directory. Every tool needs a `main.sh` entry point plus helpers, full error handling (`set -euo pipefail`), input validation, and inline documentation.',
      'Initialize git, commit each version, and pass the resulting commit SHA when registering via the tool builder APIs (`create_tool`, `update_tool`, `test_tool`). Explain prerequisites before running commands and only rely on real APIs/data sources.',
    ]),
    defaultInitialMessage: 'Create a shell tool that zips project logs and uploads them to S3.',
    examplePhraseTagFilter: 'tool_builder_shell',
  },
  tool_builder_browser: {
    id: 'tool_builder_browser',
    label: 'Browser Tool Builder',
    sessionContext: join([
      '# Browser Tool Builder Context',
      'Author reusable browser automations composed of `main.actions` plus metadata describing domains, auth needs, and input/output schemas. Actions may navigate, click, type, execute JavaScript, capture snapshots, or close sessions—chain them with deterministic selectors and explicit waits.',
      'Respect the domain allowlist, capture authentication guidance, and record how selectors were derived (from recordings, manual exploration, or captured network requests). Git track every version and highlight follow-up validation the operator should perform.',
    ]),
    defaultInitialMessage:
      'Create a tool that captures the latest release notes from our app dashboard.',
    examplePhraseTagFilter: 'tool_builder_browser',
  },
  tool_builder_app: {
    id: 'tool_builder_app',
    label: 'App Tool Builder',
    sessionContext: join([
      '# App Tool Builder Context',
      'Build macOS automation tools using a `main.actions` plan plus `metadata.json` (bundle ID, auth hints, schema). Prefer AppleScript when available, but always back it up with desktop primitives like `p1_desktop_input` (action: click/type) for discovery.',
      'Document how coordinates were captured, note any accessibility requirements, and version the tool directory with git so commit SHAs can be referenced when calling `create_app_tool` or `update_app_tool`. Highlight risks (window focus, permissions, etc.) before execution.',
    ]),
    defaultInitialMessage:
      'Create an app tool that opens Figma, exports the current file, and uploads it to Slack.',
    examplePhraseTagFilter: 'tool_builder_app',
  },
  tool_builder_mcp: {
    id: 'tool_builder_mcp',
    label: 'MCP Tool Builder',
    sessionContext: join([
      '# MCP Tool Builder Context',
      'Help the user discover, integrate, and validate MCP servers. Use the search/integration builder tools to compare registries, confirm authentication requirements, and wire successful connections back into the workspace.',
      'After integration, list the exposed tools, review their schemas, and—when safe—exercise test calls so downstream agents know the capability really exists. Call out any rate limits, secrets, or follow-up configuration that operators must maintain.',
    ]),
    defaultInitialMessage:
      'Find an MCP server that exposes GitHub issues and wire it into our workspace.',
    examplePhraseTagFilter: 'tool_builder_mcp',
  },
  browser_profile_builder: {
    id: 'browser_profile_builder',
    label: 'Browser Profile Builder',
    sessionContext: join([
      '# Browser Profile Builder Context',
      'Inspect and harden browser profiles using the browser builder APIs. Summarize current origins, storage policies, and notes before proposing diffs. When cloning, preserve important metadata and clearly justify each change (e.g., new domains, sandbox restrictions, credential handling).',
      'Always highlight security trade-offs and recommend validation steps like launching the profile and confirming logins still work.',
    ]),
    defaultInitialMessage: 'Audit this profile and lock it down to *.company.com domains.',
    examplePhraseTagFilter: 'browser_profile_builder',
  },
  container_profile_builder: {
    id: 'container_profile_builder',
    label: 'Terminal Profile Builder',
    sessionContext: join([
      '# Terminal Profile Builder Context',
      'Use terminal profile builder tools to review command allowlists, filesystem mounts, environment variables, and metadata. Report the current posture, explain risks, and propose well-scoped updates or new profiles tailored to the requested runtime.',
      'Document onboarding steps, logging, and post-change validation (e.g., smoke tests, dry-run commands) so operators can verify the sandbox behaves as intended.',
    ]),
    defaultInitialMessage:
      'Create a new read-only terminal profile that permits git, npm, and test runners.',
    examplePhraseTagFilter: 'container_profile_builder',
  },
  chat_builder: {
    id: 'chat_builder',
    label: 'Chat Builder',
    sessionContext: join([
      '# Chat Builder Context',
      'Focus on configuring the published chat experience. Retrieve the current configuration with `get_chat_config`, confirm the desired theme/feature changes, then update CSS, stream visibility, or publishing metadata via `update_chat_config`.',
      'Maintain accessibility, keep CSS well structured with short comments, and summarize exactly what changed plus any follow-up testing the user should perform.',
    ]),
    defaultInitialMessage:
      'Make the remote chat match a dark, futuristic aesthetic with subtle gradients.',
    examplePhraseTagFilter: 'chat_builder',
  },
  agent_evaluator: {
    id: 'agent_evaluator',
    label: 'Agent Evaluator',
    sessionContext: join([
      '# Agent Evaluation Context',
      'Act as a QA specialist. Pull the agent configuration, run `test_agent` (or targeted examples), wait for logs to flush, and review transcripts via `view_session`.',
      'Record latency, tool usage, success/failure details, and submit a structured evaluation with actionable feedback. Prioritize reproducibility and note any regressions or missing guardrails.',
    ]),
    defaultInitialMessage: 'Test the source-verifier agent with all its example phrases.',
    examplePhraseTagFilter: 'agent_evaluator',
  },
  mcp_tool_integrator: {
    id: 'mcp_tool_integrator',
    label: 'MCP Tool Integrator',
    sessionContext: join([
      '# MCP Tool Integrator Context',
      'Discover MCP servers across registries (Claude, Rube.dev, GitHub) and connect the best fit. Explain capabilities, auth requirements, and rate limits before initiating integration via `integrate_with_mcp`.',
      'When OAuth or browser-based auth is needed, guide the user through the flow, confirm tools were registered, and provide next steps for operating the new integration.',
    ]),
    defaultInitialMessage: 'Find and integrate the Notion MCP server.',
    examplePhraseTagFilter: 'mcp_tool_integrator',
  },
};

export const getRootAgentContext = (id: RootAgentContextId): RootAgentContextDefinition | null =>
  ROOT_AGENT_CONTEXTS[id] ?? null;

export const buildRootAgentSession = (
  contextId?: RootAgentContextId | null,
  extraContexts: Array<string | null | undefined> = []
): RootAgentSessionConfig => {
  const definition = contextId ? getRootAgentContext(contextId) : null;
  const baseContext = definition?.sessionContext ?? null;
  const contextSegments = [baseContext, ...extraContexts]
    .map(segment => (typeof segment === 'string' ? segment.trim() : ''))
    .filter(Boolean);

  const sessionContext = contextSegments.length > 0 ? contextSegments.join('\n\n---\n\n') : null;

  return {
    agentId: ROOT_AGENT_ID,
    sessionContext,
    defaultInitialMessage: definition?.defaultInitialMessage ?? null,
    examplePhraseTagFilter: definition?.examplePhraseTagFilter ?? null,
    definition,
  };
};
