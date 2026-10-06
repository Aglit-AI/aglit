/// <reference types="jest" />
import { RuntimeApiEndpoint } from '@aglit-ai/types';
import { createMobileVoiceRuntimeUrl } from './mobileVoiceRuntimeUrl';

describe('native Voice runtime URLs', () => {
  const scope = {
    deviceId: 'selected-device',
    workspaceId: 'selected-workspace',
    agentId: 'selected-agent',
    sessionId: 'selected-chat',
  };
  const resolveBaseUrl = jest.fn(() => 'https://console.aglit.ai');
  const url = createMobileVoiceRuntimeUrl(resolveBaseUrl);

  it('reads the selected chat with device, workspace, agent and bounded history', () => {
    const result = new URL(
      url(
        scope,
        RuntimeApiEndpoint.GET_CHAT,
        {},
        {
          deviceId: scope.deviceId,
          workspaceId: scope.workspaceId,
          agentId: scope.agentId,
          includeMessages: true,
          includeToolExecutions: true,
          includeFullToolData: false,
          messageLimit: 100,
          toolExecutionLimit: 100,
        }
      )
    );
    expect(result.pathname).toContain(scope.sessionId);
    expect(Object.fromEntries(result.searchParams)).toEqual({
      deviceId: scope.deviceId,
      workspaceId: scope.workspaceId,
      agentId: scope.agentId,
      includeMessages: 'true',
      includeToolExecutions: 'true',
      includeFullToolData: 'false',
      messageLimit: '100',
      toolExecutionLimit: '100',
    });
    expect(resolveBaseUrl).toHaveBeenCalledWith(scope.deviceId);
  });

  it('delivers completed speech to the same selected scope', () => {
    const result = new URL(
      url(
        scope,
        RuntimeApiEndpoint.EXECUTE_TOOL_PUBLIC,
        {},
        {
          deviceId: scope.deviceId,
          workspaceId: scope.workspaceId,
          agentId: scope.agentId,
        }
      )
    );
    expect(Object.fromEntries(result.searchParams)).toEqual({
      deviceId: scope.deviceId,
      workspaceId: scope.workspaceId,
      agentId: scope.agentId,
    });
  });
});
