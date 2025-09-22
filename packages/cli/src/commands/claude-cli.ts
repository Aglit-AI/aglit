import { BaseCommandHandler } from './base-handler';

export class ClaudeCliHandler extends BaseCommandHandler {
  async execute(agentId: string): Promise<void> {
    this.log(`Configuring Claude CLI for agent: ${agentId}`);

    // Step 1: Check if Claude CLI is available
    await this.checkClaudeCli();

    // Step 2: Remove all existing MCP servers (more robust than just aglit- prefixed)
    await this.removeExistingServers();

    // Step 3: Add this agent with bundled Node.js
    await this.addAgentServer(agentId);

    // Step 4: Verify configuration
    await this.verifyConfiguration(agentId);

    // Step 5: Start Claude CLI with the configured agent (if auto-start is enabled)
    if (this.autoStart) {
      await this.startClaudeCli(agentId);
    } else {
      console.log('\n💡 Claude CLI configured but not started (--no-start flag used)');
      console.log(`   To start Claude CLI manually, run: claude`);
      console.log(`   Your agent "${this.generateServerName(agentId)}" will be available automatically`);
    }
  }

  private async checkClaudeCli(): Promise<void> {
    try {
      await this.runCommand('claude --version', 'Checking Claude CLI availability');
      this.log('Claude CLI is available');
    } catch (error) {
      throw new Error(
        'Claude CLI not found. Please install Claude CLI 0.3.0+ and enable MCP beta in Anthropic settings.'
      );
    }
  }

  private async removeExistingServers(): Promise<void> {
    this.log('Removing existing aglit MCP servers for clean setup');

    try {
      // Get list of existing aglit-prefixed servers and remove them only
      const listCommand = `claude mcp list | awk 'NR>1 && $1 ~ /:$/ {gsub(/:$/, "", $1); print $1}' | grep "^aglit-" | while read -r server; do
  claude mcp remove "$server"
done`;

      await this.runCommand(listCommand, 'Removing existing aglit MCP servers');
      this.log('Successfully removed existing aglit MCP servers');
    } catch (error) {
      this.warn('Failed to remove existing aglit servers (this may be normal if no aglit servers exist)');
    }
  }

  private async addAgentServer(agentId: string): Promise<void> {
    const serverName = this.generateServerName(agentId);
    const nodeExecutable = this.installationInfo.nodeExecutablePath || 'node';
    const mcpServerPath = this.installationInfo.mcpStandalonePath ||
      this.installationInfo.mcpStandaloneRelativePath ||
      'node_modules/@aglit-ai/api/dist/standalone/mcp-stdio-server.js';

    this.log(`Adding agent server: ${serverName}`);
    this.log(`Using Node.js: ${nodeExecutable}`);
    this.log(`Using MCP server: ${mcpServerPath}`);

    if (this.additionalArgs.length > 0) {
      this.log(`Additional Claude CLI arguments: ${this.additionalArgs.join(' ')}`);
    }

    const baseCommand = `claude mcp add ${serverName} "${nodeExecutable}" -- "${mcpServerPath}" --agent-id ${agentId}`;
    const addCommand = this.appendAdditionalArgs(baseCommand);

    await this.runCommand(addCommand, `Adding agent ${agentId} as ${serverName}`);
    this.log(`Successfully added agent server: ${serverName}`);
  }

  private async verifyConfiguration(agentId: string): Promise<void> {
    const serverName = this.generateServerName(agentId);

    try {
      const listOutput = await this.runCommand('claude mcp list', 'Verifying configuration');

      if (listOutput.includes(serverName)) {
        this.log(`✅ Agent ${agentId} successfully configured as ${serverName}`);
      } else {
        this.warn(`Agent ${agentId} may not be properly configured. Check 'claude mcp list' output.`);
      }
    } catch (error) {
      this.warn('Could not verify configuration (Claude CLI may still be working)');
    }

    // Provide usage instructions
    console.log('\n📋 Usage Instructions:');
    console.log('  1. Make sure Claude CLI MCP beta is enabled in Anthropic settings');
    console.log('  2. Run commands from the project directory for proper path resolution');
    console.log(`  3. The agent is now available as "${serverName}" in Claude CLI`);
    console.log('  4. Test with: claude mcp list');
  }

