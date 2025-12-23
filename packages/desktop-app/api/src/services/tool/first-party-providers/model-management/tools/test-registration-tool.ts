import { CallToolResult, getToolSchema } from '@aglit-ai/types';
import { spawn } from 'child_process';
import { ModelManagementService } from '../../../../model-management/model-management-service';
import { PathManager } from '../../../../../utils/path-manager';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';

type CreateChatRequest = {
  agentId: string;
  sessionId: string;
  providerId: string;
  modelId: string;
  prompt: string;
  mcp?: {
    transport: 'streamable_http' | 'sse' | 'stdio';
    url?: string;
    headers?: Array<{ name: string; value: string }>;
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    cwd?: string;
  };
};

export class ModelManagementTestRegistrationTool extends BaseTool {
  constructor(private service: ModelManagementService) {
    super();
  }

  get id(): string {
    return 'p1_model_management_test_registration';
  }

  get name(): string {
    return this.id;
  }

  get inputSchema() {
    return getToolSchema(this.id)?.inputSchema ?? { type: 'object', properties: {} };
  }

  get outputSchema() {
    return getToolSchema(this.id)?.outputSchema ?? undefined;
  }

  async execute(args: Record<string, any>, _context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      const providerId = args.providerId as string | undefined;
      const modelId = args.modelId as string | undefined;
      const agentId = args.agentId as string | undefined;
      const prompt = (args.prompt as string | undefined) ?? 'Test provider SPI call.';

      if (!providerId || !modelId || !agentId) {
        return this.createErrorResult('agentId, providerId, and modelId are required');
      }

      const provider = await this.service.getProvider(providerId);
      if (!provider) {
        return this.createErrorResult(`Provider not found: ${providerId}`);
      }

      const serverPort = process.env.SERVER_PORT || process.env.PORT || '49217';
      const mcpCommand = PathManager.getMCPStandalonePath();
      const mcpEnv = { SERVER_PORT: serverPort };

      const requestedMcp = args.mcp as CreateChatRequest['mcp'] | undefined;
      const defaultMcp: CreateChatRequest['mcp'] = {
        transport: 'stdio',
        command: process.execPath,
        args: [mcpCommand, '--agent-id', agentId],
        env: mcpEnv,
      };
      const resolvedMcp = requestedMcp ? { ...requestedMcp } : defaultMcp;
      if (resolvedMcp?.transport === 'stdio') {
        if (!resolvedMcp.command) {
          resolvedMcp.command = defaultMcp.command;
          resolvedMcp.args = resolvedMcp.args ?? defaultMcp.args;
          resolvedMcp.env = resolvedMcp.env ?? defaultMcp.env;
          resolvedMcp.cwd = resolvedMcp.cwd ?? defaultMcp.cwd;
        }
      } else if (!resolvedMcp?.url) {
        return this.createErrorResult('mcp.url is required for non-stdio transports');
      }

      const request: CreateChatRequest = {
        agentId,
        sessionId: `model-mgmt-${Date.now()}`,
        providerId,
        modelId,
        prompt,
        mcp: resolvedMcp,
      };

      if (provider.transport.type === 'stdout') {
        const thought = await this.invokeHttpProvider(provider.transport.url, request);
        return this.createSuccessResult({ success: true, message: 'Provider responded', thought });
      }

      const thought = await this.invokeStdioProvider(provider.transport, request);
      return this.createSuccessResult({ success: true, message: 'Provider responded', thought });
    } catch (error) {
      return this.createErrorResult(`Test registration failed: ${error}`);
    }
  }

  private async invokeHttpProvider(url: string, request: CreateChatRequest): Promise<string> {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
    });
    if (!response.ok || !response.body) {
      const text = await response.text();
      throw new Error(`Provider HTTP error: ${response.status} ${text}`);
    }

    const reader = response.body.getReader();
    let buffer = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += Buffer.from(value).toString('utf-8');
      const parts = buffer.split('\n\n');
      if (parts.length > 1) {
        const chunk = parts.shift() ?? '';
        buffer = parts.join('\n\n');
        const lines = chunk.split('\n');
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const payload = trimmed.replace(/^data:\s*/, '');
          const event = JSON.parse(payload) as { type?: string; text?: string };
          if (event.type === 'thought') {
            return event.text ?? '';
          }
        }
      }
    }
    return '';
  }

  private async invokeStdioProvider(
    transport: { command: string; args?: string[]; env?: Record<string, string>; cwd?: string },
    request: CreateChatRequest
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn(transport.command, transport.args ?? [], {
        env: { ...process.env, ...(transport.env ?? {}) },
        cwd: transport.cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      let resolved = false;
      const onError = (error: Error) => {
        if (resolved) return;
        resolved = true;
        reject(error);
      };

      child.on('error', onError);
      child.stderr.on('data', data => {
        if (!resolved) {
          reject(new Error(`Provider stderr: ${data.toString('utf-8')}`));
        }
      });

      child.stdout.on('data', data => {
        const lines = data.toString('utf-8').split(/\r?\n/);
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const event = JSON.parse(line) as { type?: string; text?: string };
            if (event.type === 'thought') {
              resolved = true;
              child.kill();
              resolve(event.text ?? '');
              return;
            }
          } catch (err) {
            onError(err as Error);
            return;
          }
        }
      });

      child.stdin.write(JSON.stringify(request));
      child.stdin.end();
    });
  }
}
