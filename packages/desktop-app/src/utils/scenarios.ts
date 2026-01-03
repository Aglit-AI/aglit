import type { AgentScenario } from '@aglit-ai/types';

import type { ToolExecutionResult } from '../hooks/useToolsAPI';
import { executeTool } from '../hooks/useToolsAPI';

export interface ScenarioLaunchOptions {
  scenario: AgentScenario;
  agentId: string;
  sessionId?: string | null;
  context?: string | null;
  variables?: Record<string, string>;
}

const decodeBase64ToJsonString = (value: string): string | null => {
  if (!value || typeof value !== 'string') return null;
  try {
    const decoded =
      typeof Buffer !== 'undefined' ? Buffer.from(value, 'base64').toString('utf8') : atob(value);
    JSON.parse(decoded);
    return decoded;
  } catch {
    return null;
  }
};

export const decodeScenarioContextParam = (value?: string | null): string | null => {
  if (!value || typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const decoded = decodeBase64ToJsonString(trimmed);
  return decoded ?? trimmed;
};

export const encodeScenarioContext = (value: unknown): string => {
  const raw =
    typeof value === 'string'
      ? value
      : (() => {
          try {
            return JSON.stringify(value);
          } catch {
            return '';
          }
        })();
  if (!raw) {
    return '';
  }
  try {
    return typeof Buffer !== 'undefined' ? Buffer.from(raw, 'utf8').toString('base64') : btoa(raw);
  } catch {
    return raw;
  }
};

/**
 * Execute a scenario by invoking its backing custom tool.
 * Environment variables are injected so scripts can read CONTEXT and other values.
 */
export async function runAgentScenario({
  scenario,
  agentId,
  sessionId,
  context,
  variables,
}: ScenarioLaunchOptions): Promise<ToolExecutionResult> {
  if (!scenario.toolId) {
    throw new Error(`Scenario "${scenario.name}" is missing a toolId`);
  }

  const mergedVariables: Record<string, string> = {
    ...(scenario.variables ?? {}),
    ...(variables ?? {}),
  };

  const normalizedContext = decodeScenarioContextParam(context);

  const env: Record<string, string> = {};
  if (normalizedContext) {
    env.CONTEXT = normalizedContext;
  }
  if (scenario.entryPoint) {
    env.ENTRY_POINT = scenario.entryPoint;
  }

  Object.entries(mergedVariables).forEach(([key, value]) => {
    if (value === undefined || value === null) {
      return;
    }
    env[key] = value;
  });

  const args: Record<string, unknown> = {
    ...mergedVariables,
  };

  if (normalizedContext) {
    args.context = normalizedContext;
  }

  if (scenario.entryPoint && !args.entryPoint) {
    args.entryPoint = scenario.entryPoint;
  }

  if (Object.keys(env).length > 0) {
    args.env = env;
  }

  return executeTool({
    toolName: scenario.toolId as any,
    args,
    agentId,
    sessionId: sessionId ?? undefined,
    userHidden: false,
    hiddenFromConversation: false,
    x_aglit_tool_reason: `UI: Launch scenario ${scenario.name}`,
  });
}
