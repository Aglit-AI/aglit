/// <reference types="jest" />
import type { AgentScenario } from '@aglit-ai/types';

import { runAgentScenario } from './scenarios';
import { executeTool } from '../hooks/useToolsAPI';

jest.mock('../hooks/useToolsAPI', () => ({
  executeTool: jest.fn().mockResolvedValue({ success: true }),
}));

describe('runAgentScenario', () => {
  const scenario: AgentScenario = {
    id: 'scenario-1',
    name: 'Demo Scenario',
    toolId: 'custom:demo',
    entryPoint: 'main.ts',
    variables: { foo: 'bar' },
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('invokes executeTool with merged args and env', async () => {
    await runAgentScenario({
      scenario,
      agentId: 'agent-123',
      sessionId: 'session-abc',
      context: '{"name":"Pat"}',
      variables: { foo: 'override', extra: '1' },
    });

    expect(executeTool).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName: 'custom:demo',
        agentId: 'agent-123',
        sessionId: 'session-abc',
        userHidden: false,
        hiddenFromConversation: false,
        x_aglit_ai_tool_reason: 'UI: Launch scenario Demo Scenario',
        args: {
          foo: 'override',
          extra: '1',
          __userInitiated: true,
          context: '{"name":"Pat"}',
          entryPoint: 'main.ts',
          env: {
            foo: 'override',
            extra: '1',
            CONTEXT: '{"name":"Pat"}',
            ENTRY_POINT: 'main.ts',
          },
        },
      })
    );
  });

  it('throws when toolId is missing', async () => {
    await expect(
      runAgentScenario({
        scenario: { ...scenario, toolId: undefined },
        agentId: 'agent-123',
      } as any)
    ).rejects.toThrow(/toolId/);
  });
});
