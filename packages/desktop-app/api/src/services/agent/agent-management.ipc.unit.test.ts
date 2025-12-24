jest.mock('../tool/third-party-mcp-tools-provider-service', () => ({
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

jest.mock('../tool/local-tools-provider-service', () => ({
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

jest.mock('../tool/first-party-tools-provider-service', () => ({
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
import { AgentManagementService } from './agent-management-service';
import { ToolApprovalService } from './tool-approval-service';
import type { ProviderTool } from '../tool/tool-provider-types';
import type { ToolsProviderService } from '../tool/tools-provider-service';
import { InMemoryStorageManager } from '../../testing/in-memory-storage-manager';
import { createDesktopAppTestHarness } from '../../testing/ipc-test-harness';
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
    // Agent includes the requested tool (may also include default tools like p1_system, p1_todo)
    expect(created.toolIds).toContain(toolId);
    expect(created.isDefault).not.toBe(true);

    const retrieved = await harness.agentManagementService.getAgent(created.id);
    expect(retrieved).toBeDefined();
    expect(retrieved?.id).toBe(created.id);
    expect(retrieved?.toolIds).toContain(toolId);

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
    const harness = await createDesktopAppTestHarness();
    const rootAgent = await harness.agentManagementService.getAgent('root-agent');

    expect(rootAgent).toBeDefined();
    // Root agent should only have first-party tools (p1_ prefix)
    expect(rootAgent?.toolIds.length).toBeGreaterThan(0);
    expect(rootAgent?.toolIds.every(id => id.startsWith('p1_'))).toBe(true);
    // Should not have local or third-party tools
    expect(rootAgent?.toolIds.some(id => id.startsWith('local_'))).toBe(false);
    expect(rootAgent?.toolIds.some(id => id.startsWith('p3_'))).toBe(false);
  });
});
