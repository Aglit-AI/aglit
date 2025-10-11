import { ProviderCliHandler } from './provider-cli-handler';
import type { HandlerOptions } from './base-handler';

/**
 * Codex CLI handler
 * Thin wrapper around ProviderCliHandler for Codex-specific invocations
 */
export class CodexCliHandler extends ProviderCliHandler {
  constructor(options: HandlerOptions) {
    super('codex', options);

    // Configure Codex-specific debug settings if needed
    if (this.debug) {
      this.providerArgs = this.providerArgs.filter(arg => arg !== '--debug' && arg !== '--debug-to-stderr');
      const env = { ...(this.commandEnv ?? process.env) };
      env.CODEX_LOG_LEVEL = env.CODEX_LOG_LEVEL || 'debug';
      env.CODEX_DEBUG = env.CODEX_DEBUG || '1';
      this.commandEnv = env;
    }
  }
}
