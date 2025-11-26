import { describe, it, expect, afterEach, jest } from '@jest/globals';
import type { AgentConfig } from '@aglit-ai/types';
import { PathManager } from '../../packages/desktop-app/api/src/utils/path-manager';
import type { AgentManagementService } from '../../packages/desktop-app/api/src/services/agent/agent-management-service';
import type { AgentMemoryService } from '../../packages/desktop-app/api/src/services/agent/agent-memory-service';
import type { TerminalProfileService } from '../../packages/desktop-app/api/src/services/profile/terminal-profile-service';
import { ProviderProcessManagerService } from '../../packages/desktop-app/api/src/services/provider/provider-process-manager-service';
import { ChatOrchestratorService } from '../../packages/desktop-app/api/src/services/chat/chat-orchestrator-service';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const ORIGINAL_ENV = { ...process.env };

describe('Codex provider security configuration', () => {
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    jest.restoreAllMocks();
  });

  it('disables non-MCP shell tools in Codex config and CLI args', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-config-test-'));
    const tempHome = path.join(tempRoot, 'home');
    fs.mkdirSync(tempHome, { recursive: true });

    const userDataPath = path.join(tempRoot, 'userdata');
    fs.mkdirSync(userDataPath, { recursive: true });

    const originalHome = process.env.HOME;
    const originalUserProfile = process.env.USERPROFILE;
    process.env.HOME = tempHome;
    process.env.USERPROFILE = tempHome;
    process.env.AGLIT_USER_DATA_PATH = userDataPath;
    process.env.AGLIT_AI_PATH = process.cwd();

    const agentId = 'software-engineer-agent';
    const agentConfig: AgentConfig = {
      id: agentId,
      name: 'Software Engineer Agent',
      shortDescription: 'Test agent',
      systemPrompt: 'Test prompt',
      toolIds: ['p1_system_get_system_prompt'],
      categories: ['Test'],
    };

    const agentManagementServiceStub = {
      getAgent: jest.fn(async () => agentConfig),
    } as unknown as AgentManagementService;

    const terminalProfileServiceStub = {
      getProfile: jest.fn(async () => null),
    } as unknown as TerminalProfileService;

    const agentMemoryServiceStub = {
      recordInvocation: jest.fn(),
    } as unknown as AgentMemoryService;

    const providerRunner = new ProviderProcessManagerService();
    const providerService = new ChatOrchestratorService(
      agentManagementServiceStub,
      terminalProfileServiceStub,
      agentMemoryServiceStub,
      providerRunner
    );

    const sessionPath = fs.mkdtempSync(path.join(tempRoot, 'session-'));
    const sessionId = 'test-session';

    let capturedArgs: string[] = [];
    const spawnInvocationMock = jest.fn((options: any) => {
      capturedArgs = Array.isArray(options.args) ? [...options.args] : [];
      return {
        provider: options.provider,
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
        onExit: () => {},
        onError: () => {},
        kill: () => {},
        cleanup: async () => {
          await options.cleanupFn();
        },
        displayCommand: options.displayCommand,
        requiresContainer: false,
      };
    });

    (providerRunner as unknown as { spawnInvocation: typeof spawnInvocationMock }).spawnInvocation =
      spawnInvocationMock;

    try {
      const handle = await providerService.startInvocation({
        provider: 'codex',
        agentId,
        sessionId,
        sessionPath,
        prompt: 'Say hello',
      });

      expect(
        capturedArgs.some(arg => typeof arg === 'string' && arg.includes('tools.bash.enabled=false'))
      ).toBe(true);
      expect(
        capturedArgs.some(
          arg => typeof arg === 'string' && arg.includes('experimental_use_unified_exec_tool=false')
        )
      ).toBe(true);
      expect(
        capturedArgs.some(
          arg => typeof arg === 'string' && arg.includes('exec_command.enabled=false')
        )
      ).toBe(true);
      expect(
        capturedArgs.some(arg => typeof arg === 'string' && arg.includes('shell.enabled=false'))
      ).toBe(true);
      expect(
        capturedArgs.some(
          arg =>
            typeof arg === 'string' &&
            arg.includes('shell_environment_policy.inherit="none"')
        )
      ).toBe(true);
      expect(
        capturedArgs.some(
          arg => typeof arg === 'string' && arg.includes('experimental_use_exec_command_tool=false')
        )
      ).toBe(true);

      const configPath = path.join(sessionPath, '.codex-home', '.codex', 'config.toml');
      expect(fs.existsSync(configPath)).toBe(true);

      const configContent = fs.readFileSync(configPath, 'utf8');
      expect(configContent).toContain('[tools.command]');
      expect(configContent).toContain('[tools.exec]');
      expect(configContent).toContain('[tools.bash]');
      expect(configContent).toMatch(/tools\.bash]\s*enabled = false/);
      expect(configContent).toMatch(/tools\.command]\s*enabled = false/);
      expect(configContent).toMatch(/tools\.exec]\s*enabled = false/);
      expect(configContent).toMatch(/experimental_use_unified_exec_tool = false/);
      expect(configContent).toContain('[exec_command]');
      expect(configContent).toMatch(/exec_command]\s*enabled = false/);
      expect(configContent).toContain('[shell]');
      expect(configContent).toMatch(/shell]\s*enabled = false/);
      expect(configContent).toContain('[shell_environment_policy]');
      expect(configContent).toMatch(/inherit = "none"/);
      expect(configContent).toMatch(/experimental_use_exec_command_tool = false/);

      await handle.cleanup();
      expect(spawnInvocationMock).toHaveBeenCalled();
      const [[spawnOptions]] = spawnInvocationMock.mock.calls as [[any]];
      expect(spawnOptions.command).toBe(PathManager.getNodeExecutablePath());
    } finally {
      process.env.HOME = originalHome;
      process.env.USERPROFILE = originalUserProfile;
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
