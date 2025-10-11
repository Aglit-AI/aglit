import { ProviderCliHandler } from './provider-cli-handler';
import type { HandlerOptions } from './base-handler';

/**
 * Claude CLI handler
 * Thin wrapper around ProviderCliHandler for Claude-specific invocations
 */
export class ClaudeCliHandler extends ProviderCliHandler {
  constructor(options: HandlerOptions) {
    super('claude', options);
  }
}
