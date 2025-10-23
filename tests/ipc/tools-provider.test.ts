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

import { createDesktopAppTestHarness } from './test-harness';
jest.setTimeout(20000);

describe('Desktop IPC Harness - First-Party Tools', () => {
  let harness: Awaited<ReturnType<typeof createDesktopAppTestHarness>>;

  beforeAll(async () => {
    harness = await createDesktopAppTestHarness();
  });

  it('collects every first-party tool from the manifest', () => {
    expect(harness.manifest.toolCount).toBeGreaterThan(0);
    expect(harness.manifest.toolIds).toEqual([...harness.manifest.toolIds].sort());
  });

  it('exposes each first-party tool via ToolsProviderService', async () => {
    const tools = await harness.toolsProviderService.getAllProviderTools();
    const ids = tools.map(tool => tool.id).sort();
    expect(ids).toEqual(harness.manifest.toolIds);
  });

  it('executes every first-party tool through the test harness', async () => {
    for (const toolId of harness.manifest.toolIds) {
      const result = await harness.toolsProviderService.executeTool(toolId, {}, {});
      expect(result.isError).toBe(false);
      const [first] = result.content ?? [];
      expect(first).toBeDefined();
      expect(first.type).toBe('text');
      expect(first.text).toContain(toolId);
    }

    const executionLog = harness.firstPartyAdapter.getExecutionLog();
    expect(executionLog).toHaveLength(harness.manifest.toolCount);
  });
});
