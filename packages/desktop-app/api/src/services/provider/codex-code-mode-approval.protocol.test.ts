/** @jest-environment node */
import "reflect-metadata";
import fs from "fs";
import path from "path";
import { PathManager } from "../../utils/path-manager";
import { CodexAdapter } from "./adapters/codex-adapter";
import {
  createCodexNativeGuard,
  codexNativeGuardManifest,
} from "./codex-native-hooks";
import { CodexNativeConversation } from "./codex-native-invocation";

jest.mock("../skills/global-skills-service", () => ({
  listGlobalSkillsForAgent: jest.fn(async () => []),
}));
jest.mock("./adapters/provider-read-tool-mirror", () => ({
  mirrorProviderReadTool: jest.fn(),
}));
jest.mock("./adapters/provider-native-search-mirror", () => ({
  mirrorProviderNativeSearch: jest.fn(),
}));

const {
  checkCodeModeApproval,
} = require("./codex-code-mode-approval.fixture.cjs");

it("halts direct approval waits and protects yielded cells through approve/reject", async () => {
  const cli =
    process.env.AGLIT_CODEX_PROTOCOL_TEST_BINARY ||
    path.join(process.cwd(), "node_modules/@openai/codex/bin/codex.js");
  expect(fs.existsSync(cli)).toBe(true);
  jest
    .spyOn(PathManager, "getNodeExecutablePath")
    .mockReturnValue(process.execPath);
  try {
    for (const [directCalls, rejected] of [
      [true, false],
      [true, true],
      [false, false],
      [false, true],
    ]) {
      const protectedStop = true;
      const result = await checkCodeModeApproval({
        cli,
        protectedStop,
        directCalls,
        rejected,
        makeGuard: (root: string, protect: boolean) => {
          const guard = createCodexNativeGuard(
            { CODEX_HOME: root },
            process.execPath,
          );
          if (!protect) delete guard.stopGuard;
          fs.writeFileSync(guard.manifestPath, codexNativeGuardManifest(guard));
          return guard;
        },
        buildConfig: ({
          root,
          stub,
          baseUrl,
        }: {
          root: string;
          stub: string;
          baseUrl: string;
        }) => {
          const config =
            'model = "gpt-6.1-sol"\n' +
            new CodexAdapter().buildConfig({
              agentId: "approval-fixture",
              sessionId: "fixture",
              commandPath: stub,
              projectPath: root,
              env: {
                AGLIT_PROXY_DUMMY_TOKEN: "fixture-token",
                AGLIT_LOCAL_MODEL_PROXY_BASE_URL: baseUrl,
                CODEX_HOME_DIR: root,
                AGLIT_CODEX_NATIVE_SEARCH_ENABLED: "0",
              },
            });
          // Production uses direct calls. Also exercise the guarded code-mode fallback.
          return directCalls
            ? config
            : config.replace("code_mode = false", "code_mode = true");
        },
        makeConversation: (options: any) =>
          new CodexNativeConversation({
            sessionId: "fixture",
            cwd: options.root,
            guard: options.guard,
            input: { prompt: "Continue fixture" },
            mailbox: {
              peekNativeUserEntries: () => [],
              acknowledgeNativeUserEntry: () => {},
            },
            write: options.write,
            emit: options.emit,
            finish: options.finish,
          }),
      });
      expect(result.toolCalls).toBe(1);
      expect(result.finalMessages).toEqual([
        protectedStop ? "Decision result received" : "Premature final",
      ]);
    }
  } finally {
    jest.restoreAllMocks();
  }
}, 90000);
