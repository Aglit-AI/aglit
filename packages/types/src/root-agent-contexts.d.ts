export declare const ROOT_AGENT_ID = 'root-agent';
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
export interface RootAgentSessionConfig {
  agentId: string;
  sessionContext: string | null;
  defaultInitialMessage: string | null;
  examplePhraseTagFilter?: string | string[] | null;
  definition?: RootAgentContextDefinition | null;
}
export declare const ROOT_AGENT_CONTEXTS: Record<RootAgentContextId, RootAgentContextDefinition>;
export declare const getRootAgentContext: (
  id: RootAgentContextId
) => RootAgentContextDefinition | null;
export declare const buildRootAgentSession: (
  contextId?: RootAgentContextId | null,
  extraContexts?: Array<string | null | undefined>
) => RootAgentSessionConfig;
