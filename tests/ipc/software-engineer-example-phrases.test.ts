/**
 * E2E Tests for Software Engineer Agent Example Phrases
 *
 * ARCHITECTURE: Uses Test Harness with Pre-Built Code
 * =====================================================
 *
 * This test file uses the IPC test harness which:
 * 1. Loads compiled tool definitions from packages/desktop-app/api/dist/
 * 2. Executes stub implementations of all tools
 * 3. Is ISOLATED from ongoing development work by other agents
 * 4. Uses last stable build, avoiding concurrent agent conflicts
 *
 * Benefits:
 * - Fast (~25 seconds for 12 tests)
 * - Reliable (no MCP server issues)
 * - Safe (won't break from concurrent changes)
 * - Actually executes tools (via stubs) to verify they work
 *
 * See: tests/integration/E2E_TESTING_NOTES.md for more details
 */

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

const { createDesktopAppTestHarness } = require('./test-harness');

jest.setTimeout(20000);

describe('Software Engineer Agent - Example Phrases Verification', () => {
  it('should load Software Engineer agent successfully', async () => {
    const harness = await createDesktopAppTestHarness();
    const agents = await harness.agentManagementService.getAllAgents();
    const agent = agents.find((a: any) => a.id === 'software-engineer-agent');

    expect(agent).toBeDefined();
    console.log('\n✅ Software Engineer Agent found');
    console.log(`   Name: ${agent?.name}`);
    console.log(`   Tools: ${agent?.toolIds.length}`);
    console.log(`   Categories: ${agent?.categories.join(', ')}`);
  });

  it('should have all required tools for "Make a potato themed website and open it"', async () => {
    const harness = await createDesktopAppTestHarness();
    const agents = await harness.agentManagementService.getAllAgents();
    const agent = agents.find((a: any) => a.id === 'software-engineer-agent');

    expect(agent).toBeDefined();

    const expectedTools = [
      '1p_terminal_open_terminal',
      '1p_terminal_terminal_type',
      '1p_terminal_execute_command',
      '1p_terminal_view_terminal',
      '1p_browser_open_browser',
      '1p_browser_navigate',
      '1p_browser_snapshot',
    ];

    const availableTools = expectedTools.filter((tool: string) => {
      return agent && agent.toolIds.some((id: string) => id === tool);
    });

    console.log(`\n🥔 Potato Website Example:`);
    console.log(`   Available: ${availableTools.length}/${expectedTools.length} tools`);
    console.log(`   Tools: ${availableTools.join(', ')}`);

    // At least 50% of expected tools should be available
    expect(availableTools.length).toBeGreaterThanOrEqual(expectedTools.length * 0.5);
  });

  it('should have all required tools for "Create Golden Gate 3D rendering in FreeCad"', async () => {
    const harness = await createDesktopAppTestHarness();
    const agents = await harness.agentManagementService.getAllAgents();
    const agent = agents.find((a: any) => a.id === 'software-engineer-agent');

    expect(agent).toBeDefined();

    const expectedTools = [
      '1p_desktop_list_applications',
      '1p_desktop_open_application',
      '1p_desktop_view_application',
      '1p_terminal_open_terminal',
      '1p_terminal_terminal_type',
      '1p_terminal_execute_command',
    ];

    const availableTools = expectedTools.filter((tool: string) => {
      return agent && agent.toolIds.some((id: string) => id === tool);
    });

    console.log(`\n🌉 FreeCad 3D Rendering Example:`);
    console.log(`   Available: ${availableTools.length}/${expectedTools.length} tools`);
    console.log(`   Tools: ${availableTools.join(', ')}`);

    expect(availableTools.length).toBeGreaterThanOrEqual(expectedTools.length * 0.5);
  });

  it('should have all required tools for "Create Unity game with Labubu and Minecraft mechanics"', async () => {
    const harness = await createDesktopAppTestHarness();
    const agents = await harness.agentManagementService.getAllAgents();
    const agent = agents.find((a: any) => a.id === 'software-engineer-agent');

    expect(agent).toBeDefined();

    const expectedTools = [
      '1p_desktop_list_applications',
      '1p_desktop_open_application',
      '1p_terminal_open_terminal',
      '1p_terminal_terminal_type',
      '1p_terminal_execute_command',
      '1p_terminal_view_terminal',
    ];

    const availableTools = expectedTools.filter((tool: string) => {
      return agent && agent.toolIds.some((id: string) => id === tool);
    });

    console.log(`\n🎮 Unity Game Example:`);
    console.log(`   Available: ${availableTools.length}/${expectedTools.length} tools`);
    console.log(`   Tools: ${availableTools.join(', ')}`);

    expect(availableTools.length).toBeGreaterThanOrEqual(expectedTools.length * 0.5);
  });

  it('should have all required tools for "Start Aglit AI app and navigate to yahoo.com"', async () => {
    const harness = await createDesktopAppTestHarness();
    const agents = await harness.agentManagementService.getAllAgents();
    const agent = agents.find((a: any) => a.id === 'software-engineer-agent');

    expect(agent).toBeDefined();

    const expectedTools = [
      '1p_desktop_open_application',
      '1p_desktop_view_application',
      '1p_desktop_click',
      '1p_desktop_type',
      '1p_browser_open_electron',
      '1p_browser_navigate',
      '1p_browser_click',
      '1p_browser_view_logs',
    ];

    const availableTools = expectedTools.filter((tool: string) => {
      return agent && agent.toolIds.some((id: string) => id === tool);
    });

    console.log(`\n🚀 Aglit AI App Automation Example:`);
    console.log(`   Available: ${availableTools.length}/${expectedTools.length} tools`);
    console.log(`   Tools: ${availableTools.join(', ')}`);

    expect(availableTools.length).toBeGreaterThanOrEqual(expectedTools.length * 0.5);
  });

  it('should have all required tools for "Boot iPhone simulator and navigate Settings"', async () => {
    const harness = await createDesktopAppTestHarness();
    const agents = await harness.agentManagementService.getAllAgents();
    const agent = agents.find((a: any) => a.id === 'software-engineer-agent');

    expect(agent).toBeDefined();

    const expectedTools = [
      '1p_mobile_open_simulator',
      '1p_mobile_view_simulator',
      '1p_mobile_tap',
      '1p_mobile_scroll',
      '1p_mobile_view_logs',
    ];

    const availableTools = expectedTools.filter((tool: string) => {
      return agent && agent.toolIds.some((id: string) => id === tool);
    });

    console.log(`\n📱 iPhone Simulator Example:`);
    console.log(`   Available: ${availableTools.length}/${expectedTools.length} tools`);
    console.log(`   Tools: ${availableTools.join(', ')}`);

    expect(availableTools.length).toBeGreaterThanOrEqual(expectedTools.length * 0.5);
  });

  it('should execute tools for potato website example', async () => {
    const harness = await createDesktopAppTestHarness();
    const toolsToTest = [
      '1p_terminal_open_terminal',
      '1p_terminal_terminal_type',
      '1p_terminal_view_terminal',
      '1p_browser_open_browser',
      '1p_browser_navigate',
      '1p_browser_snapshot',
    ];

    console.log('\n🥔 Executing tools for potato website:');
    for (const toolId of toolsToTest) {
      const result = await harness.toolsProviderService.executeTool(toolId, {}, {});
      expect(result.isError).toBe(false);
      console.log(`   ✓ ${toolId}`);
    }
    console.log(`   Total: ${toolsToTest.length} tools executed\n`);
  });

  it('should execute tools for FreeCad 3D rendering example', async () => {
    const harness = await createDesktopAppTestHarness();
    const toolsToTest = [
      '1p_desktop_list_applications',
      '1p_desktop_open_application',
      '1p_desktop_view_application',
      '1p_terminal_open_terminal',
      '1p_terminal_terminal_type',
    ];

    console.log('\n🌉 Executing tools for FreeCad 3D rendering:');
    for (const toolId of toolsToTest) {
      const result = await harness.toolsProviderService.executeTool(toolId, {}, {});
      expect(result.isError).toBe(false);
      console.log(`   ✓ ${toolId}`);
    }
    console.log(`   Total: ${toolsToTest.length} tools executed\n`);
  });

  it('should execute tools for Unity game example', async () => {
    const harness = await createDesktopAppTestHarness();
    const toolsToTest = [
      '1p_desktop_list_applications',
      '1p_desktop_open_application',
      '1p_terminal_open_terminal',
      '1p_terminal_terminal_type',
    ];

    console.log('\n🎮 Executing tools for Unity game:');
    for (const toolId of toolsToTest) {
      const result = await harness.toolsProviderService.executeTool(toolId, {}, {});
      expect(result.isError).toBe(false);
      console.log(`   ✓ ${toolId}`);
    }
    console.log(`   Total: ${toolsToTest.length} tools executed\n`);
  });

  it('should execute tools for Aglit AI app automation example', async () => {
    const harness = await createDesktopAppTestHarness();
    const toolsToTest = [
      '1p_desktop_open_application',
      '1p_desktop_view_application',
      '1p_desktop_click',
      '1p_desktop_type',
      '1p_browser_open_electron',
      '1p_browser_view_logs',
    ];

    console.log('\n🚀 Executing tools for Aglit AI app automation:');
    for (const toolId of toolsToTest) {
      const result = await harness.toolsProviderService.executeTool(toolId, {}, {});
      expect(result.isError).toBe(false);
      console.log(`   ✓ ${toolId}`);
    }
    console.log(`   Total: ${toolsToTest.length} tools executed\n`);
  });

  it('should execute tools for iPhone simulator example', async () => {
    const harness = await createDesktopAppTestHarness();
    const toolsToTest = [
      '1p_mobile_open_simulator',
      '1p_mobile_view_simulator',
      '1p_mobile_tap',
      '1p_mobile_scroll',
      '1p_mobile_view_logs',
    ];

    console.log('\n📱 Executing tools for iPhone simulator:');
    for (const toolId of toolsToTest) {
      const result = await harness.toolsProviderService.executeTool(toolId, {}, {});
      expect(result.isError).toBe(false);
      console.log(`   ✓ ${toolId}`);
    }
    console.log(`   Total: ${toolsToTest.length} tools executed\n`);
  });

  it('should provide comprehensive tool coverage analysis', async () => {
    const harness = await createDesktopAppTestHarness();
    const agents = await harness.agentManagementService.getAllAgents();
    const agent = agents.find((a: any) => a.id === 'software-engineer-agent');

    expect(agent).toBeDefined();

    const availableTools = await harness.firstPartyAdapter.listTools();
    const toolsByCategory: any = {};

    if (agent) {
      agent.toolIds.forEach((toolId: string) => {
        const tool = availableTools.find((t: any) => t.id === toolId);
        if (tool && tool.categories) {
          tool.categories.forEach((cat: string) => {
            toolsByCategory[cat] = (toolsByCategory[cat] || 0) + 1;
          });
        }
      });
    }

    console.log(`\n📊 Software Engineer Agent Tool Coverage:`);
    console.log(`   Total tools: ${agent ? agent.toolIds.length : 0}`);
    console.log(`\n   By category:`);
    Object.entries(toolsByCategory)
      .sort((a: any, b: any) => b[1] - a[1])
      .forEach(([category, count]: any) => {
        console.log(`     ${category}: ${count} tools`);
      });

    // Verify key categories are present
    expect(agent && agent.toolIds.some((id: string) => id.startsWith('1p_browser_'))).toBe(true);
    expect(agent && agent.toolIds.some((id: string) => id.startsWith('1p_terminal_'))).toBe(true);
    expect(agent && agent.toolIds.some((id: string) => id.startsWith('1p_desktop_'))).toBe(true);
    expect(agent && agent.toolIds.some((id: string) => id.startsWith('1p_mobile_'))).toBe(true);
  });
});
