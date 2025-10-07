import { BaseCommandHandler } from './base-handler';

export class GeminiCliHandler extends BaseCommandHandler {
  protected provider = 'gemini';

  async execute(agentId: string): Promise<void> {
    this.log(`Configuring Gemini CLI for agent: ${agentId}`);

    // Step 1: Check if Gemini CLI is available
    await this.checkGeminiCli();

    // Step 2: Get or configure MCP server name
    const serverName = await this.getOrConfigureServerName(agentId);

    // Step 3: Start Gemini CLI with restricted server
    await this.startGeminiCli(serverName);
  }

  private async checkGeminiCli(): Promise<void> {
    try {
      await this.runCommand('gemini --version', 'Checking Gemini CLI availability');
      this.log('Gemini CLI is available');
    } catch (error) {
      throw new Error(
        'Gemini CLI not found. Please install with: npm install -g @google-ai/generative-ai-cli'
      );
    }
  }

  private async getOrConfigureServerName(agentId: string): Promise<string> {
    const defaultServerName = this.generateServerName(agentId);

    try {
      // Check if MCP servers are configured
      const listOutput = await this.runCommand('gemini mcp list', 'Checking existing MCP servers');

      // Parse the output to find our server or any available server
      const lines = listOutput.split('\n');
      const serverLines = lines.filter(line => line.trim() && !line.includes('Server Name'));

      if (serverLines.length === 0) {
        this.warn('No MCP servers configured for Gemini CLI');
        console.log('\n📋 MCP Server Configuration Required:');
        console.log('  You need to configure an MCP server first.');
        console.log('  Please refer to Gemini CLI documentation for MCP server setup.');
        console.log(`  Expected server name: ${defaultServerName}`);
        return defaultServerName;
      }

      // Look for our specific server first
      const ourServerLine = serverLines.find(line => line.includes(defaultServerName));
      if (ourServerLine) {
        this.log(`Found configured server: ${defaultServerName}`);
        return defaultServerName;
      }

      // Use the first available server if ours isn't found
      const firstServer = serverLines[0].trim().split(/\s+/)[0];
      this.log(`Using available server: ${firstServer}`);
      this.warn(`Agent-specific server ${defaultServerName} not found, using ${firstServer}`);

      return firstServer;
    } catch (error) {
      this.warn('Could not check MCP server configuration');
      return defaultServerName;
    }
  }

  private async startGeminiCli(serverName: string): Promise<void> {
    const baseCommand = `gemini --allowed-mcp-server-names ${serverName}`;
    const command = this.appendAdditionalArgs(baseCommand);

    console.log('\n🚀 Starting Gemini CLI with MCP server restriction...');
    console.log(`📡 Allowed MCP server: ${serverName}`);
    if (this.additionalArgs.length > 0) {
      console.log(`📝 Additional arguments: ${this.additionalArgs.join(' ')}`);
    }
    console.log('🔍 Command to execute:');
    console.log(`   ${command}`);

    if (this.dryRun) {
      this.log('Dry run mode - not actually starting Gemini CLI');
      return;
    }

    console.log('\n📋 Instructions:');
    console.log('  1. The command above will start Gemini CLI');
    console.log('  2. Only the specified MCP server will be available');
    console.log('  3. Use Ctrl+C to exit when done');
    console.log('  4. Make sure your MCP server is running before starting');

    // In non-dry-run mode, we would execute this command, but it's interactive
    // So we'll show the command instead and let the user run it
    if (!this.dryRun) {
      console.log('\n🎯 Run this command manually:');
      console.log(`   ${command}`);
    }
  }

  async executeDirectly(): Promise<void> {
    this.log('Executing Gemini CLI directly without agent configuration');

    // For now, just log that direct execution is not fully implemented
    console.log('\n💡 Direct Gemini CLI execution is not yet fully implemented');
    console.log('   This provider currently requires agent configuration');
    console.log('   Please use: aglit -a <agent-id> -p gemini');
  }
}
