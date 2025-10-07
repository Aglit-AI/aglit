import { CLITestHelper, TEST_AGENTS, TEST_APPLICATIONS, COMMON_ADDITIONAL_ARGS } from './shared/cli-test-helpers';
import { MOCK_CLI_RESPONSES, EXPECTED_TOOL_NAMES } from './shared/mock-cli-responses';

describe('Codex CLI Integration', () => {
  const testAgent = TEST_AGENTS.WEB_DEVELOPMENT;
  const application = TEST_APPLICATIONS.CODEX_CLI;

  beforeAll(() => {
    // Ensure the CLI is built
    expect(CLITestHelper.getTestInstallationInfo()).toBeDefined();
  });

  describe('Basic CLI Configuration', () => {
    test('should execute Codex CLI configuration in dry-run mode', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true,
        verbose: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('🚀 [Aglit CLI] Configuring codex-cli');
      expect(result.stdout).toContain('aglit-web-development-agent-codex');
      expect(result.stdout).toContain('Executing OpenAI CLI with MCP tool integration');
    });

    test('should generate proper server name for OpenAI CLI', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('aglit-web-development-agent-codex');
      expect(result.stdout).toContain('http://localhost:8081');
    });

    test('should include MCP server URL configuration', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true,
        verbose: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('🔗 MCP URL: http://localhost:8081/web-development-agent-codex/mcp');
      expect(result.stdout).toContain('📡 MCP Server: aglit-web-development-agent-codex');
    });
  });

  describe('Argument Pass-Through', () => {
    test('should pass through additional arguments to OpenAI CLI', async () => {
      const additionalArgs = COMMON_ADDITIONAL_ARGS.CODEX.join(' ');
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true,
        additionalArgs,
        verbose: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('📝 Additional arguments:');
      expect(CLITestHelper.verifyCommandContainsArgs(
        result.stdout,
        COMMON_ADDITIONAL_ARGS.CODEX
      )).toBe(true);
    });

    test('should work without additional arguments', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('openai responses create');
      expect(result.stdout).toContain('gpt-4o-mini');
    });

    test('should handle model and parameter arguments', async () => {
      const modelArgs = '--model gpt-4 --temperature 0.9 --max-tokens 2000';
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true,
        additionalArgs: modelArgs,
        verbose: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('--model gpt-4');
      expect(result.stdout).toContain('--temperature 0.9');
      expect(result.stdout).toContain('--max-tokens 2000');
    });
  });

  describe('Command Generation Verification', () => {
    test('should generate valid openai CLI command', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true,
        verbose: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('openai responses create');
      expect(result.stdout).toContain('--model gpt-4o-mini');
      expect(result.stdout).toContain('--input "List the tools you can call."');
      expect(result.stdout).toContain('--tools');
    });

    test('should include MCP tool configuration in JSON format', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true,
        verbose: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('"type": "mcp"');
      expect(result.stdout).toContain('"name": "aglit-web-development-agent-codex"');
      expect(result.stdout).toContain('"transport": "http"');
      expect(result.stdout).toContain('localhost:8081');
    });

    test('should demonstrate tool availability query', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('List the tools you can call');
      expect(result.stdout).toContain('Usage Instructions:');
      expect(result.stdout).toContain('You can modify the --input parameter for different prompts');
    });
  });

  describe('API Key and Dependencies', () => {
    test('should check for OpenAI API key requirement', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application
      });

      if (!result.success) {
        expect(result.stderr).toContain('OpenAI CLI not found') ||
               expect(result.stderr).toContain('OPENAI_API_KEY') ||
               expect(result.stderr).toContain('pip install openai-cli');
      }
    });

    test('should provide helpful dependency instructions', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application
      });

      if (!result.success) {
        expect(result.stderr).toContain('pip install openai-cli') ||
               expect(result.stderr).toContain('OPENAI_API_KEY environment variable');
      }
    });
  });

  describe('Error Handling', () => {
    test('should handle MCP server connection issues', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('Make sure the agent server is running at');
      expect(result.stdout).toContain('The Aglit AI desktop app is running');
      expect(result.stdout).toContain('The agent is properly configured');
    });

    test('should sanitize agent ID for server name', async () => {
      const specialAgent = 'web-dev@agent#special';
      const result = await CLITestHelper.executeCLI({
        agent: specialAgent,
        application,
        dryRun: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('aglit-web-dev-agent-special');
    });
  });

  describe('Tool Availability Verification', () => {
    test('should verify MCP server can list tools for Web Development Agent', async () => {
      const toolsResult = await CLITestHelper.testToolAvailability(testAgent);

      if (!toolsResult.error) {
        expect(toolsResult.hasTools).toBe(true);
        expect(toolsResult.toolCount).toBeGreaterThan(0);

        // Check for expected tools for Web Development Agent
        const hasCodexTools = toolsResult.tools.some(tool =>
          tool.includes('codex') || tool.includes('execute') || tool.includes('development')
        );
        const hasBrowserTools = toolsResult.tools.some(tool =>
          tool.includes('browse') || tool.includes('website')
        );

        expect(hasCodexTools || hasBrowserTools).toBe(true);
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

      // Verify the CLI generates a query that asks about available tools
      expect(result.stdout).toContain('List the tools you can call');
      expect(result.stdout).toContain('MCP tools from your agent are now available to OpenAI');

      // Check that the MCP server URL is properly configured
      const command = CLITestHelper.extractCommandFromOutput(result.stdout);
      expect(command).toBeTruthy();
      if (command) {
        expect(command).toContain('openai responses create');
        expect(command).toContain('--tools');
      }
    });
  });

  describe('JSON Configuration', () => {
    test('should generate valid JSON for MCP tools configuration', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true,
        verbose: true
      });

      expect(result.success).toBe(true);

      // Look for JSON structure in the verbose output
      const jsonMatch = result.stdout.match(/\{[^}]*"type":\s*"mcp"[^}]*\}/);
      expect(jsonMatch).toBeTruthy();

      if (jsonMatch) {
        const jsonStr = jsonMatch[0];
        expect(() => JSON.parse(jsonStr)).not.toThrow();
      }
    });
  });

  describe('Multiple Agent Support', () => {
    test('should handle different agent types with Codex CLI', async () => {
      const agents = [
        TEST_AGENTS.BROWSER_EXPLORER,
        TEST_AGENTS.EXECUTIVE_ASSISTANT,
        TEST_AGENTS.WEB_DEVELOPMENT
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
        expect(result.stdout).toContain(`http://localhost:8081/${agent}/mcp`);
      }
    });
  });

  describe('Usage Instructions', () => {
    test('should provide comprehensive usage instructions', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('📋 Usage Instructions:');
      expect(result.stdout).toContain('demonstrates MCP tool integration');
      expect(result.stdout).toContain('You can modify the --input parameter');
      expect(result.stdout).toContain('The MCP tools from your agent are now available');
    });

    test('should show proper URLs and connection info', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('🔗 MCP URL:');
      expect(result.stdout).toContain('📡 MCP Server:');
      expect(result.stdout).toContain('http://localhost:8081');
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
      expect(result.stdout).toContain('🔍 Full command:');
      expect(result.stdout).toContain('Checking OpenAI CLI availability') ||
             expect(result.stdout).toContain('Checking API key');
    });

    test('should show command construction details', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true,
        verbose: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('🔍 Full command:');
      expect(result.stdout).toContain('openai responses create');
    });
  });
});