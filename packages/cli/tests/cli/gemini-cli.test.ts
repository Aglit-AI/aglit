import { CLITestHelper, TEST_AGENTS, TEST_APPLICATIONS, COMMON_ADDITIONAL_ARGS } from './shared/cli-test-helpers';
import { MOCK_CLI_RESPONSES, EXPECTED_TOOL_NAMES } from './shared/mock-cli-responses';

describe('Gemini CLI Integration', () => {
  const testAgent = TEST_AGENTS.EXECUTIVE_ASSISTANT;
  const application = TEST_APPLICATIONS.GEMINI_CLI;

  beforeAll(() => {
    // Ensure the CLI is built
    expect(CLITestHelper.getTestInstallationInfo()).toBeDefined();
  });

  describe('Basic CLI Configuration', () => {
    test('should execute Gemini CLI configuration in dry-run mode', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true,
        verbose: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('🚀 [Aglit CLI] Configuring gemini-cli');
      expect(result.stdout).toContain('aglit-executive-assistant-default');
      expect(result.stdout).toContain('Starting Gemini CLI with MCP server restriction');
    });

    test('should generate proper server name for Gemini CLI', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('aglit-executive-assistant-default');
      expect(result.stdout).toContain('--allowed-mcp-server-names');
    });

    test('should provide manual execution instructions', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('Run this command manually:');
      expect(result.stdout).toContain('gemini --allowed-mcp-server-names');
    });
  });

  describe('Argument Pass-Through', () => {
    test('should pass through additional arguments to Gemini CLI', async () => {
      const additionalArgs = COMMON_ADDITIONAL_ARGS.GEMINI.join(' ');
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true,
        additionalArgs,
        verbose: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('Additional arguments:');
      expect(CLITestHelper.verifyCommandContainsArgs(
        result.stdout,
        COMMON_ADDITIONAL_ARGS.GEMINI
      )).toBe(true);
    });

    test('should work without additional arguments', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('gemini --allowed-mcp-server-names');
    });

    test('should handle model selection arguments', async () => {
      const modelArgs = '--model gemini-pro --temperature 0.8';
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true,
        additionalArgs: modelArgs,
        verbose: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('--model gemini-pro');
      expect(result.stdout).toContain('--temperature 0.8');
    });
  });

  describe('Command Generation Verification', () => {
    test('should generate valid gemini command with MCP server restriction', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true
      });

      const command = CLITestHelper.extractCommandFromOutput(result.stdout);
      expect(command).toBeTruthy();
      expect(command).toContain('gemini');
      expect(command).toContain('--allowed-mcp-server-names');
      expect(command).toContain('aglit-executive-assistant-default');
    });

    test('should include additional arguments in final command', async () => {
      const additionalArgs = '--verbose --debug';
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true,
        additionalArgs
      });

      const command = CLITestHelper.extractCommandFromOutput(result.stdout);
      expect(command).toContain('--verbose');
      expect(command).toContain('--debug');
    });
  });

  describe('MCP Server Detection', () => {
    test('should handle missing MCP servers gracefully', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true,
        verbose: true
      });

      expect(result.success).toBe(true);
      // Should provide instructions even if no MCP servers are configured
      expect(result.stdout).toContain('MCP Server Configuration Required') ||
             expect(result.stdout).toContain('Using available server') ||
             expect(result.stdout).toContain('aglit-executive-assistant-default');
    });

    test('should provide configuration guidance', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('Instructions:') ||
             expect(result.stdout).toContain('MCP Server Configuration Required:') ||
             expect(result.stdout).toContain('Expected server name:');
    });
  });

  describe('Error Handling', () => {
    test('should handle Gemini CLI availability check', async () => {
      // Test without dry-run but expect Gemini CLI not to be available
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application
      });

      if (!result.success) {
        expect(result.stderr).toContain('Gemini CLI not found') ||
               expect(result.stderr).toContain('npm install -g @google-ai/generative-ai-cli');
      }
    });

    test('should sanitize agent ID for server name', async () => {
      const specialAgent = 'test-agent-with-special@chars#123';
      const result = await CLITestHelper.executeCLI({
        agent: specialAgent,
        application,
        dryRun: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('aglit-test-agent-with-special-chars-123');
    });
  });

  describe('Tool Availability Verification', () => {
    test('should verify MCP server can list tools for Executive Assistant', async () => {
      const toolsResult = await CLITestHelper.testToolAvailability(testAgent);

      if (!toolsResult.error) {
        expect(toolsResult.hasTools).toBe(true);
        expect(toolsResult.toolCount).toBeGreaterThan(0);

        // Check for expected tools for Executive Assistant
        const hasGoogleDriveTools = toolsResult.tools.some(tool =>
          tool.includes('google_drive') || tool.includes('drive')
        );
        const hasConversationTools = toolsResult.tools.some(tool =>
          tool.includes('conversation_complete')
        );

        expect(hasGoogleDriveTools || hasConversationTools).toBe(true);
      } else {
        console.warn('MCP server test failed:', toolsResult.error);
      }
    });

    test('should support "what tools do you have access to" workflow', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true,
        verbose: true
      });

      expect(result.success).toBe(true);

      // Verify the CLI sets up Gemini to use only the specific MCP server
      const command = CLITestHelper.extractCommandFromOutput(result.stdout);
      expect(command).toContain('--allowed-mcp-server-names');
      expect(command).toContain('aglit-executive-assistant-default');

      // This restricts Gemini to only use tools from our agent
      expect(result.stdout).toContain('Only the specified MCP server will be available');
    });
  });

  describe('Interactive Mode Instructions', () => {
    test('should provide clear interactive usage instructions', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('Instructions:');
      expect(result.stdout).toContain('The command above will start Gemini CLI');
      expect(result.stdout).toContain('Only the specified MCP server will be available');
      expect(result.stdout).toContain('Use Ctrl+C to exit when done');
      expect(result.stdout).toContain('Make sure your MCP server is running');
    });

    test('should show allowed MCP server in output', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('📡 Allowed MCP server:');
      expect(result.stdout).toContain('aglit-executive-assistant-default');
    });
  });

  describe('Multiple Agent Support', () => {
    test('should handle different agent types with Gemini CLI', async () => {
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
        const expectedServerName = `aglit-${agent.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
        expect(result.stdout).toContain(expectedServerName);
        expect(result.stdout).toContain('--allowed-mcp-server-names');
      }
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
      expect(result.stdout).toContain('Checking Gemini CLI availability') ||
             expect(result.stdout).toContain('Checking existing MCP servers');
    });

    test('should show additional arguments in verbose mode', async () => {
      const additionalArgs = '--model gemini-pro';
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true,
        additionalArgs,
        verbose: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('📝 Additional arguments:');
      expect(result.stdout).toContain('--model gemini-pro');
    });
  });
});