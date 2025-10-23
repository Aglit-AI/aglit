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
});
