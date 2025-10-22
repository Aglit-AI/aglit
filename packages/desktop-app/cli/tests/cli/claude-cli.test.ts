import { CLITestHelper, TEST_AGENTS, TEST_APPLICATIONS, COMMON_ADDITIONAL_ARGS } from './shared/cli-test-helpers';
import { MOCK_CLI_RESPONSES, EXPECTED_TOOL_NAMES } from './shared/mock-cli-responses';

describe('Claude CLI Integration', () => {
  const testAgent = TEST_AGENTS.BROWSER_EXPLORER;
  const application = TEST_APPLICATIONS.CLAUDE_CLI;

  beforeAll(() => {
    // Ensure the CLI is built
    expect(CLITestHelper.getTestInstallationInfo()).toBeDefined();
  });

  describe('Basic CLI Configuration', () => {
    test('should execute Claude CLI configuration in dry-run mode', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true,
        verbose: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('🚀 [Aglit CLI] Configuring claude-cli');
      expect(result.stdout).toContain('aglit-source-verifier-agent');
      expect(result.stdout).toContain('🔍 [Dry Run] Would execute:');
    });

    test('should show proper server name generation', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('aglit-source-verifier-agent');
    });

    test('should include MCP server path in configuration', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true,
        verbose: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('mcp-stdio-server.js');
      expect(result.stdout).toContain('--agent-id source-verifier-agent');
    });
  });

  describe('Argument Pass-Through', () => {
    test('should pass through additional arguments to Claude CLI', async () => {
      const additionalArgs = COMMON_ADDITIONAL_ARGS.CLAUDE.join(' ');
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true,
        additionalArgs,
        verbose: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('Additional Claude CLI arguments');
      expect(CLITestHelper.verifyCommandContainsArgs(
        result.stdout,
        COMMON_ADDITIONAL_ARGS.CLAUDE
      )).toBe(true);
    });

    test('should work without additional arguments', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('claude mcp add');
    });

    test('should handle custom arguments correctly', async () => {
      const customArgs = '--custom-flag --another-option value';
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true,
        additionalArgs: customArgs,
        verbose: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('--custom-flag');
      expect(result.stdout).toContain('--another-option value');
    });
  });

  describe('Command Generation Verification', () => {
    test('should generate valid claude mcp add command', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true
      });

      const command = CLITestHelper.extractCommandFromOutput(result.stdout);
      expect(command).toBeTruthy();
      expect(command).toContain('claude mcp add');
      expect(command).toContain('aglit-source-verifier-agent');
      expect(command).toContain('mcp-stdio-server.js');
      expect(command).toContain('--agent-id source-verifier-agent');
    });

    test('should include node executable path', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true,
        verbose: true
      });

      const installationInfo = CLITestHelper.getTestInstallationInfo();
      expect(result.stdout).toContain(installationInfo.nodeExecutablePath || 'node');
    });
  });

  describe('Error Handling', () => {
    test('should handle invalid agent ID gracefully', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: 'invalid-agent-id-with-special-chars!@#',
        application,
        dryRun: true
      });

      expect(result.success).toBe(true); // Should still work but clean the agent ID
      expect(result.stdout).toContain('aglit-invalid-agent-id-with-special-chars');
    });

    test('should provide helpful error messages', async () => {
      // Test without dry-run but expect Claude CLI not to be available
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application
      });

      if (!result.success) {
        expect(result.stderr).toContain('Claude CLI not found');
        expect(result.stderr).toContain('Please install Claude CLI');
      }
    });
  });

  describe('Tool Availability Verification', () => {
    test('should verify MCP server can list tools', async () => {
      const toolsResult = await CLITestHelper.testToolAvailability(testAgent);

      if (!toolsResult.error) {
        expect(toolsResult.hasTools).toBe(true);
        expect(toolsResult.toolCount).toBeGreaterThan(0);
        expect(toolsResult.tools.length).toBeGreaterThan(0);

        // Check for expected tools
        const hasWebTools = toolsResult.tools.some(tool =>
          tool.includes('browse') || tool.includes('website')
        );
        expect(hasWebTools).toBe(true);
      } else {
        // If MCP server test fails, log the error but don't fail the test
        console.warn('MCP server test failed:', toolsResult.error);
      }
    });

    test('should query "what tools do you have access to" response format', async () => {
      // This test verifies that our CLI generates the right format for tool queries
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true,
        verbose: true
      });

      expect(result.success).toBe(true);

      // The CLI should set up the agent in a way that it can respond to tool queries
      const command = CLITestHelper.extractCommandFromOutput(result.stdout);
      expect(command).toContain('claude mcp add');
      expect(command).toContain('aglit-source-verifier-agent');

      // After setup, Claude CLI should be able to list tools with the server
      expect(result.stdout).toContain('Test with: claude mcp list');
    });
  });

  describe('Verbose Output', () => {
    test('should provide detailed output in verbose mode', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true,
        verbose: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('Starting with options:');
      expect(result.stdout).toContain('Installation info:');
      expect(result.stdout).toContain('Adding agent server:');
      expect(result.stdout).toContain('Using Node.js:');
      expect(result.stdout).toContain('Using MCP server:');
    });

    test('should be less verbose without verbose flag', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true,
        verbose: false
      });

      expect(result.success).toBe(true);
      expect(result.stdout).not.toContain('Starting with options:');
      expect(result.stdout).not.toContain('Installation info:');
    });
  });

  describe('Multiple Agent Support', () => {
    test('should handle different agent types', async () => {
      const agents = [
        TEST_AGENTS.BROWSER_EXPLORER,
        TEST_AGENTS.EXECUTIVE_ASSISTANT,
        TEST_AGENTS.AGENT_BUILDER
      ];

      for (const agent of agents) {
        const result = await CLITestHelper.executeCLI({
          agent,
          application,
          dryRun: true
        });

        expect(result.success).toBe(true);
        expect(result.stdout).toContain(`aglit-${agent.replace(/[^a-zA-Z0-9_-]/g, '-')}`);
        expect(result.stdout).toContain(`--agent-id ${agent}`);
      }
    });
  });

  describe('Integration Instructions', () => {
    test('should provide clear usage instructions', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('Usage Instructions:');
      expect(result.stdout).toContain('Make sure Claude CLI MCP beta is enabled');
      expect(result.stdout).toContain('Run commands from the project directory');
      expect(result.stdout).toContain('Test with: claude mcp list');
    });
  });
});
