import path from 'path';
import { container } from 'tsyringe';
import { SystemSettingsService } from '../../system-settings-service';
import type { ProviderIdentifier } from '../provider-invocation-service';
import type {
  AdapterInvocationContext,
  CommandSpec,
  ConfigParams,
  EnvironmentContext,
  HostConfigParams,
  InvocationStartPayload,
  ProcessExitResult,
  ProviderAdapter,
  SanitizedArgs,
  StdoutChunkPayload,
  StreamEventContext,
  StreamEventResult,
  ToolFileEventPayload,
} from './base-adapter';

export class MockAdapter implements ProviderAdapter {
  readonly provider: ProviderIdentifier = 'mock';
  readonly displayName = 'Mock Provider';

  sanitizeArgs(providerArgs: string[]): SanitizedArgs {
    return {
      cliArgs: providerArgs,
      isInteractive: false,
      interactivePreferred: false,
    };
  }

  async getCommandSpec(nodeExecutable: string, sanitized: SanitizedArgs): Promise<CommandSpec> {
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

  buildConfig(params: ConfigParams): object {
    return {};
  }

  writeConfigToHost(params: HostConfigParams): void {
    // No config needed for mock provider
  }

  buildEnvironment(context: EnvironmentContext): Record<string, string> {
    return {};
  }

  prepareSession(
    agentId: string,
    sessionId: string,
    sessionPath: string,
    workingDirectory: string
  ): void {
    // No session prep needed
  }

  generateServerName(agentId: string): string {
    return `mcp-server-mock-${agentId}`;
  }

  handleStreamEvent(event: any, context: StreamEventContext): StreamEventResult | null {
    // For now, just pass through. The mock-llm-responder.ts will emit events
    // in the format the frontend expects.
    return null;
  }

  attachImage(imagePath: string, mimeType: string, sanitizedArgs: SanitizedArgs): SanitizedArgs {
    console.log(`[MockAdapter] attachImage called with: ${imagePath}, ${mimeType}`);
    return sanitizedArgs;
  }

  buildStdinContent(imageAttachment: {
    path: string;
    mimeType: string;
    prompt?: string;
  }): string | null {
    return null;
  }

  handleInvocationStart(payload: InvocationStartPayload, context: AdapterInvocationContext): void {
    context.verboseLog('[MockAdapter] Invocation started.');
  }

  handleToolFileUpdate(payload: ToolFileEventPayload, context: AdapterInvocationContext): void {
    context.verboseLog(`[MockAdapter] Tool file updated: ${payload.filename}`);
  }

  shouldFilterPlainTextLine(line: string, context: AdapterInvocationContext): boolean {
    return false;
  }

  handleStdoutChunk(payload: StdoutChunkPayload, context: AdapterInvocationContext): void {
    // The mock-llm-responder.ts writes JSON events to stdout.
    // The core infrastructure will parse these and call handleInvocationEvent.
  }

  handleInvocationEvent(event: any, context: AdapterInvocationContext): StreamEventResult | null {
    // The mock-llm-responder.ts emits events that should be understood by the frontend
    // without any special handling here.
    return { handled: false };
  }

  handleProcessExit(context: AdapterInvocationContext): ProcessExitResult | void {
    context.verboseLog('[MockAdapter] Process exited.');
  }
}
