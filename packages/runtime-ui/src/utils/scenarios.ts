import type { AgentScenario } from '@aglit-ai/types';

import type { ToolExecutionResult } from '../hooks/useToolsAPI';
import { executeTool } from '../hooks/useToolsAPI';
import { useSessionStreamingStore } from '../stores/sessionStreamingStore';

export interface ScenarioLaunchOptions {
  scenario: AgentScenario;
  employeeId: string;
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
  employeeId,
  sessionId,
  context,
  variables,
}: ScenarioLaunchOptions): Promise<ToolExecutionResult> {
  const scenarioTaskId =
    typeof (scenario as any).taskId === 'string' && (scenario as any).taskId.trim().length > 0
      ? (scenario as any).taskId.trim()
      : '';

  if (!scenario.toolId && !scenarioTaskId) {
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

  if (Object.keys(env).length > 0) {
    args.env = env;
  }

  // Mark scenario executions as user-initiated to bypass tool approval flow
  (args as any).__userInitiated = true;

  // Ensure the session is marked active immediately so the UI shows Stop even
  // before SSE or provider messages arrive (prevents stuck Send-only state).
  if (sessionId) {
    const markSessionActive = useSessionStreamingStore.getState().markSessionActive;
    markSessionActive(sessionId, {
      employeeId,
      agentName: scenario.name,
      title: scenario.name,
      startedAt: Date.now(),
      isStreaming: true,
    });
  }

  const invokeScenarioTool = async (): Promise<ToolExecutionResult> =>
    scenarioTaskId
      ? executeTool({
          toolName: 'p1_task' as any,
          args: {
            action: 'run',
            taskId: scenarioTaskId,
            triggerSource: 'scenario',
            arguments: args,
            employeeId,
            ...(sessionId ? { sessionId } : {}),
          },
          employeeId,
          sessionId: sessionId ?? undefined,
          userHidden: false,
          x_aglit_ai_tool_reason: `Launch scenario-backed task ${scenario.name} from Console`,
        })
      : executeTool({
          toolName: scenario.toolId as any,
          args,
          employeeId,
          sessionId: sessionId ?? undefined,
          userHidden: false,
          x_aglit_ai_tool_reason: `Launch scenario ${scenario.name} from Console`,
        });

  return invokeScenarioTool();
}
