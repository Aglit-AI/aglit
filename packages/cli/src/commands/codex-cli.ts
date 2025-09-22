import { BaseCommandHandler } from './base-handler';

export class CodexCliHandler extends BaseCommandHandler {
  async execute(agentId: string): Promise<void> {
    this.log(`Configuring OpenAI CLI (Codex) for agent: ${agentId}`);

    // Step 1: Check if OpenAI CLI is available
    await this.checkOpenAiCli();

    // Step 2: Check API key
    await this.checkApiKey();

    // Step 3: Generate and execute OpenAI CLI command
    await this.executeOpenAiCommand(agentId);
  }

  private async checkOpenAiCli(): Promise<void> {
    try {
      await this.runCommand('openai --version', 'Checking OpenAI CLI availability');
      this.log('OpenAI CLI is available');
    } catch (error) {
      throw new Error(
        'OpenAI CLI not found. Please install with: pip install openai-cli'
      );
    }
  }

  private async checkApiKey(): Promise<void> {
    const apiKey = process.env.OPENAI_API_KEY;

    if (!apiKey) {
      throw new Error(
        'OPENAI_API_KEY environment variable not set. Please set your OpenAI API key.'
      );
    }

    this.log('OpenAI API key found');
  }

  private async executeOpenAiCommand(agentId: string): Promise<void> {
    const serverName = this.generateServerName(agentId);
    const localMcpUrl = `http://localhost:8081/${agentId}/mcp`;

    // Determine the input command
    let inputCommand = "List the tools you can call.";
    if (typeof this.oneShot === 'string') {
      inputCommand = this.oneShot;
    }

    // Build the OpenAI CLI command with MCP tools
    const toolsJson = JSON.stringify([{
      type: "mcp",
      name: serverName,
      server: {
        url: localMcpUrl,
        transport: "http"
      }
    }]);

    const baseCommand = `openai responses create --model gpt-4o-mini --input "${inputCommand}" --tools '${toolsJson}'`;
    const command = this.appendAdditionalArgs(baseCommand);

    console.log('\n🚀 Executing OpenAI CLI with MCP tool integration...');
    console.log(`📡 MCP Server: ${serverName}`);
    console.log(`🔗 MCP URL: ${localMcpUrl}`);
    console.log(`📝 Input: "${inputCommand}"`);

    if (this.additionalArgs.length > 0) {
      console.log(`📝 Additional arguments: ${this.additionalArgs.join(' ')}`);
    }

    if (this.verbose) {
      console.log('\n🔍 Full command:');
      console.log(command);
    }

    try {
      const result = await this.runCommand(
        command,
        'Executing OpenAI CLI with MCP tools'
      );

      console.log('\n✅ OpenAI CLI Response:');
      console.log(result);

    } catch (error) {
      if (error instanceof Error && error.message.includes('localhost:8081')) {
        throw new Error(
          'Failed to connect to local MCP server. Please ensure:\n' +
          '  1. The Aglit AI desktop app is running\n' +
          '  2. The agent is properly configured\n' +
          '  3. The MCP server is accessible at http://localhost:8081'
        );
      }
      throw error;
    }

    if (typeof this.oneShot !== 'string') {
      console.log('\n📋 Usage Instructions:');
      console.log('  1. The command above demonstrates MCP tool integration');
      console.log('  2. You can modify the --input parameter for different prompts');
      console.log('  3. The MCP tools from your agent are now available to OpenAI');
      console.log(`  4. Make sure the agent server is running at ${localMcpUrl}`);
    }
  }

  async executeDirectly(): Promise<void> {
    this.log('Executing OpenAI CLI (Codex) directly without agent configuration');

    // Step 1: Check if OpenAI CLI is available
    await this.checkOpenAiCli();

    // Step 2: Check API key
    await this.checkApiKey();

    // Step 3: Execute command directly
    if (typeof this.oneShot === 'string') {
      console.log('\n⚡ One-shot mode: Executing command with OpenAI CLI...');
      await this.executeDirectCommand(this.oneShot);
    } else {
      console.log('\n💡 OpenAI CLI is available for direct use');
      console.log('   Use --one-shot "your command" to execute a specific command');
      console.log('   Example: aglit -p codex --one-shot "Explain how to use React hooks"');
    }
  }

  private async executeDirectCommand(userCommand: string): Promise<void> {
    const baseCommand = `openai responses create --model gpt-4o-mini --input "${userCommand}"`;
    const command = this.appendAdditionalArgs(baseCommand);

    console.log(`📝 User command: "${userCommand}"`);

    if (this.verbose) {
      console.log('\n🔍 Full command:');
      console.log(command);
    }

    try {
      const result = await this.runCommand(
        command,
        'Executing OpenAI CLI command'
      );

      console.log('\n✅ OpenAI CLI Response:');
      console.log(result);

    } catch (error) {
      console.error('\n❌ Failed to execute OpenAI CLI command:', error instanceof Error ? error.message : error);
      throw error;
    }
  }
}