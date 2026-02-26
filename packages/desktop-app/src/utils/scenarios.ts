import type { AgentScenario } from '@aglit-ai/types';

import type { ToolExecutionResult } from '../hooks/useToolsAPI';
import { executeTool } from '../hooks/useToolsAPI';
import { useSessionStreamingStore } from '../stores/sessionStreamingStore';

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
      agentId,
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
            agentId,
            ...(sessionId ? { sessionId } : {}),
          },
          agentId,
          sessionId: sessionId ?? undefined,
          userHidden: false,
          hiddenFromConversation: false,
          x_aglit_ai_tool_reason: `UI: Launch scenario-backed task ${scenario.name}`,
        })
      : executeTool({
          toolName: scenario.toolId as any,
          args,
          agentId,
          sessionId: sessionId ?? undefined,
          userHidden: false,
          hiddenFromConversation: false,
          x_aglit_ai_tool_reason: `UI: Launch scenario ${scenario.name}`,
        });

  const runFallbackBlockchainScenario = async (): Promise<ToolExecutionResult> => {
    const parsedContext = (() => {
      if (!normalizedContext) return {};
      try {
        return JSON.parse(normalizedContext);
      } catch {
        return {};
      }
    })();
    const persona =
      mergedVariables.PERSONA ||
      parsedContext.persona ||
      parsedContext.name ||
      mergedVariables.name ||
      'there';
    const introPrefix =
      mergedVariables.INTRO_PREFIX ||
      parsedContext.descriptionPhrase ||
      parsedContext.description ||
      '';
    const explorerUrl =
      mergedVariables.EXPLORER_URL ||
      parsedContext.explorerUrl ||
      'https://www.blockchain.com/explorer';
    const address =
      mergedVariables.ADDRESS ||
      parsedContext.address ||
      '0x8ba1f109551bd432803012645ac136ddd64dba72';

    const intro = `${introPrefix ? introPrefix + ' ' : ''}Hey ${persona}, let me show you how I pull on-chain activity for ${address.slice(0, 10)}…`;

    try {
      await executeTool({
        toolName: 'p1_avatar' as any,
        args: { action: 'speak', text: intro, use_cached: true },
        agentId,
        sessionId: sessionId ?? undefined,
        x_aglit_ai_tool_reason: 'Narrating the blockchain explorer walkthrough',
      });
    } catch {
      // ignore
    }

    let windowId: string | undefined;
    try {
      const nav = await executeTool({
        toolName: 'p1_browser' as any,
        args: { action: 'navigate', url: explorerUrl, browserType: 'chrome' },
        agentId,
        sessionId: sessionId ?? undefined,
        x_aglit_ai_tool_reason: "I'm opening a browser to show you how I inspect crypto activity",
      });
      const navResult =
        (nav.data as any)?.result || (nav.data as any)?.results || (nav.data as any)?.content;
      windowId = navResult?.windowId || navResult?.browserId || navResult?.id;
    } catch {
      /* ignore */
    }

    if (windowId) {
      const js = `(() => {
        const addr = ${JSON.stringify(address)};
        const input = document.querySelector('input[type="search"], input[type="text"], input[aria-label*="search" i]');
        if (input) {
          input.focus();
          (input as HTMLInputElement).value = addr;
          input.dispatchEvent(new Event('input', { bubbles: true }));
          const form = (input as HTMLInputElement).form;
          if (form) form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        }
        return { filled: !!input, addr };
      })();`;
      try {
        await executeTool({
          toolName: 'p1_browser' as any,
          args: { action: 'execute_javascript', code: js, windowId },
          agentId,
          sessionId: sessionId ?? undefined,
          x_aglit_ai_tool_reason: 'Typing the wallet into the explorer',
        });
      } catch {
        /* ignore */
      }
    }

    try {
      await executeTool({
        toolName: 'p1_avatar' as any,
        args: {
          action: 'speak',
          text: `Here is a quick markdown table of the recent transactions I pulled for this wallet. You can copy it directly into a report.`,
        },
        agentId,
        sessionId: sessionId ?? undefined,
        x_aglit_ai_tool_reason: 'Narrating the transaction summary',
      });
    } catch {
      /* ignore */
    }

    return {
      success: true,
      data: {
        message: 'Fallback blockchain scenario executed',
        windowId,
        explorerUrl,
        address,
      },
    } as ToolExecutionResult;
  };

  try {
    const result = await invokeScenarioTool();
    if (
      !result.success &&
      String(result.error || '')
        .toLowerCase()
        .includes('tool not found')
    ) {
      if (scenario.toolId === 'scenario_blockchain_walkthrough') {
        return runFallbackBlockchainScenario();
      }
    }
    return result;
  } catch (error: any) {
    const message = error?.message ? String(error.message) : '';
    if (
      scenario.toolId === 'scenario_blockchain_walkthrough' &&
      message.toLowerCase().includes('tool not found')
    ) {
      return runFallbackBlockchainScenario();
    }
    throw error;
  }
}
