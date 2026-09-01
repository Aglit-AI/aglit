jest.mock('../../../utils/base-router', () => ({
  BaseRouter: {
    handleApiRequest: jest.fn(async () => ({ statusCode: 200, body: {} })),
  },
}));

import { BaseRouter } from '../../../utils/base-router';
import {
  mirrorCodexNativeSearchJsonl,
  mirrorProviderNativeSearch,
} from './provider-native-search-mirror';

describe('mirrorProviderNativeSearch', () => {
  beforeEach(() => {
    (BaseRouter.handleApiRequest as jest.Mock).mockClear();
  });

  it('mirrors completed native rg output through canonical p1_file search_content', async () => {
    const sessionPath = '/tmp/user-data/agents/agent-1/sessions/session-1';
    await mirrorProviderNativeSearch({
      context: {
        agentId: 'agent-1',
        sessionId: 'session-1',
        sessionPath,
        workingDirectory: '/repo',
        runtimeState: {},
      } as any,
      provider: 'codex-native-search',
      item: {
        id: 'native-search-1',
        type: 'command_execution',
        command: "rg -n -g '*.ts' 'native search' packages/desktop-app",
        status: 'completed',
        exit_code: 0,
        aggregated_output: 'packages/desktop-app/file.ts:10:native search',
      },
      toolReason: 'Finding the native search implementation',
    });

    expect(BaseRouter.handleApiRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: '/agents/agent-1/tools/execute',
        body: expect.objectContaining({
          params: expect.objectContaining({
            name: 'p1_file',
            arguments: expect.objectContaining({
              action: 'search_content',
              pattern: 'native search',
              path: '/repo/packages/desktop-app',
              glob: '*.ts',
              x_aglit_ai_tool_reason: 'Finding the native search implementation',
            }),
          }),
          _meta: expect.objectContaining({
            sessionPath,
            source: 'provider_native_search_mirror',
            nativeOutputLength: 45,
          }),
        }),
      }),
      { isIpc: true, allowError: true }
    );
  });

  it('does not mirror rejected or non-rg command events', async () => {
    const context = {
      agentId: 'agent-1',
      sessionId: 'session-1',
      sessionPath: '/tmp/session-1',
      runtimeState: {},
    } as any;
    await mirrorProviderNativeSearch({
      context,
      provider: 'codex-native-search',
      item: { id: 'bad-1', command: 'rm -rf .', status: 'failed', exit_code: 1 },
    });
    await mirrorProviderNativeSearch({
      context,
      provider: 'codex-native-search',
      item: { id: 'bad-2', command: "rg --pre 'touch bad' x .", status: 'completed' },
    });
    expect(BaseRouter.handleApiRequest).not.toHaveBeenCalled();
  });

  it('mirrors Codex JSONL searches without copying preceding commentary into the tool reason', async () => {
    const sessionPath = '/tmp/user-data/sessions/session-1';
    await mirrorCodexNativeSearchJsonl({
      context: {
        agentId: 'agent-1',
        sessionId: 'session-1',
        sessionPath,
        workingDirectory: '/workspace',
        runtimeState: {},
      } as any,
      output: [
        '{"type":"turn.started"}',
        'not-json diagnostic output',
        JSON.stringify({
          type: 'item.completed',
          item: {
            id: 'item-reasoning',
            type: 'reasoning',
            text: 'Locating the requested implementation',
          },
        }),
        JSON.stringify({
          type: 'item.completed',
          item: {
            id: 'item-search',
            type: 'command_execution',
            command: `/bin/zsh -c "'/opt/homebrew/bin/rg' '--glob' '"'!.git/'"' '--glob' '"'!**/node_modules/**'"' '--max-filesize' '2M' '-n' '-m' '5' 'needle' 'packages/desktop-app'"`,
            aggregated_output: 'packages/desktop-app/file.ts:4:needle\n',
            exit_code: 0,
            status: 'completed',
          },
        }),
      ].join('\n'),
    });

    expect(BaseRouter.handleApiRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          params: expect.objectContaining({
            name: 'p1_file',
            arguments: expect.objectContaining({
              action: 'search_content',
              pattern: 'needle',
              path: '/workspace/packages/desktop-app',
              max_results: 5,
              x_aglit_ai_tool_reason: 'UI: Mirror codex-native-search search_content',
            }),
          }),
          _meta: expect.objectContaining({ sessionPath }),
        }),
      }),
      { isIpc: true, allowError: true }
    );
  });
});
