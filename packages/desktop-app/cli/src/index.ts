#!/usr/bin/env node

import path from 'path';
import { spawnSync } from 'child_process';
import { PathManager as SharedPathManager } from '@aglit-ai/types';

import { Command } from 'commander';
import { PathManager as CliPathManager } from './utils/path-manager';
import { ClaudeCliHandler } from './commands/claude-cli';
import { GeminiCliHandler } from './commands/gemini-cli';
import { CodexCliHandler } from './commands/codex-cli';
import { GrokCliHandler } from './commands/grok-cli';

if (!process.env.AGLIT_CLI_EMBEDDED) {
  process.env.AGLIT_CLI_EMBEDDED = '1';
}
if (!process.env.AGLIT_SUPPRESS_STORAGE_LOGS) {
  process.env.AGLIT_SUPPRESS_STORAGE_LOGS = '1';
}

function ensureEmbeddedRuntime(): void {
  if (process.env.AGLIT_SKIP_RUNTIME_REEXEC === '1') {
    return;
  }

  try {
    const embeddedNode = SharedPathManager.getNodeExecutablePath();
    if (!embeddedNode) {
      return;
    }

    const currentExec = path.resolve(process.execPath);
    const expectedExec = path.resolve(embeddedNode);

    if (currentExec === expectedExec) {
      return;
    }

    const result = spawnSync(expectedExec, [__filename, ...process.argv.slice(2)], {
      stdio: 'inherit',
      env: {
        ...process.env,
        AGLIT_SKIP_RUNTIME_REEXEC: '1'
      }
    });

    const { status, signal, error } = result;

    if (status === 0 && !signal) {
      process.exit(0);
    }

    if (typeof status === 'number' && status > 0) {
      process.exit(status);
    }

    if (signal) {
      console.warn(`[Aglit CLI] Embedded runtime re-exec terminated by signal ${signal}; continuing with current Node runtime.`);
    } else if (error) {
      console.warn('[Aglit CLI] Embedded runtime re-exec failed:', error);
    } else {
      console.warn('[Aglit CLI] Embedded runtime re-exec failed unexpectedly; continuing with current Node runtime.');
    }
  } catch (error) {
    console.warn('[Aglit CLI] Failed to re-execute with embedded Node runtime:', error);
  }
}

ensureEmbeddedRuntime();
// Load reflect metadata after runtime is established
require('./utils/ensure-reflect');

const program = new Command();
const isEmbedded = process.env.AGLIT_CLI_EMBEDDED === '1';
const embeddedLog = (...args: any[]) => { if (!isEmbedded) console.log(...args); };

// CLI Provider handlers
const handlers: Record<string, any> = {
  'claude': ClaudeCliHandler,
  'gemini': GeminiCliHandler,
  'codex': CodexCliHandler,
  'grok': GrokCliHandler,
};

program
  .name('aglit')
  .description('Unified CLI tool for Aglit AI agent MCP server management (auto-rebuilding)')
  .version('0.1.0');

