import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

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

(globalThis as { ReadableStream?: typeof ReadableStream }).ReadableStream ??= ReadableStream;
(globalThis as { MessagePort?: typeof MessagePort }).MessagePort ??= MessagePort;
(globalThis as { MessageChannel?: typeof MessageChannel }).MessageChannel ??= MessageChannel;

import type { ToolId } from '@aglit-ai/types';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { AgentManagementService } =
  require('./agent-management-service') as typeof import('./agent-management-service');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { PausedToolService } =
  require('./paused-tool-service') as typeof import('./paused-tool-service');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { InMemoryStorageManager } =
  require('../../testing/in-memory-storage-manager') as typeof import('../../testing/in-memory-storage-manager');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { createDesktopAppTestHarness } =
  require('../../testing/ipc-test-harness') as typeof import('../../testing/ipc-test-harness');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const workspaceService =
  require('../workspace/workspace-service') as typeof import('../workspace/workspace-service');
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

  it('hydrates root with first-party tools and default custom web tools', async () => {
    const harness = await createDesktopAppTestHarness();
    const rootAgent = await harness.agentManagementService.getAgent('root-agent');

    expect(rootAgent).toBeDefined();
    expect(rootAgent?.toolIds.length).toBeGreaterThan(0);
    expect(rootAgent?.toolIds).toEqual(
      expect.arrayContaining([
        'custom_web_google',
        'custom_web_google_docs',
        'custom_web_google_sheets',
        'custom_web_yahoo',
      ])
    );
    expect(
      rootAgent?.toolIds.every(id => id.startsWith('p1_') || id.startsWith('custom_web_'))
    ).toBe(true);
    expect(rootAgent?.toolIds.some(id => id.startsWith('local_'))).toBe(false);
    expect(rootAgent?.toolIds.some(id => id.startsWith('p3_'))).toBe(false);
  });

  it('supports base-agent inheritance with extendedSystemPrompt and systemPrompt override', async () => {
    const harness = await createDesktopAppTestHarness();
    const primaryToolId = harness.manifest.toolIds[0] as ToolId;
    const secondaryToolId = (harness.manifest.toolIds[1] as ToolId | undefined) ?? primaryToolId;

    const baseAgent = await harness.agentManagementService.createAgent({
      name: 'Inheritance Base Agent',
      shortDescription: 'Base agent for inheritance test',
      systemPrompt: 'Base system prompt content.',
      toolIds: [primaryToolId],
      categories: ['Test'],
    });

    const extendedAgent = await harness.agentManagementService.createAgent({
      name: 'Inheritance Extended Agent',
      shortDescription: 'Child agent using extended system prompt',
      baseAgentId: baseAgent.id,
      extendedSystemPrompt: 'Extended child prompt content.',
      toolIds: [secondaryToolId],
      categories: ['Test'],
    });

    const resolvedExtended = await harness.agentManagementService.getAgent(extendedAgent.id);
    expect(resolvedExtended).toBeDefined();
    expect(resolvedExtended?.systemPrompt).toContain('Base system prompt content.');
    expect(resolvedExtended?.systemPrompt).toContain('Extended child prompt content.');
    expect(resolvedExtended?.toolIds).toEqual(
      expect.arrayContaining([primaryToolId, secondaryToolId])
    );

    const overrideAgent = await harness.agentManagementService.createAgent({
      name: 'Inheritance Override Agent',
      shortDescription: 'Child agent overriding base system prompt',
      baseAgentId: baseAgent.id,
      systemPrompt: 'Child override prompt only.',
      toolIds: [secondaryToolId],
      categories: ['Test'],
    });

    const resolvedOverride = await harness.agentManagementService.getAgent(overrideAgent.id);
    expect(resolvedOverride).toBeDefined();
    expect(resolvedOverride?.systemPrompt).toContain('Child override prompt only.');
    expect(resolvedOverride?.systemPrompt).not.toContain('Base system prompt content.');
  });

  it('inherits root-agent default tools when a child declares its own tools', async () => {
    const harness = await createDesktopAppTestHarness();
    const childAgent = await harness.agentManagementService.createAgent({
      name: 'Enterprise Root Child',
      shortDescription: 'Child agent inheriting root tools',
      baseAgentId: 'root-agent',
      toolIds: ['p1_approvals'],
      categories: ['Test'],
    });

    const resolvedChild = await harness.agentManagementService.getAgent(childAgent.id);

    expect(resolvedChild?.toolIds).toEqual(
      expect.arrayContaining([
        'custom_web_google_docs',
        'custom_web_google_sheets',
        'custom_web_yahoo',
        'p1_approvals',
      ])
    );
  });

  it('enforces one-level base-agent inheritance', async () => {
    const harness = await createDesktopAppTestHarness();
    const toolId = harness.manifest.toolIds[0] as ToolId;

    const baseAgent = await harness.agentManagementService.createAgent({
      name: 'One Level Base',
      shortDescription: 'Base agent for one-level inheritance check',
      systemPrompt: 'Top-level base prompt.',
      toolIds: [toolId],
      categories: ['Test'],
    });

    const childAgent = await harness.agentManagementService.createAgent({
      name: 'One Level Child',
      shortDescription: 'First-level inherited agent',
      baseAgentId: baseAgent.id,
      extendedSystemPrompt: 'First-level extension.',
      toolIds: [toolId],
      categories: ['Test'],
    });

    await expect(
      harness.agentManagementService.createAgent({
        name: 'One Level Grandchild',
        shortDescription: 'Invalid second-level inherited agent',
        baseAgentId: childAgent.id,
        extendedSystemPrompt: 'Second-level extension should be rejected.',
        toolIds: [toolId],
        categories: ['Test'],
      })
    ).rejects.toThrow('one level');
  });

  it('resolves managed agents by canonical original id for evaluation-style lookups', async () => {
    const harness = await createDesktopAppTestHarness();
    const toolId = harness.manifest.toolIds[0] as ToolId;

    const snapshotSpy = jest
      .spyOn(workspaceService, 'getManagedResourcesSnapshot')
      .mockResolvedValue({
        generatedAt: new Date().toISOString(),
        references: [],
        agents: [
          {
            id: '1234567890abcdef-fixture-meridian-agent',
            agent: {
              id: '123abcdef-fixture-meridian-agent',
              name: 'Meridian Lucas',
              shortDescription: 'Managed Meridian agent',
              systemPrompt: 'Test managed prompt',
              toolIds: [toolId],
              categories: ['Managed'],
              importSource: {
                agentId: 'fixture-meridian-agent',
                externalAgentId: 'fixture-meridian-agent',
                importedAt: new Date().toISOString(),
                sourceUrl: 'package:meridian-ai-aglit',
              },
              managedSource: {
                slug: 'meridian-ai-aglit',
                resourceId: '123abcdef-fixture-meridian-agent',
              },
            } as any,
            source: {
              workspaceId: '1234567890abcdef',
              slug: 'meridian-ai-aglit',
              sourcePath: '/tmp/meridian-ai-aglit',
              deepLink: 'aglit-ai://aglits/1234567890abcdef',
            },
          },
        ],
        tasks: [],
        customTools: [],
        skills: [],
        widgets: [],
        conflicts: [],
      });

    try {
      const resolved = await harness.agentManagementService.getAgent('fixture-meridian-agent');
      expect(resolved).toBeDefined();
      expect(resolved?.name).toBe('Meridian Lucas');
      expect(resolved?.toolIds).toContain(toolId);
    } finally {
      snapshotSpy.mockRestore();
    }
  });

  it('prefers managed workspace metadata over persisted unscoped agents with the same original id', async () => {
    const harness = await createDesktopAppTestHarness();
    const toolId = harness.manifest.toolIds[0] as ToolId;
    const agentId = 'persisted-meridian-agent';

    (harness.agentManagementService as any).userCreatedAgents.set(agentId, {
      id: agentId,
      name: 'Persisted Meridian',
      shortDescription: 'Persisted unscoped agent',
      systemPrompt: 'Persisted prompt',
      toolIds: [toolId],
      categories: ['Persisted'],
      importSource: {
        agentId,
        externalAgentId: agentId,
        importedAt: new Date().toISOString(),
        sourceUrl: 'package:meridian-ai-aglit',
      },
    });

    const snapshotSpy = jest
      .spyOn(workspaceService, 'getManagedResourcesSnapshot')
      .mockResolvedValue({
        generatedAt: new Date().toISOString(),
        references: [],
        agents: [
          {
            id: '1234567890abcdef-persisted-meridian-agent',
            agent: {
              id: '123abcdef-persisted-meridian-agent',
              name: 'Managed Meridian',
              shortDescription: 'Managed workspace agent',
              systemPrompt: 'Managed prompt',
              toolIds: [toolId],
              categories: ['Managed'],
              importSource: {
                agentId,
                externalAgentId: agentId,
                importedAt: new Date().toISOString(),
                sourceUrl: 'package:meridian-ai-aglit',
              },
              managedSource: {
                slug: 'meridian-ai-aglit',
                resourceId: '123abcdef-persisted-meridian-agent',
                workspaceId: '1234567890abcdef',
              },
            } as any,
            source: {
              workspaceId: '1234567890abcdef',
              slug: 'meridian-ai-aglit',
              sourcePath: '/tmp/meridian-ai-aglit',
              deepLink: 'aglit-ai://aglits/1234567890abcdef',
            },
          },
        ],
        tasks: [],
        customTools: [],
        skills: [],
        widgets: [],
        conflicts: [],
      });

    try {
      const resolved = await harness.agentManagementService.getAgent(agentId);
      expect(resolved).toBeDefined();
      expect(resolved?.id).toBe('123abcdef-persisted-meridian-agent');
      expect(resolved?.name).toBe('Managed Meridian');
      expect((resolved as any)?.managedSource?.workspaceId).toBe('1234567890abcdef');
    } finally {
      snapshotSpy.mockRestore();
    }
  });
});
