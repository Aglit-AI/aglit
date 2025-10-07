import { CLITestHelper, TEST_AGENTS, TEST_APPLICATIONS, COMMON_ADDITIONAL_ARGS } from './shared/cli-test-helpers';
import { MOCK_CLI_RESPONSES, EXPECTED_TOOL_NAMES } from './shared/mock-cli-responses';

describe('Grok CLI Integration', () => {
  const testAgent = TEST_AGENTS.AGENT_BUILDER;
  const application = TEST_APPLICATIONS.GROK_CLI;

  beforeAll(() => {
    // Ensure the CLI is built
    expect(CLITestHelper.getTestInstallationInfo()).toBeDefined();
  });

  describe('Basic CLI Configuration', () => {
    test('should execute Grok CLI configuration in dry-run mode', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true,
        verbose: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('🚀 [Aglit CLI] Configuring grok-cli');
      expect(result.stdout).toContain('🚧 Grok CLI Integration - Coming Soon');
    });

    test('should provide clear "coming soon" messaging', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('Grok CLI integration is coming soon');
      expect(result.stdout).toContain('xAI has not released');
      expect(result.stdout).toContain('official MCP tooling or CLI tools for Grok');
    });

    test('should explain current limitations', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('📋 What to expect:');
      expect(result.stdout).toContain('xAI will likely release official CLI tools');
      expect(result.stdout).toContain('MCP integration may be added to Grok platform');
      expect(result.stdout).toContain('This CLI will be updated when Grok tools become available');
    });
  });

  describe('Alternative Suggestions', () => {
    test('should suggest alternative approaches', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('🔄 Alternative approaches:');
      expect(result.stdout).toContain('Use Grok via web interface at https://grok.x.ai');
      expect(result.stdout).toContain('Use xAI API directly with custom integration');
      expect(result.stdout).toContain('Wait for official xAI developer tools release');
    });

    test('should recommend other CLI applications', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('📡 For now, consider using:');
      expect(result.stdout).toContain(`aglit -a ${testAgent} -app claude-cli`);
      expect(result.stdout).toContain(`aglit -a ${testAgent} -app gemini-cli`);
      expect(result.stdout).toContain(`aglit -a ${testAgent} -app codex-cli`);
    });
  });

  describe('Argument Pass-Through Support', () => {
    test('should acknowledge additional arguments for future use', async () => {
      const additionalArgs = COMMON_ADDITIONAL_ARGS.GROK.join(' ');
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true,
        additionalArgs,
        verbose: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('📝 Your additional arguments');
      expect(result.stdout).toContain('will be supported when Grok CLI becomes available');
      expect(result.stdout).toContain(additionalArgs);
    });

    test('should work without additional arguments', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('Grok CLI integration is coming soon');
      expect(result.stdout).not.toContain('📝 Your additional arguments');
    });

    test('should handle complex argument strings', async () => {
      const complexArgs = '--model grok-2 --temperature 0.8 --max-tokens 2000 --custom-flag';
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true,
        additionalArgs: complexArgs,
        verbose: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('📝 Your additional arguments');
      expect(result.stdout).toContain(complexArgs);
      expect(result.stdout).toContain('will be supported when Grok CLI becomes available');
    });
  });

  describe('No Action Taken Confirmation', () => {
    test('should confirm no action was taken in dry-run mode', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('⏳ This command completed successfully but no action was taken');
      expect(result.stdout).toContain('Check back in future releases for Grok CLI support');
    });

    test('should confirm no action was taken in regular mode', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('⏳ This command completed successfully but no action was taken');
      expect(result.stdout).toContain('Check back in future releases for Grok CLI support');
    });
  });

  describe('Future Compatibility', () => {
    test('should set expectations for future Grok CLI support', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('📋 What to expect:');
      expect(result.stdout).toContain('xAI will likely release official CLI tools in the future');
      expect(result.stdout).toContain('This CLI will be updated when Grok tools become available');
    });

    test('should maintain consistent messaging across different agents', async () => {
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
        expect(result.stdout).toContain('Grok CLI integration is coming soon');
        expect(result.stdout).toContain(`aglit -a ${agent} -app claude-cli`);
        expect(result.stdout).toContain(`aglit -a ${agent} -app gemini-cli`);
        expect(result.stdout).toContain(`aglit -a ${agent} -app codex-cli`);
      }
    });
  });

  describe('Error Handling', () => {
    test('should not fail even though no real action is taken', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application
      });

      expect(result.success).toBe(true);
      expect(CLITestHelper.parseOutputForSuccess(result.stdout)).toBe(true);
    });

    test('should handle special characters in agent ID', async () => {
      const specialAgent = 'test-agent@special#chars';
      const result = await CLITestHelper.executeCLI({
        agent: specialAgent,
        application,
        dryRun: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain(`aglit -a ${specialAgent} -app claude-cli`);
    });
  });

  describe('Tool Availability Context', () => {
    test('should explain that tool availability will be supported in future', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('MCP integration may be added to Grok platform');

      // Since Grok CLI is not available, we can't test actual tool availability
      // But we should ensure the message indicates future support
      expect(result.stdout).toContain('coming soon') ||
             expect(result.stdout).toContain('future') ||
             expect(result.stdout).toContain('when Grok tools become available');
    });

    test('should suggest using other CLIs for immediate tool access', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('📡 For now, consider using:');

      // The suggestions should include other working CLI applications
      expect(result.stdout).toContain('claude-cli');
      expect(result.stdout).toContain('gemini-cli');
      expect(result.stdout).toContain('codex-cli');
    });
  });

  describe('Verbose Output', () => {
    test('should provide standard verbose information', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true,
        verbose: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('Starting with options:');
      expect(result.stdout).toContain('Grok CLI integration requested for agent:');
    });

    test('should be consistent between verbose and non-verbose modes', async () => {
      const verboseResult = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true,
        verbose: true
      });

      const normalResult = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true,
        verbose: false
      });

      expect(verboseResult.success).toBe(true);
      expect(normalResult.success).toBe(true);

      // Both should contain the main coming soon message
      expect(verboseResult.stdout).toContain('Grok CLI integration is coming soon');
      expect(normalResult.stdout).toContain('Grok CLI integration is coming soon');
    });
  });

  describe('CLI Success Completion', () => {
    test('should complete with success status', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application,
        dryRun: true
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toContain('✅ [Aglit CLI] Successfully configured grok-cli');
    });

    test('should complete without errors', async () => {
      const result = await CLITestHelper.executeCLI({
        agent: testAgent,
        application
      });

      expect(result.success).toBe(true);
      const errors = CLITestHelper.parseOutputForErrors(result.stdout);
      expect(errors.length).toBe(0);
    });
  });
});