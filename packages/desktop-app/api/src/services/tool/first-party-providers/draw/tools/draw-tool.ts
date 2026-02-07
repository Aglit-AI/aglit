import type { CallToolResult } from '@aglit-ai/types';

import { BaseTool } from '../../base-tool';
import { ThirdPartyMcpToolsProviderService } from '../../../third-party-mcp-tools-provider-service';
import { ToolExecutionContext, normalizeProviderId } from '../../../tool-provider-types';

const EXCALIDRAW_PROVIDER_HINT = 'excalidraw';
const DEFAULT_CANVAS_SERVER_URL = 'http://127.0.0.1:3000';

const SUPPORTED_DRAW_ACTIONS = [
  'create_element',
  'update_element',
  'delete_element',
  'query_elements',
  'get_resource',
  'group_elements',
  'ungroup_elements',
  'align_elements',
  'distribute_elements',
  'lock_elements',
  'unlock_elements',
  'create_from_mermaid',
  'batch_create_elements',
] as const;

type SupportedDrawAction = (typeof SUPPORTED_DRAW_ACTIONS)[number];

export class DrawTool extends BaseTool {
  constructor(private readonly mcpToolsProvider: ThirdPartyMcpToolsProviderService) {
    super();
  }

  get id(): string {
    return 'p1_draw';
  }

  get shortDescription(): string {
    return 'Control Excalidraw via MCP';
  }

  get categories(): string[] {
    return ['App'];
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const action = typeof args?.action === 'string' ? args.action.trim() : '';
    if (!action) {
      return this.createErrorResult('action is required', { windowId: 'system' });
    }

    if (action === 'list_actions') {
      return this.createSuccessResult(
        {
          success: true,
          actions: SUPPORTED_DRAW_ACTIONS,
        },
        'system',
        `Supported draw actions: ${SUPPORTED_DRAW_ACTIONS.join(', ')}`
      );
    }

    if (!SUPPORTED_DRAW_ACTIONS.includes(action as SupportedDrawAction)) {
      return this.createErrorResult(
        `Unsupported draw action "${action}". Use action "list_actions" to inspect supported operations.`,
        { windowId: 'system' }
      );
    }

    const provider = await this.resolveExcalidrawProvider({
      requestedProviderId: typeof args?.providerId === 'string' ? args.providerId : undefined,
      autoConnect: args?.autoConnect !== false,
      canvasServerUrl: typeof args?.canvasServerUrl === 'string' ? args.canvasServerUrl : undefined,
    });
    if (!provider) {
      return this.createErrorResult(
        'No connected Excalidraw MCP provider found. Configure one with p1_mcp, or set providerId explicitly.',
        { windowId: 'system' }
      );
    }

    const toolArgs = args?.args && typeof args.args === 'object' ? args.args : {};

    try {
      const result = await this.mcpToolsProvider.executeTool(
        provider.id,
        action,
        toolArgs,
        context
      );

      // MCP tool adapters already return CallToolResult in the expected shape.
      if (result && typeof result === 'object' && Array.isArray((result as any).content)) {
        return result as CallToolResult;
      }

      return this.createSuccessResult(
        {
          success: true,
          providerId: provider.id,
          action,
          result,
        },
        'system',
        `Draw action "${action}" completed via provider ${provider.id}.`
      );
    } catch (error) {
      return this.createErrorResult(
        error instanceof Error ? error.message : 'Draw action failed.',
        { windowId: 'system' }
      );
    }
  }

  private async resolveExcalidrawProvider(options: {
    requestedProviderId?: string;
    autoConnect: boolean;
    canvasServerUrl?: string;
  }): Promise<{ id: string; status: string } | null> {
    const providers = await this.mcpToolsProvider.listProviders();

    const matchesRequestedProvider = (providerId: string): boolean => {
      const requested = options.requestedProviderId?.trim();
      if (!requested) {
        return false;
      }
      const requestedNormalized = normalizeProviderId(requested);
      return (
        providerId === requested ||
        normalizeProviderId(providerId) === requestedNormalized ||
        `mcp-3p:${normalizeProviderId(providerId)}` === requested
      );
    };

    const hasExcalidrawHint = (value: string | undefined): boolean => {
      return typeof value === 'string' && value.toLowerCase().includes(EXCALIDRAW_PROVIDER_HINT);
    };

    const findCandidate = () =>
      providers.find(provider => {
        if (matchesRequestedProvider(provider.id)) {
          return true;
        }
        if (options.requestedProviderId) {
          return false;
        }
        return (
          hasExcalidrawHint(provider.id) ||
          hasExcalidrawHint(provider.name) ||
          hasExcalidrawHint(provider.url) ||
          hasExcalidrawHint(provider.cliConfig?.command)
        );
      });

    let candidate = findCandidate() ?? null;

    if (!candidate && options.autoConnect) {
      try {
        const created = await this.mcpToolsProvider.addProvider({
          name: 'Excalidraw MCP',
          connectionType: 'stdio',
          cliConfig: {
            command: 'npx',
            args: ['-y', 'excalidraw-mcp'],
            env: {
              EXPRESS_SERVER_URL:
                options.canvasServerUrl?.trim() ||
                process.env.EXPRESS_SERVER_URL ||
                DEFAULT_CANVAS_SERVER_URL,
            },
          },
        });
        candidate = await this.mcpToolsProvider.getProvider(created.id);
      } catch (error) {
        console.warn('[DrawTool] Failed to bootstrap Excalidraw MCP provider:', error);
      }
    }

    if (!candidate) {
      return null;
    }

    if (candidate.status !== 'connected' && options.autoConnect) {
      const connection = await this.mcpToolsProvider.testConnection(candidate.id);
      if (!connection.success) {
        return { id: candidate.id, status: 'error' };
      }
      const refreshed = await this.mcpToolsProvider.getProvider(candidate.id);
      if (refreshed) {
        candidate = refreshed;
      }
    }

    if (candidate.status !== 'connected') {
      return null;
    }

    return {
      id: candidate.id,
      status: candidate.status,
    };
  }
}