program
  .option('-a, --agent <agent-id>', 'Agent ID to configure (optional - if not provided, just runs the provider CLI)')
  .requiredOption('-p, --provider <provider>', 'Provider to configure (claude, gemini, codex, grok)')
  .option('-s, --session <session-id>', 'Continue an existing session by ID')
  .option('--verbose', 'Enable verbose output')
  .option('--dry-run', 'Show what would be executed without running commands')
  .option('--debug', 'Enable debug logging for the underlying CLI provider')
  .option('--no-start', 'Configure the CLI but do not start it automatically')
  .option('-i, --initial <message>', 'Start with an initial message (interactive mode)')
  .option('--one-shot <command>', 'Execute a specific command non-interactively (e.g. "Summarize the files in this folder")')
  .option('--attach <files...>', 'Attach files to the session (can specify multiple files)')
  .option('--args <args>', 'Additional arguments to pass through to the underlying CLI provider')
  .action(async (options) => {
    const { agent, provider, session, verbose, dryRun, args, start, oneShot, initial, debug, attach } = options;

    const normalizedSessionOption = typeof session === 'string' && session.trim().length > 0
      ? session.trim()
      : undefined;
    const sessionFromEnv = !normalizedSessionOption && typeof process.env.AGLIT_SESSION_ID === 'string'
      ? process.env.AGLIT_SESSION_ID.trim()
      : undefined;
    const effectiveSessionId = normalizedSessionOption || sessionFromEnv;

    if (verbose) {
      embeddedLog('🔧 [Aglit CLI] Starting with options:', { agent, provider, dryRun, oneShot, initial, session: normalizedSessionOption, sessionEnv: sessionFromEnv });
    } else if (agent && !isEmbedded) {
      console.log(`Configuring ${provider} for agent ${agent}...`);
    } else if (!isEmbedded) {
      console.log(`Starting ${provider}...`);
    }

    // Validate provider
    if (!handlers[provider]) {
      console.error(`❌ Unsupported provider: ${provider}`);
      console.error(`   Supported providers: ${Object.keys(handlers).join(', ')}`);
      process.exit(1);
    }

    // Get installation info - set AGLIT_AI_PATH first to ensure consistent path resolution
    const resolvedAppPath = CliPathManager.getAppInstallationPath();
    const existingAppPath = process.env.AGLIT_AI_PATH;
    const shouldOverrideAppPath = !existingAppPath
      || existingAppPath !== resolvedAppPath
      || !require('fs').existsSync(existingAppPath);

    if (shouldOverrideAppPath) {
      process.env.AGLIT_AI_PATH = resolvedAppPath;
      if (verbose) {
        embeddedLog('🔧 [Aglit CLI] Using AGLIT_AI_PATH:', resolvedAppPath);
      }
    } else if (verbose) {
      embeddedLog('🔧 [Aglit CLI] Retaining existing AGLIT_AI_PATH:', existingAppPath);
    }

    const installationInfo = {
      appInstallationPath: process.env.AGLIT_AI_PATH || resolvedAppPath,
      mcpStandalonePath: CliPathManager.getMCPStandalonePath(),
      mcpStandaloneRelativePath: CliPathManager.getMCPStandaloneRelativePath(),
      mcpBridgeEntryPath: CliPathManager.getMCPBridgeEntryPath(),
      nodeExecutablePath: CliPathManager.getNodeExecutablePath(),
    };

    if (verbose) {
      embeddedLog('📍 [Aglit CLI] Installation info:', installationInfo);
    }

    // Parse additional arguments if provided
    const additionalArgs = args ? args.split(' ').filter((arg: string) => arg.trim().length > 0) : [];

    if (debug) {
      process.env.AGLIT_DEBUG = '1';
    }

    if (verbose && additionalArgs.length > 0) {
      embeddedLog('📝 [Aglit CLI] Additional arguments:', additionalArgs);
    }

    try {
      const Handler = handlers[provider];
      const handler = new Handler({
        installationInfo,
        verbose,
        dryRun,
        additionalArgs,
        autoStart: start,
        oneShot,
        initial,
        debug,
        sessionId: effectiveSessionId,
        attachments: attach || []
      });

      if (agent) {
        if (verbose) {
          embeddedLog(`🚀 [Aglit CLI] Configuring ${provider} for agent: ${agent}`);
        }
        await handler.execute(agent);
        if (verbose) {
          embeddedLog(`✅ [Aglit CLI] Successfully configured ${provider} for agent: ${agent}`);
        }
      } else {
        if (verbose) {
          embeddedLog(`🚀 [Aglit CLI] Starting ${provider} directly (no agent configuration)`);
        }
        await handler.executeDirectly();
        if (verbose) {
          embeddedLog(`✅ [Aglit CLI] Successfully ran ${provider}`);
        }
      }
    } catch (error) {
      if (!isEmbedded) {
        console.error(`❌ [Aglit CLI] Failed to run ${provider}:`, error instanceof Error ? error.message : error);
      }
      process.exit(1);
    }
  });

// Help examples
program.addHelpText('after', `
Examples:
  # Configure agent with provider
  $ aglit -a agent-builder -p claude
  $ aglit -a browser-explorer -p gemini
  $ aglit -a executive-assistant-default -p codex

  # Run provider directly (no agent configuration)
  $ aglit -p claude
  $ aglit -p codex --one-shot "Explain React hooks"
  $ aglit -p claude --one-shot "Summarize the files in this folder"

  # Interactive mode with initial message
  $ aglit -a agent-builder -p claude -i "I want to build a weather agent"
  $ aglit -a tool-builder -p claude -i "Create a tool that analyzes CSV files"
  $ aglit -p claude -i "Help me understand this codebase"

  # Attach files to the session
  $ aglit -p claude --attach README.md package.json --one-shot "Review these files"
  $ aglit -a my-agent -p codex --attach src/index.ts --one-shot "Explain this code"
  $ aglit -p claude --attach screenshot.png --one-shot "What does this UI show?"
  $ aglit -a my-agent -p claude --attach file1.txt file2.txt -i "Analyze these documents"

  # Continue existing session
  $ aglit -a agent-builder -p claude --session session-1234567890-abc123

  # Advanced usage
  $ aglit --agent my-agent --provider claude --verbose
  $ aglit -a my-agent -p claude --dry-run
  $ aglit -a my-agent -p claude --one-shot "Debug this error"
  $ aglit -a my-agent -p claude --args "--verbose --debug"
  $ aglit -a my-agent -p gemini --args "--model gemini-pro"
  $ aglit -a my-agent -p codex --args "--temperature 0.7 --max-tokens 1000"
  $ aglit -a my-agent -p claude --no-start
`);

// Parse command line arguments
program.parse(process.argv);

// Show help if no arguments provided
if (!process.argv.slice(2).length) {
  program.outputHelp();
}
