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
} from '@aglit-ai/runtime-api/provider/contracts';

export class MockAdapter implements ProviderAdapter {
  readonly provider: ProviderIdentifier = 'mock';
  readonly displayName = 'Mock Provider';

  isPaidPlan(): boolean {
    return false;
  }

  getPlanInfo() {
    return {
      isPaidPlan: false,
      planLabel: 'mock',
      priority: 0,
      source: 'mock',
    };
  }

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
    const sessionId = settings.mockSessionId;

    if (!sessionId) {
      throw new Error('Mock session ID not configured. Please set it in the setup dialog.');
    }

    const mockResponderScript = path.resolve(__dirname, '../../scripts/mock-llm-responder.ts');

    return {
      commandExecutable: 'node',
      commandArgs: [mockResponderScript, sessionId],
    };
  }

  buildConfig(_params: ConfigParams): object {
    return {};
  }

  writeConfigToHost(_params: HostConfigParams): void {
    // No config needed for mock provider
  }

  buildEnvironment(_context: EnvironmentContext): Record<string, string> {
    return {};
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
    return `mcp-server-mock-${agentId}`;
  }

  handleStreamEvent(_event: any, _context: StreamEventContext): StreamEventResult | null {
    // For now, just pass through. The mock-llm-responder.ts will emit events
    // in the format the frontend expects.
    return null;
  }

  attachImage(imagePath: string, mimeType: string, sanitizedArgs: SanitizedArgs): SanitizedArgs {
    console.log(`[MockAdapter] attachImage called with: ${imagePath}, ${mimeType}`);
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
    context.verboseLog('[MockAdapter] Invocation started.');
  }

  shouldFilterPlainTextLine(_line: string, _context: AdapterInvocationContext): boolean {
    return false;
  }

  handleStdoutChunk(_payload: StdoutChunkPayload, _context: AdapterInvocationContext): void {
    // The mock-llm-responder.ts writes JSON events to stdout.
    // The core infrastructure will parse these and call handleInvocationEvent.
  }

  handleInvocationEvent(_event: any, _context: AdapterInvocationContext): StreamEventResult | null {
    // The mock-llm-responder.ts emits events that should be understood by the frontend
    // without any special handling here.
    return { handled: false };
  }

  handleProcessExit(context: AdapterInvocationContext): ProcessExitResult | void {
    context.verboseLog('[MockAdapter] Process exited.');
  }
}
