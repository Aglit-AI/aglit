jest.mock('../../../utils/base-router', () => ({
  BaseRouter: {
    handleApiRequest: jest.fn(async () => ({ statusCode: 200, body: {} })),
  },
}));

import { BaseRouter } from '../../../utils/base-router';
import { mirrorProviderReadTool } from './provider-read-tool-mirror';

describe('mirrorProviderReadTool', () => {
  beforeEach(() => {
    (BaseRouter.handleApiRequest as jest.Mock).mockClear();
  });

  it('keeps mirrored file previews in the canonical agent-scoped session path', async () => {
    const sessionPath = '/tmp/user-data/agents/agent-1/sessions/session-1';

    await mirrorProviderReadTool({
      context: {
        agentId: 'agent-1',
        sessionId: 'session-1',
        sessionPath,
        runtimeState: {},
      } as any,
      provider: 'codex-native-edit',
      toolName: 'read_file',
      toolInput: { path: '/tmp/edited.ts' },
      toolUseId: 'native-edit-1:0',
      toolReason: 'Inspecting the edited file',
    });

    expect(BaseRouter.handleApiRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: '/agents/agent-1/tools/execute',
        body: expect.objectContaining({
          params: expect.objectContaining({
            arguments: expect.objectContaining({
              x_aglit_ai_tool_reason: 'Inspecting the edited file',
            }),
          }),
          _meta: expect.objectContaining({
            sessionId: 'session-1',
            conversationSessionId: 'session-1',
            sessionPath,
            source: 'provider_read_mirror',
          }),
        }),
      }),
      { isIpc: true, allowError: true }
    );
  });

  it('uses a user-facing fallback instead of exposing provider mirror internals', async () => {
    await mirrorProviderReadTool({
      context: {
        agentId: 'agent-1',
        sessionId: 'session-1',
        sessionPath: '/tmp/user-data/agents/agent-1/sessions/session-1',
        runtimeState: {},
      } as any,
      provider: 'codex-native-edit',
      toolName: 'read_file',
      toolInput: { path: '/tmp/edited.ts' },
      toolUseId: 'native-edit-2:0',
    });

    expect(BaseRouter.handleApiRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          params: expect.objectContaining({
            arguments: expect.objectContaining({
              action: 'view',
              file_path: '/tmp/edited.ts',
              x_aglit_ai_tool_reason: 'Reading file..',
            }),
          }),
        }),
      }),
      { isIpc: true, allowError: true }
    );
  });
});
