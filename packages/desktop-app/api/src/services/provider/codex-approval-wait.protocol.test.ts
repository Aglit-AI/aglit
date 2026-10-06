/** @jest-environment node */
import 'reflect-metadata';
import fs from 'fs';
import path from 'path';
import { PathManager } from '../../utils/path-manager';
import { CodexAdapter } from './adapters/codex-adapter';

jest.mock('../skills/global-skills-service', () => ({
  listGlobalSkillsForAgent: jest.fn(async () => []),
}));
jest.mock('./adapters/provider-read-tool-mirror', () => ({
  mirrorProviderReadTool: jest.fn(),
}));
jest.mock('./adapters/provider-native-search-mirror', () => ({
  mirrorProviderNativeSearch: jest.fn(),
}));

const { checkApprovalWait } = require('./codex-approval-wait.fixture.cjs');

it('keeps Codex blocked until Aglit approves or rejects the MCP call', async () => {
  const cli =
    process.env.AGLIT_CODEX_PROTOCOL_TEST_BINARY ||
    path.join(process.cwd(), 'node_modules/@openai/codex/bin/codex.js');
  expect(fs.existsSync(cli)).toBe(true);
  jest
    .spyOn(PathManager, 'getNodeExecutablePath')
    .mockReturnValue(process.execPath);
  const adapter = new CodexAdapter();
  try {
    for (const [direct, rejected] of [
      [false, false],
      [true, false],
      [true, true],
    ]) {
      const result = await checkApprovalWait({
        cli,
        direct,
        rejected,
        buildConfig: ({
          root,
          stub,
          baseUrl,
        }: {
          root: string;
          stub: string;
          baseUrl: string;
        }) => {
          let config = adapter.buildConfig({
            agentId: 'approval-fixture',
            sessionId: 'protocol-fixture',
            commandPath: stub,
            projectPath: root,
            env: {
              AGLIT_PROXY_DUMMY_TOKEN: 'fixture-token',
              AGLIT_LOCAL_MODEL_PROXY_BASE_URL: baseUrl,
              CODEX_HOME_DIR: root,
              AGLIT_CODEX_NATIVE_SEARCH_ENABLED: '0',
            },
          });
          // Exercise the bundled CLI defaults; only remove our fix for the baseline.
          if (!direct)
            config = config.replace(
              /^code_mode.direct_only_tool_namespaces.*\n/m,
              ''
            );
          return 'model = "gpt-6.1-sol"\n' + config;
        },
      });
      expect(result.observedPendingRequest).toBe(!direct);
      expect(result.toolCalls).toBe(1);
    }
  } finally {
    jest.restoreAllMocks();
  }
}, 90000);
