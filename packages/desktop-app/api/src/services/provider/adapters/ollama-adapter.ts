import path from 'path';
import { container } from 'tsyringe';
import { SystemSettingsService } from '../../system-settings-service';
import type { ProviderIdentifier } from '../provider-process-manager-service';
import type {
  AdapterInvocationContext,
  CommandSpec,
  ConfigParams,
  EnvironmentContext,
  HostConfigParams,
  InvocationStartPayload,
  ProcessExitResult,
  ProviderAdapter,
  SanitizeArgsOptions,
  SanitizedArgs,
  StdoutChunkPayload,
  StreamEventContext,
  StreamEventResult,
} from './base-adapter';

/**
 * OllamaAdapter - A provider adapter for connecting to local Ollama instances
 *
 * This adapter enables using locally-running Ollama models (like Llama, Mistral, etc.)
 * as chat providers in Aglit. It works by spawning the ollama-bridge.ts script which
 * connects to the Ollama API and emits streaming events.
 *
 * Configuration:
 * - Set provider to 'custom' in agent settings
 * - Configure customEndpoints with an entry containing endpointUrl (e.g., http://localhost:11434)
 * - Optionally specify a model ID (defaults to 'llama3:8b')
 */
export class OllamaAdapter implements ProviderAdapter {
  readonly provider: ProviderIdentifier = 'custom';
  readonly displayName = 'Custom (Ollama)';

  private endpointUrl: string = 'http://localhost:11434';
  private modelId: string = 'llama3:8b';

  sanitizeArgs(
    providerArgs: string[],
    _prompt?: string,
    _options?: SanitizeArgsOptions
  ): SanitizedArgs {
    return {
      cliArgs: providerArgs,
      isInteractive: false,
      interactivePreferred: false,
    };
  }

  async getCommandSpec(_nodeExecutable: string, _sanitized: SanitizedArgs): Promise<CommandSpec> {
    const systemSettingsService = container.resolve(SystemSettingsService);
    const settings = await systemSettingsService.getSettings();

    // Get custom endpoint configuration
    const customEndpoints = settings.providerSettings?.customEndpoints || [];
    const chatEndpointId = settings.providerSettings?.chatEndpointId;

    // Find the configured chat endpoint
    let endpoint = customEndpoints.find(
      ep => ep.id === chatEndpointId && ep.capabilities?.includes('chat')
    );

    // Fallback: find any endpoint with chat capability
    if (!endpoint) {
      endpoint = customEndpoints.find(ep => ep.capabilities?.includes('chat'));
    }

    if (endpoint) {
      this.endpointUrl = endpoint.endpointUrl;
      // Try to get model from endpoint config
      const chatModels = endpoint.models?.chat;
      if (chatModels && chatModels.length > 0) {
        this.modelId = chatModels[0].id;
      }
    }

    // Also check for direct Ollama settings (for simpler configuration)
    if (settings.providerSettings?.ollamaEndpoint) {
      this.endpointUrl = settings.providerSettings.ollamaEndpoint;
    }
    if (settings.providerSettings?.ollamaModel) {
      this.modelId = settings.providerSettings.ollamaModel;
    }

    const ollamaBridgeScript = path.resolve(__dirname, '../../scripts/ollama-bridge.ts');

    return {
      commandExecutable: 'node',
      commandArgs: ['--import', 'tsx', ollamaBridgeScript, this.endpointUrl, this.modelId],
    };
  }

  buildConfig(_params: ConfigParams): object {
    return {};
  }

  writeConfigToHost(_params: HostConfigParams): void {
    // No config file needed for Ollama
  }

  buildEnvironment(_context: EnvironmentContext): Record<string, string> {
    const env: Record<string, string> = {};

    // Pass through server port for MCP integration
    const serverPort = process.env.SERVER_PORT || process.env.PORT || '49117';
    env.SERVER_PORT = serverPort;

    return env;
  }

  prepareSession(
    _agentId: string,
    _sessionId: string,
    _sessionPath: string,
    _workingDirectory: string
  ): void {
    // No session prep needed
  }

  generateServerName(agentId: string): string {
    return `mcp-server-ollama-${agentId}`;
  }

  handleStreamEvent(_event: any, _context: StreamEventContext): StreamEventResult | null {
    // The ollama-bridge.ts emits events in the standard format
    return null;
  }

  attachImage(imagePath: string, mimeType: string, sanitizedArgs: SanitizedArgs): SanitizedArgs {
    console.log(`[OllamaAdapter] attachImage called with: ${imagePath}, ${mimeType}`);
    // Note: Ollama supports vision models like llava - could be implemented here
    return sanitizedArgs;
  }

  buildStdinContent(_imageAttachment: {
    path: string;
    mimeType: string;
    prompt?: string;
  }): string | null {
    return null;
  }

  handleInvocationStart(_payload: InvocationStartPayload, context: AdapterInvocationContext): void {
    context.verboseLog(
      `[OllamaAdapter] Invocation started (endpoint: ${this.endpointUrl}, model: ${this.modelId})`
    );
  }

  shouldFilterPlainTextLine(_line: string, _context: AdapterInvocationContext): boolean {
    return false;
  }

  handleStdoutChunk(_payload: StdoutChunkPayload, _context: AdapterInvocationContext): void {
    // The ollama-bridge.ts writes JSON events to stdout.
    // The core infrastructure will parse these and call handleInvocationEvent.
  }

  handleInvocationEvent(_event: any, _context: AdapterInvocationContext): StreamEventResult | null {
    // The ollama-bridge.ts emits events that should be understood by the frontend
    // without any special handling here.
    return { handled: false };
  }

  handleProcessExit(context: AdapterInvocationContext): ProcessExitResult | void {
    context.verboseLog('[OllamaAdapter] Process exited.');
  }
}
