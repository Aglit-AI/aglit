jest.mock('../../packages/desktop-app/api/src/services/tool/third-party-mcp-tools-provider-service', () => ({
  ThirdPartyMcpToolsProviderService: class {
    async getProviderDescriptors() {
      return [];
    }
    async listTools() {
      return [];
    }
    async executeTool() {
      throw new Error('Not implemented in test harness');
    }
  },
}));

jest.mock('../../packages/desktop-app/api/src/services/tool/local-tools-provider-service', () => ({
  LocalToolsProviderService: class {
    async getProviderDescriptors() {
      return [];
    }
    async listTools() {
      return [];
    }
    async executeTool() {
      throw new Error('Not implemented in test harness');
    }
  },
}));

jest.mock('../../packages/desktop-app/api/src/services/tool/first-party-tools-provider-service', () => ({
  FirstPartyToolsProviderService: class {
    async getProviderDescriptors() {
      return [];
    }
    async listTools() {
      return [];
    }
    async executeTool() {
      throw new Error('Not implemented in test harness');
    }
  },
}));

import type { ToolId } from '@aglit-ai/types';
import { AgentManagementService } from '../../packages/desktop-app/api/src/services/agent/agent-management-service';
import { ToolApprovalService } from '../../packages/desktop-app/api/src/services/agent/tool-approval-service';
import type { ProviderTool } from '../../packages/desktop-app/api/src/services/tool/tool-provider-types';
import type { ToolsProviderService } from '../../packages/desktop-app/api/src/services/tool/tools-provider-service';
import { InMemoryStorageManager } from './in-memory-storage-manager';
import { createDesktopAppTestHarness } from './test-harness';
jest.setTimeout(20000);

describe('Desktop IPC Harness - Agent Management', () => {
  const agentName = 'Harness Test Agent';
  const updatedAgentName = 'Harness Test Agent Renamed';

  const createAgentPayload = (toolId: ToolId) => ({
    name: agentName,
    shortDescription: 'Test agent created by IPC harness',
    systemPrompt: 'You are a helpful assistant used in automated tests.',
    toolIds: [toolId],
    categories: ['Test'],
  });

  it('creates, retrieves, updates, and deletes user agents', async () => {
    const harness = await createDesktopAppTestHarness();
    expect(harness.manifest.toolCount).toBeGreaterThan(0);

    const toolId = harness.manifest.toolIds[0] as ToolId;
    const existingAgents = await harness.agentManagementService.getAllAgents();
    expect(existingAgents.length).toBeGreaterThan(0);

    const created = await harness.agentManagementService.createAgent(createAgentPayload(toolId));
    expect(created.name).toBe(agentName);
    expect(created.toolIds).toEqual([toolId]);
    expect(created.isDefault).not.toBe(true);

    const retrieved = await harness.agentManagementService.getAgent(created.id);
    expect(retrieved).toBeDefined();
    expect(retrieved?.id).toBe(created.id);
    expect(retrieved?.toolIds).toEqual([toolId]);

    const updated = await harness.agentManagementService.updateAgent(created.id, {
      name: updatedAgentName,
      shortDescription: 'Updated description',
    });

    expect(updated.name).toBe(updatedAgentName);
    expect(updated.shortDescription).toBe('Updated description');

    const afterUpdate = await harness.agentManagementService.getAgent(created.id);
    expect(afterUpdate?.name).toBe(updatedAgentName);

    const deletionResult = await harness.agentManagementService.deleteAgent(created.id);
    expect(deletionResult).toBe(true);

    const finalLookup = await harness.agentManagementService.getAgent(created.id);
    expect(finalLookup).toBeNull();
  });

  it('only hydrates first-party tools for the root agent', async () => {
    process.env.AGLIT_SKIP_DEFAULT_AGENT_VERSIONS = '1';

    const storage = new InMemoryStorageManager();
    const toolApprovalService = new ToolApprovalService(storage as unknown as any);

    const providerTools: ProviderTool[] = [
      {
        id: 'p1_system_test',
        name: 'p1_system_test',
        providerType: 'p1',
        providerId: 'p1',
        providerName: 'system',
        description: 'System tool for testing',
      } as ProviderTool,
      {
        id: 'local_custom_tool',
        name: 'local_custom_tool',
        providerType: 'local',
        providerId: 'local',
        providerName: 'custom',
        description: 'Custom tool that should be filtered',
      } as ProviderTool,
      {
        id: 'p3_external_tool',
        name: 'p3_external_tool',
        providerType: 'p3',
        providerId: 'p3_external',
        providerName: 'external',
        description: 'Third-party tool that should be filtered',
      } as ProviderTool,
    ];

    const toolsProviderStub: Partial<ToolsProviderService> = {
      getAllProviderTools: jest.fn().mockResolvedValue(providerTools),
    };

    const agentManagementService = new AgentManagementService(
      toolsProviderStub as ToolsProviderService,
      storage as unknown as any,
      toolApprovalService,
      undefined,
      undefined
    );

    await agentManagementService.initializeAsync();
    const rootAgent = await agentManagementService.getAgent('root-agent');

    expect(rootAgent).toBeDefined();
    expect(rootAgent?.toolIds).toEqual(['p1_system_test']);
  });
});
