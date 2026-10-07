/** @jest-environment node */
import 'reflect-metadata';
import fs from 'fs';
import path from 'path';
import { PathManager } from '../../utils/path-manager';
import { CodexAdapter } from './adapters/codex-adapter';
import { createCodexNativeGuard, codexNativeGuardManifest } from './codex-native-hooks';
import { CodexNativeConversation } from './codex-native-invocation';

jest.mock('../skills/global-skills-service', () => ({
  listGlobalSkillsForAgent: jest.fn(async () => []),
}));
jest.mock('./adapters/provider-read-tool-mirror', () => ({ mirrorProviderReadTool: jest.fn() }));
jest.mock('./adapters/provider-native-search-mirror', () => ({
  mirrorProviderNativeSearch: jest.fn(),
}));

const { checkCodeModeApproval } = require('./codex-code-mode-approval.fixture.cjs');

it('keeps native code-mode cells alive through approve/reject even if the model tries to finalize', async () => {
  const cli =
    process.env.AGLIT_CODEX_PROTOCOL_TEST_BINARY ||
    path.join(process.cwd(), 'node_modules/@openai/codex/bin/codex.js');
  expect(fs.existsSync(cli)).toBe(true);
  jest.spyOn(PathManager, 'getNodeExecutablePath').mockReturnValue(process.execPath);
  try {
    for (const [protectedStop, rejected] of [
      [true, false],
      [true, true],
    ]) {
      const result = await checkCodeModeApproval({
        cli,
        protectedStop,
        rejected,
        makeGuard: (root: string, protect: boolean) => {
          const guard = createCodexNativeGuard({ CODEX_HOME: root }, process.execPath);
          if (!protect) delete guard.stopGuard;
          fs.writeFileSync(guard.manifestPath, codexNativeGuardManifest(guard));
          return guard;
        },
        buildConfig: ({ root, stub, baseUrl }: { root: string; stub: string; baseUrl: string }) =>
          'model = "gpt-6.1-sol"\n' +
          // Exercise a model using functions.exec even though production defaults to direct calls.
          // The host remains enabled in the real adapter config; opt into discovery for this fixture.
          new CodexAdapter().buildConfig({
            agentId: 'approval-fixture',
            sessionId: 'fixture',
            commandPath: stub,
            projectPath: root,
            env: {
              AGLIT_PROXY_DUMMY_TOKEN: 'fixture-token',
              AGLIT_LOCAL_MODEL_PROXY_BASE_URL: baseUrl,
              CODEX_HOME_DIR: root,
              AGLIT_CODEX_NATIVE_SEARCH_ENABLED: '0',
            },
          }).replace('code_mode = false', 'code_mode = true'),
        makeConversation: (options: any) =>
          new CodexNativeConversation({
            sessionId: 'fixture',
            cwd: options.root,
            guard: options.guard,
            input: { prompt: 'Continue fixture' },
            mailbox: { peekNativeUserEntries: () => [], acknowledgeNativeUserEntry: () => {} },
            write: options.write,
            emit: options.emit,
            finish: options.finish,
          }),
      });
      expect(result.toolCalls).toBe(1);
      expect(result.finalMessages).toEqual([
        protectedStop ? 'Decision result received' : 'Premature final',
      ]);
    }
  } finally {
    jest.restoreAllMocks();
  }
}, 90000);