  private async startClaudeCli(agentId: string): Promise<void> {
    const serverName = this.generateServerName(agentId);

    // Build the Claude CLI command - since we configured the MCP server with 'claude mcp add',
    // Claude CLI will automatically use it. We can optionally restrict to specific tools.
    const baseCommand = `claude`;
    const command = this.appendAdditionalArgs(baseCommand);

    console.log('\n🚀 Starting Claude CLI with configured agent...');
    console.log(`📡 MCP Server: ${serverName}`);
    console.log(`🎯 Agent: ${agentId}`);
    if (this.additionalArgs.length > 0) {
      console.log(`📝 Additional arguments: ${this.additionalArgs.join(' ')}`);
    }
    console.log('🔍 Command to execute:');
    console.log(`   ${command}`);

    if (this.dryRun) {
      console.log('\n🔍 [Dry Run] Would start Claude CLI with the above configuration');
      console.log('💡 To actually start Claude CLI, run without --dry-run flag');
      return;
    }

    if (this.oneShot) {
      if (typeof this.oneShot === 'string') {
        console.log('\n⚡ One-shot mode: Executing command with configured agent...');
        await this.executeOneShot(command, this.oneShot);
        return;
      } else {
        console.log('\n⚡ One-shot mode: Claude CLI configured but not started interactively');
        console.log('💡 To start Claude CLI manually when ready, run:');
        console.log(`   ${command}`);
        console.log(`🎯 Your agent "${serverName}" is ready and configured`);
        return;
      }
    }

    console.log('\n📋 Starting Claude CLI:');
    console.log('  • Claude CLI will start with your configured agent');
    console.log('  • You can ask "what tools do you have access to" to test the integration');
    console.log('  • Use Ctrl+C to exit Claude CLI when done');
    console.log('  • Your agent tools will be available during the session');

    try {
      // Use spawn to start Claude CLI interactively
      const { spawn } = require('child_process');
      const commandParts = command.split(' ');
      const claudeProcess = spawn(commandParts[0], commandParts.slice(1), {
        stdio: 'inherit',
        cwd: this.installationInfo.appInstallationPath
      });

      claudeProcess.on('close', (code: number) => {
        if (code === 0) {
          console.log('\n✅ Claude CLI session ended successfully');
        } else {
          console.log(`\n⚠️  Claude CLI session ended with code ${code}`);
        }
      });

      claudeProcess.on('error', (error: Error) => {
        console.error('\n❌ Failed to start Claude CLI:', error.message);
        console.error('💡 Make sure Claude CLI is properly installed and configured');
      });

    } catch (error) {
      console.error('\n❌ Failed to start Claude CLI:', error instanceof Error ? error.message : error);
      console.error('💡 Alternative: Run the command manually:');
      console.error(`   ${command}`);
    }
  }

  async executeDirectly(): Promise<void> {
    this.log('Executing Claude CLI directly without agent configuration');

    // Step 1: Check if Claude CLI is available
    await this.checkClaudeCli();

    if (typeof this.oneShot === 'string') {
      // Execute one-shot command directly
      console.log('\n⚡ One-shot mode: Executing command with Claude CLI...');
      await this.executeOneShot('claude', this.oneShot);
    } else if (this.autoStart && !this.oneShot) {
      // Start Claude CLI interactively
      await this.startClaudeDirectly();
    } else {
      console.log('\n💡 Claude CLI is available. To start manually, run: claude');
    }
  }

  private async executeOneShot(baseCommand: string, userCommand: string): Promise<void> {
    console.log(`📝 User command: "${userCommand}"`);

    if (this.dryRun) {
      console.log('\n🔍 [Dry Run] Would execute one-shot command with Claude CLI');
      console.log(`   Base command: ${baseCommand}`);
      console.log(`   User command: ${userCommand}`);
      return;
    }

    try {
      // Use spawn to run Claude CLI with the user's command
      const { spawn } = require('child_process');
      const commandParts = baseCommand.split(' ');

      console.log('\n🚀 Executing command with Claude CLI...');

      const claudeProcess = spawn(commandParts[0], commandParts.slice(1), {
        stdio: ['pipe', 'pipe', 'inherit'],
        cwd: this.installationInfo.appInstallationPath
      });

      // Send the user command to Claude CLI
      claudeProcess.stdin.write(userCommand + '\n');
      claudeProcess.stdin.end();

      let output = '';
      claudeProcess.stdout.on('data', (data: Buffer) => {
        const text = data.toString();
        output += text;
        process.stdout.write(text);
      });

      await new Promise<void>((resolve, reject) => {
        claudeProcess.on('close', (code: number) => {
          if (code === 0) {
            console.log('\n✅ One-shot command completed successfully');
            resolve();
          } else {
            reject(new Error(`Claude CLI exited with code ${code}`));
          }
        });

        claudeProcess.on('error', (error: Error) => {
          reject(new Error(`Failed to execute command: ${error.message}`));
        });
      });

    } catch (error) {
      console.error('\n❌ Failed to execute one-shot command:', error instanceof Error ? error.message : error);
      throw error;
    }
  }

  private async startClaudeDirectly(): Promise<void> {
    const baseCommand = `claude`;
    const command = this.appendAdditionalArgs(baseCommand);

    console.log('\n🚀 Starting Claude CLI directly...');
    console.log('🔍 Command to execute:');
    console.log(`   ${command}`);

    try {
      // Use spawn to start Claude CLI interactively
      const { spawn } = require('child_process');
      const commandParts = command.split(' ');
      const claudeProcess = spawn(commandParts[0], commandParts.slice(1), {
        stdio: 'inherit',
        cwd: this.installationInfo.appInstallationPath
      });

      claudeProcess.on('close', (code: number) => {
        if (code === 0) {
          console.log('\n✅ Claude CLI session ended successfully');
        } else {
          console.log(`\n⚠️  Claude CLI session ended with code ${code}`);
        }
      });

      claudeProcess.on('error', (error: Error) => {
        console.error('\n❌ Failed to start Claude CLI:', error.message);
        console.error('💡 Make sure Claude CLI is properly installed and configured');
      });

    } catch (error) {
      console.error('\n❌ Failed to start Claude CLI:', error instanceof Error ? error.message : error);
      console.error('💡 Alternative: Run the command manually:');
      console.error(`   ${command}`);
    }
  }
}
