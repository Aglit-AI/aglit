#!/usr/bin/env node

import { Command } from 'commander';
import { PathManager } from './utils/path-manager';
import { ClaudeCliHandler } from './commands/claude-cli';
import { GeminiCliHandler } from './commands/gemini-cli';
import { CodexCliHandler } from './commands/codex-cli';
import { GrokCliHandler } from './commands/grok-cli';

const program = new Command();

// CLI Application handlers
const handlers: Record<string, any> = {
  'claude-cli': ClaudeCliHandler,
  'gemini-cli': GeminiCliHandler,
  'codex-cli': CodexCliHandler,
  'grok-cli': GrokCliHandler,
};

program
  .name('aglit')
  .description('Unified CLI tool for Aglit AI agent MCP server management (auto-rebuilding)')
  .version('0.1.0');

program
  .requiredOption('-a, --agent <agent-id>', 'Agent ID to configure')
  .requiredOption('-app, --application <app>', 'Application to configure (claude-cli, gemini-cli, codex-cli, grok-cli)')
  .option('--verbose', 'Enable verbose output')
  .option('--dry-run', 'Show what would be executed without running commands')
  .option('--no-start', 'Configure the CLI but do not start it automatically')
  .option('--args <args>', 'Additional arguments to pass through to the underlying CLI application')
  .action(async (options) => {
    const { agent, application, verbose, dryRun, args, start } = options;

    if (verbose) {
      console.log('🔧 [Aglit CLI] Starting with options:', { agent, application, dryRun });
    }

    // Validate application
    if (!handlers[application]) {
      console.error(`❌ Unsupported application: ${application}`);
      console.error(`   Supported applications: ${Object.keys(handlers).join(', ')}`);
      process.exit(1);
    }

    // Get installation info
    const installationInfo = {
      appInstallationPath: PathManager.getAppInstallationPath(),
      mcpStandalonePath: PathManager.getMCPStandalonePath(),
      mcpStandaloneRelativePath: PathManager.getMCPStandaloneRelativePath(),
      nodeExecutablePath: PathManager.getNodeExecutablePath(),
    };

    if (verbose) {
      console.log('📍 [Aglit CLI] Installation info:', installationInfo);
    }

    // Parse additional arguments if provided
    const additionalArgs = args ? args.split(' ').filter((arg: string) => arg.trim().length > 0) : [];

    if (verbose && additionalArgs.length > 0) {
      console.log('📝 [Aglit CLI] Additional arguments:', additionalArgs);
    }

    try {
      const Handler = handlers[application];
      const handler = new Handler({ installationInfo, verbose, dryRun, additionalArgs, autoStart: start });

      console.log(`🚀 [Aglit CLI] Configuring ${application} for agent: ${agent}`);

      await handler.execute(agent);

      console.log(`✅ [Aglit CLI] Successfully configured ${application} for agent: ${agent}`);
    } catch (error) {
      console.error(`❌ [Aglit CLI] Failed to configure ${application}:`, error instanceof Error ? error.message : error);
      process.exit(1);
    }
  });

// Help examples
program.addHelpText('after', `
Examples:
  $ aglit -a agent-builder -app claude-cli
  $ aglit -a browser-explorer -app gemini-cli
  $ aglit -a executive-assistant-default -app codex-cli
  $ aglit --agent my-agent --application claude-cli --verbose
  $ aglit -a my-agent -app claude-cli --dry-run
  $ aglit -a my-agent -app claude-cli --args "--verbose --debug"
  $ aglit -a my-agent -app gemini-cli --args "--model gemini-pro"
  $ aglit -a my-agent -app codex-cli --args "--temperature 0.7 --max-tokens 1000"
  $ aglit -a my-agent -app claude-cli --no-start
  $ aglit -a my-agent -app claude-cli --dry-run --verbose
`);

// Parse command line arguments
program.parse(process.argv);

// Show help if no arguments provided
if (!process.argv.slice(2).length) {
  program.outputHelp();
}
