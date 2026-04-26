import { CallToolResult } from '@aglit-ai/types';
import { AgentManagementService } from '../services/agent/agent-management-service';
import { PausedToolService } from '../services/agent/paused-tool-service';
import {
  ProviderDescriptor,
  ProviderTool,
  ToolExecutionContext,
  ToolProviderAdapter,
} from '../services/tool/tool-provider-types';
import { ToolsProviderService } from '../services/tool/tools-provider-service';
import { InMemoryStorageManager } from './in-memory-storage-manager';
import {
  collectFirstPartyToolDefinitions,
  FirstPartyToolDefinition,
} from '../services/tool/first-party-providers/tool-manifest';

type StubProviderTool = ProviderTool & {
  execute: (args: Record<string, any>, context?: ToolExecutionContext) => Promise<CallToolResult>;
};

class TestFirstPartyToolsProviderService implements ToolProviderAdapter {
  private readonly tools = new Map<string, StubProviderTool>();
  private readonly executionLog: Array<{ toolId: string; provider: string }> = [];

  constructor(definitions: FirstPartyToolDefinition[]) {
    definitions.forEach(definition => {
      const displayName = definition.id.replace(/^p1_/, '').replace(/_/g, ' ');
      const tool: StubProviderTool = {
        id: definition.id,
        name: definition.id,
        providerId: 'p1',
        providerName: definition.provider,
        providerType: 'p1',
        displayName,
        description: `Test harness stub for ${definition.id}`,
        shortDescription: `Stub ${definition.id}`,
        categories: [definition.provider],
        inputSchema: { type: 'object', properties: {} },
        outputSchema: { type: 'object', properties: {} },
        execute: async (_args, context) => {
          this.executionLog.push({ toolId: definition.id, provider: definition.provider });
          return {
            content: [
              {
                type: 'text',
                text: `Executed ${definition.id} (provider: ${definition.provider})`,
              },
            ],
            isError: false,
            metadata: {
              toolId: definition.id,
              provider: definition.provider,
              sourcePath: definition.sourcePath,
            },
            _meta: { context },
          };
        },
      };

      this.tools.set(definition.id, tool);
    });
  }

  async getProviderDescriptors(): Promise<ProviderDescriptor[]> {
    return [
      {
        id: 'p1',
        displayName: 'First-Party Tools',
        originalId: 'p1',
        type: 'first-party',
        requiresAuth: false,
      },
    ];
  }

  async listTools(): Promise<ProviderTool[]> {
    return Array.from(this.tools.values()).map(({ execute, ...tool }) => ({ ...tool }));
  }

  async executeTool(
    providerId: string,
    toolName: string,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    if (providerId !== 'p1') {
      throw new Error(`Unsupported provider ${providerId} in test harness`);
    }

    const tool = this.tools.get(toolName);
    if (!tool) {
      throw new Error(`Unknown tool ${toolName}`);
    }

    return tool.execute(args, context);
  }

  getExecutionLog(): Array<{ toolId: string; provider: string }> {
    return [...this.executionLog];
  }

  // Required by ToolsProviderService.ensureDependencyInjection
  injectToolsProviderService(_service: ToolsProviderService): void {
    // No-op for test harness - tools don't need the service reference
  }
}

class EmptyToolProviderService implements ToolProviderAdapter {
  constructor(private readonly providerType: 'local' | 'third-party') {}

  async getProviderDescriptors(): Promise<ProviderDescriptor[]> {
    return [
      {
        id: this.providerType === 'local' ? 'local' : 'p3_stub',
        displayName:
          this.providerType === 'local' ? 'Local Tools (stub)' : 'Third-Party Tools (stub)',
        originalId: this.providerType === 'local' ? 'local' : 'p3_stub',
        type: this.providerType,
        requiresAuth: false,
      },
    ];
  }

  async listTools(): Promise<ProviderTool[]> {
    return [];
  }

  async executeTool(): Promise<CallToolResult> {
    throw new Error(`No ${this.providerType} tools registered in test harness`);
  }
}

export interface DesktopAppTestHarness {
  toolsProviderService: ToolsProviderService;
  agentManagementService: AgentManagementService;
  storage: InMemoryStorageManager;
  firstPartyAdapter: TestFirstPartyToolsProviderService;
  manifest: {
    definitions: FirstPartyToolDefinition[];
    toolIds: string[];
    toolCount: number;
  };
}

export const createDesktopAppTestHarness = async (): Promise<DesktopAppTestHarness> => {
  process.env.AGLIT_SKIP_DEFAULT_AGENT_VERSIONS = '1';

  const definitions = collectFirstPartyToolDefinitions();
  const storage = new InMemoryStorageManager();

  const firstPartyAdapter = new TestFirstPartyToolsProviderService(definitions);
  const localAdapter = new EmptyToolProviderService('local');
  const thirdPartyAdapter = new EmptyToolProviderService('third-party');

  const streamingInterceptorStub = {
    onBeforeToolExecution: async () => undefined,
    onToolExecutionComplete: async (_toolId: string, result: CallToolResult) => result,
  };

  const agentManagementStub = {
    getAgent: async () => null,
  } as unknown as AgentManagementService;

  const toolsProviderService = new ToolsProviderService(
    firstPartyAdapter as unknown as any,
    localAdapter as unknown as any,
    thirdPartyAdapter as unknown as any,
    agentManagementStub,
    streamingInterceptorStub as any,
    undefined
  );

  const toolApprovalService = new PausedToolService(storage as unknown as any);

  const agentManagementService = new AgentManagementService(
    toolsProviderService,
    localAdapter as unknown as any,
    storage as unknown as any,
    toolApprovalService,
    undefined,
    undefined
  );

  await agentManagementService.initializeAsync();

  return {
    toolsProviderService,
    agentManagementService,
    storage,
    firstPartyAdapter,
    manifest: {
      definitions,
      toolIds: definitions.map(definition => definition.id),
      toolCount: definitions.length,
    },
  };
};
