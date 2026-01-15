/// <reference types="jest" />
import { ApprovalsTool } from '../tool/first-party-providers/system/tools/approvals-tool';
import { VoiceIntentHandler } from './voice-intent-handler';

// Minimal fakes for dependencies
class FakeAgentManagementService {
  approvePendingTool = jest.fn().mockResolvedValue({
    content: [{ type: 'text', text: 'Approved tool: Demo' }],
    isError: false,
  });
  getAgent = jest.fn().mockResolvedValue(null);
}

class FakePausedToolService {
  listPendingApprovalsForSession = jest.fn(() => [
    {
      id: 'tool-1',
      agentId: 'agent-1',
      toolName: 'Demo',
      resolvedToolId: 'Demo',
      arguments: {},
      requestedAt: new Date().toISOString(),
      status: 'pending' as const,
    },
  ]);
}

describe('VoiceIntentHandler fallback', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it('approves via fallback when LLM classification fails', async () => {
    const agentService = new FakeAgentManagementService();
    const pausedService = new FakePausedToolService();
    const handler = new VoiceIntentHandler(agentService as any, pausedService as any, {} as any);

    // Force LLM path to throw so fallback kicks in
    jest
      .spyOn(handler as any, 'classifyWithLLMInternal')
      .mockImplementation(async () => Promise.reject(new Error('LLM timeout')));

    // Stub approvals tool to avoid hitting real services
    const approvalsSpy = jest
      .spyOn(ApprovalsTool.prototype, 'execute')
      .mockResolvedValue({
        isError: false,
        content: [{ type: 'text', text: 'Approved tool: Demo' }],
      } as any);

    const result = await handler.classifyIntent("that's approval", 'session-1', 'agent-1', {
      execute: true,
    });

    expect(approvalsSpy).toHaveBeenCalledTimes(1);
    expect(result.intent).toBe('approve');
    expect(result.handled).toBe(true);
    expect(result.spokenResponse).toContain('${action:head_nod_yes}');
  });
});
