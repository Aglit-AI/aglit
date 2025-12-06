import type { RootAgentContextDefinition, RootAgentContextId } from '@aglit-ai/types';

type RootAgentContextPayload = {
  sessionContext: string | null;
  examplePhraseTagFilter: string | string[] | null;
  defaultInitialMessage: string | null;
};

const CONTEXT_FALLBACKS: Record<
  RootAgentContextId,
  { defaultMessage: string; exampleTag?: string | string[] }
> = {
  agent_builder: {
    defaultMessage: 'Build an agent that helps me triage customer support tickets',
    exampleTag: 'agent_builder',
  },
  task_builder: {
    defaultMessage:
      'Create a nightly task at 10PM PST that finds my unstarted Linear tickets and summarizes what needs attention.',
    exampleTag: 'task_builder',
  },
  tool_builder: {
    defaultMessage: 'Help me create a new tool for my agents.',
    exampleTag: 'tool_builder',
  },
  tool_builder_shell: {
    defaultMessage: 'Create a shell tool that zips project logs and uploads them to S3.',
    exampleTag: 'tool_builder_shell',
  },
  tool_builder_browser: {
    defaultMessage: 'Create a tool that captures the latest release notes from our app dashboard.',
    exampleTag: 'tool_builder_browser',
  },
  tool_builder_app: {
    defaultMessage:
      'Create an app tool that opens Figma, exports the current file, and uploads it to Slack.',
    exampleTag: 'tool_builder_app',
  },
  tool_builder_mcp: {
    defaultMessage: 'Find an MCP server that exposes GitHub issues and wire it into our workspace.',
    exampleTag: 'tool_builder_mcp',
  },
  browser_profile_builder: {
    defaultMessage: 'Audit this profile and lock it down to *.company.com domains.',
    exampleTag: 'browser_profile_builder',
  },
  container_profile_builder: {
    defaultMessage:
      'Create a new read-only container profile that permits git, npm, and test runners.',
    exampleTag: 'container_profile_builder',
  },
  chat_builder: {
    defaultMessage:
      'Make the remote chat match a dark, futuristic aesthetic with subtle gradients.',
    exampleTag: 'chat_builder',
  },
  agent_evaluator: {
    defaultMessage: 'Test the source-verifier agent with all its example phrases.',
    exampleTag: 'agent_evaluator',
  },
  mcp_tool_integrator: {
    defaultMessage: 'Find and integrate the Notion MCP server.',
    exampleTag: 'mcp_tool_integrator',
  },
};

const fallbackSessionContext = (contextId: RootAgentContextId) =>
  `Root agent context (${contextId}). Provide the requested assistance using the provided session context.`;

const toDisplayLabel = (contextId: RootAgentContextId): string => {
  return contextId
    .split('_')
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
};

const safeGetRootAgentContext = (
  contextId: RootAgentContextId
): RootAgentContextDefinition | null => {
  const fallback = CONTEXT_FALLBACKS[contextId];
  if (!fallback) {
    return null;
  }
  return {
    id: contextId,
    label: toDisplayLabel(contextId),
    sessionContext: fallbackSessionContext(contextId),
    defaultInitialMessage: fallback.defaultMessage,
    examplePhraseTagFilter: fallback.exampleTag,
  };
};

export const resolveRootAgentContext = (
  contextId?: RootAgentContextId | null,
  additionalContext?: string | null
): RootAgentContextPayload => {
  if (!contextId) {
    return {
      sessionContext: additionalContext || null,
      examplePhraseTagFilter: null,
      defaultInitialMessage: null,
    };
  }

  const definition = safeGetRootAgentContext(contextId);
  const fallback = CONTEXT_FALLBACKS[contextId];
  const segments = [definition?.sessionContext ?? fallbackSessionContext(contextId)];
  if (additionalContext && additionalContext.trim().length > 0) {
    segments.push(additionalContext.trim());
  }

  return {
    sessionContext: segments.join('\n\n---\n\n'),
    examplePhraseTagFilter: definition?.examplePhraseTagFilter ?? fallback?.exampleTag ?? null,
    defaultInitialMessage: definition?.defaultInitialMessage ?? fallback?.defaultMessage ?? null,
  };
};

export const ROOT_AGENT_CONTEXT_IDS = {
  agentBuilder: 'agent_builder' as RootAgentContextId,
  taskBuilder: 'task_builder' as RootAgentContextId,
  toolBuilder: 'tool_builder' as RootAgentContextId,
  toolBuilderShell: 'tool_builder_shell' as RootAgentContextId,
  toolBuilderBrowser: 'tool_builder_browser' as RootAgentContextId,
  toolBuilderApp: 'tool_builder_app' as RootAgentContextId,
  toolBuilderMcp: 'tool_builder_mcp' as RootAgentContextId,
  browserProfile: 'browser_profile_builder' as RootAgentContextId,
  containerProfile: 'container_profile_builder' as RootAgentContextId,
  chatBuilder: 'chat_builder' as RootAgentContextId,
  agentEvaluator: 'agent_evaluator' as RootAgentContextId,
  mcpIntegrator: 'mcp_tool_integrator' as RootAgentContextId,
} as const;
