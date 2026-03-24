import path from 'path';

import { TestHarness, type ToolExecutionResult } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 120000;

type WorkspaceReference = Record<string, unknown> & {
  id?: string;
  sourcePath?: string;
  packageRoot?: string;
  source?: string;
};

const getResultData = (result: ToolExecutionResult): Record<string, unknown> => {
  const meta = result.rawResult?._meta?.result;
  if (meta && typeof meta === 'object') {
    return meta as Record<string, unknown>;
  }
  if (result.rawResult && typeof result.rawResult === 'object') {
    return result.rawResult as Record<string, unknown>;
  }
  return {};
};

const extractIds = (items: unknown): string[] => {
  if (!Array.isArray(items)) {
    return [];
  }
  return items
    .map(item => {
      if (!item || typeof item !== 'object') {
        return undefined;
      }
      const record = item as Record<string, unknown>;
      if (typeof record.id === 'string') {
        return record.id;
      }
      const nestedTool =
        record.tool && typeof record.tool === 'object'
          ? (record.tool as Record<string, unknown>)
          : undefined;
      return typeof nestedTool?.id === 'string' ? nestedTool.id : undefined;
    })
    .filter((value): value is string => typeof value === 'string' && value.length > 0);
};

const isNotFoundResult = (result: ToolExecutionResult): boolean => {
  const responseText = (result.response || '').toLowerCase();
  if (responseText.includes('not found')) {
    return true;
  }
  const metaError = result.rawResult?._meta?.error;
  return typeof metaError === 'string' && metaError.toLowerCase().includes('not found');
};

const isScopedGetDenied = (result: ToolExecutionResult): boolean =>
  result.success === false || isNotFoundResult(result);

const normalizePathForComparison = (value: string): string =>
  path.resolve(value).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

const extractWorkspaceReferences = (result: ToolExecutionResult): WorkspaceReference[] => {
  const data = getResultData(result);
  return Array.isArray(data.references) ? (data.references as WorkspaceReference[]) : [];
};

const listWorkspaceReferences = async (harness: TestHarness): Promise<WorkspaceReference[]> => {
  const listResult = await harness.executeTool(
    'p1_workspaces',
    { action: 'list_references' },
    'root-agent'
  );
  if (!listResult.success) {
    throw new Error(`Failed to list workspace references: ${listResult.error || listResult.response}`);
  }
  return extractWorkspaceReferences(listResult);
};

const findWorkspaceByPackagePath = (
  references: WorkspaceReference[],
  packagePath: string
): WorkspaceReference | undefined => {
  const normalizedTarget = normalizePathForComparison(packagePath);
  return references.find(reference => {
    const candidates = [reference.packageRoot, reference.sourcePath, reference.source]
      .map(value => (typeof value === 'string' ? value.trim() : ''))
      .filter(Boolean);
    return candidates.some(candidate => normalizePathForComparison(candidate) === normalizedTarget);
  });
};

const registerWorkspace = async (
  harness: TestHarness,
  packageRelativePath: string
): Promise<string> => {
  const packagePath = path.resolve(process.cwd(), packageRelativePath);
  const registerResult = await harness.executeTool(
    'p1_workspaces',
    {
      action: 'register_reference',
      sourceType: 'local_path',
      packagePath,
      updatePreference: 'latest',
    },
    'root-agent'
  );
  if (!registerResult.success) {
    throw new Error(`Failed to register workspace package "${packageRelativePath}"`);
  }

  const payload = getResultData(registerResult);
  const workspaceId = (() => {
    if (typeof payload.workspaceId === 'string' && payload.workspaceId.trim().length > 0) {
      return payload.workspaceId.trim();
    }
    const reference =
      payload.reference && typeof payload.reference === 'object'
        ? (payload.reference as Record<string, unknown>)
        : undefined;
    if (reference && typeof reference.id === 'string' && reference.id.trim().length > 0) {
      return reference.id.trim();
    }
    return undefined;
  })();
  if (!workspaceId) {
    throw new Error(`Workspace id missing for package "${packageRelativePath}"`);
  }
  return workspaceId;
};

const resolveWorkspace = async (
  harness: TestHarness,
  packageRelativePath: string
): Promise<{ workspaceId: string; created: boolean }> => {
  const packagePath = path.resolve(process.cwd(), packageRelativePath);
  const existing = findWorkspaceByPackagePath(await listWorkspaceReferences(harness), packagePath);
  if (existing?.id && existing.id.trim().length > 0) {
    return { workspaceId: existing.id.trim(), created: false };
  }
  return {
    workspaceId: await registerWorkspace(harness, packageRelativePath),
    created: true,
  };
};

describe('Workspace-scoped system tools E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;

  let workspaceA: { id: string } | null = null;
  let workspaceB: { id: string } | null = null;

  let createdTaskId: string | null = null;
  let createdAgentId: string | null = null;
  let createdToolId: string | null = null;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();
    try {
      serverAvailable = await harness.ensureServerAvailable({
        timeoutMs: 20000,
        attempts: 8,
        delayMs: 2000,
      });
    } catch (error: any) {
      serverAvailable = false;
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      console.log(`   ${error?.message || error}`);
      return;
    }

    const firstWorkspace = await resolveWorkspace(harness, 'packages/default-workspace');
    const secondWorkspace = await resolveWorkspace(harness, 'packages/enterprise-workspace');
    if (firstWorkspace.workspaceId === secondWorkspace.workspaceId) {
      throw new Error('Expected two distinct workspace IDs for scoping assertions.');
    }

    workspaceA = { id: firstWorkspace.workspaceId };
    workspaceB = { id: secondWorkspace.workspaceId };
  }, TEST_TIMEOUT_MS);

  afterAll(async () => {
    if (!serverAvailable) return;

    try {
      if (createdTaskId && workspaceA) {
        await harness.executeTool(
          'p1_task',
          { action: 'delete', workspaceId: workspaceA.id, taskId: createdTaskId },
          'root-agent'
        );
      }
      if (createdAgentId && workspaceA) {
        await harness.executeTool(
          'p1_agent',
          { action: 'delete', workspaceId: workspaceA.id, agentId: createdAgentId },
          'root-agent'
        );
      }
      if (createdToolId && workspaceA) {
        await harness.executeTool(
          'p1_tool',
          { action: 'delete', workspaceId: workspaceA.id, toolId: createdToolId },
          'root-agent'
        );
      }

    } finally {
      await harness.cleanup();
    }
  });

  it(
    'creates task/agent/tool in workspace A and scopes list/get to that workspace',
    async () => {
      if (!serverAvailable || !workspaceA || !workspaceB) return;

      const nonce = Date.now();
      const taskName = `Workspace Scoped Task ${nonce}`;
      const agentName = `Workspace Scoped Agent ${nonce}`;
      const toolName = `WS Tool ${nonce}`;

      const taskCreate = await harness.executeTool(
        'p1_task',
        {
          action: 'create',
          workspaceId: workspaceA.id,
          name: taskName,
          status: 'draft',
          trigger: [{ type: 'scenario', scenarioId: `workspace-scope-${nonce}` }],
          sequence: {
            tool: {
              id: `wait-${nonce}`,
              type: 'call-tool',
              config: {
                toolId: 'p1_system',
                arguments: { action: 'wait', seconds: 1 },
              },
            },
          },
        },
        'root-agent'
      );
      expect(taskCreate.success).toBe(true);
      const taskCreateData = getResultData(taskCreate);
      const taskId =
        typeof taskCreateData.taskId === 'string'
          ? taskCreateData.taskId
          : typeof (taskCreateData.task as Record<string, unknown> | undefined)?.id === 'string'
            ? ((taskCreateData.task as Record<string, unknown>).id as string)
            : undefined;
      expect(taskId).toBeTruthy();
      createdTaskId = taskId ?? null;

      const taskListA = await harness.executeTool(
        'p1_task',
        { action: 'list', workspaceId: workspaceA.id },
        'root-agent'
      );
      expect(taskListA.success).toBe(true);
      const taskIdsA = extractIds(getResultData(taskListA).tasks);
      expect(taskIdsA).toContain(taskId);

      const taskListB = await harness.executeTool(
        'p1_task',
        { action: 'list', workspaceId: workspaceB.id },
        'root-agent'
      );
      expect(taskListB.success).toBe(true);
      const taskIdsB = extractIds(getResultData(taskListB).tasks);
      expect(taskIdsB).not.toContain(taskId);

      const taskGetWrongWorkspace = await harness.executeTool(
        'p1_task',
        { action: 'get', workspaceId: workspaceB.id, taskId },
        'root-agent'
      );
      expect(isScopedGetDenied(taskGetWrongWorkspace)).toBe(true);

      const agentCreate = await harness.executeTool(
        'p1_agent',
        {
          action: 'create',
          workspaceId: workspaceA.id,
          name: agentName,
          systemPrompt: 'You are a workspace-scoping test agent.',
          toolIds: ['p1_system'],
        },
        'root-agent'
      );
      expect(agentCreate.success).toBe(true);
      const agentCreateData = getResultData(agentCreate);
      const agentId =
        typeof agentCreateData.agentId === 'string'
          ? agentCreateData.agentId
          : typeof (agentCreateData.config as Record<string, unknown> | undefined)?.id === 'string'
            ? ((agentCreateData.config as Record<string, unknown>).id as string)
            : undefined;
      expect(agentId).toBeTruthy();
      createdAgentId = agentId ?? null;

      const agentListA = await harness.executeTool(
        'p1_agent',
        { action: 'list', workspaceId: workspaceA.id },
        'root-agent'
      );
      expect(agentListA.success).toBe(true);
      const agentIdsA = extractIds(getResultData(agentListA).agents);
      expect(agentIdsA).toContain(agentId);

      const agentListB = await harness.executeTool(
        'p1_agent',
        { action: 'list', workspaceId: workspaceB.id },
        'root-agent'
      );
      expect(agentListB.success).toBe(true);
      const agentIdsB = extractIds(getResultData(agentListB).agents);
      expect(agentIdsB).not.toContain(agentId);

      const agentGetWrongWorkspace = await harness.executeTool(
        'p1_agent',
        { action: 'get', workspaceId: workspaceB.id, agentId },
        'root-agent'
      );
      expect(isScopedGetDenied(agentGetWrongWorkspace)).toBe(true);

      const toolCreate = await harness.executeTool(
        'p1_tool',
        {
          action: 'create',
          workspaceId: workspaceA.id,
          name: toolName,
          description: 'Workspace-scoped E2E test tool',
          categories: ['Shell'],
          inputSchema: { type: 'object', properties: {} },
          outputSchema: {
            type: 'object',
            properties: { success: { type: 'boolean' } },
          },
          useTemplate: 'bash',
        },
        'root-agent'
      );
      expect(toolCreate.success).toBe(true);
      const toolCreateData = getResultData(toolCreate);
      const toolId = (() => {
        if (typeof toolCreateData.toolId === 'string') {
          const candidate = toolCreateData.toolId.trim();
          if (candidate.startsWith('custom_')) {
            return candidate;
          }
        }
        const nestedTool =
          toolCreateData.tool && typeof toolCreateData.tool === 'object'
            ? (toolCreateData.tool as Record<string, unknown>)
            : undefined;
        if (nestedTool && typeof nestedTool.id === 'string') {
          const candidate = nestedTool.id.trim();
          if (candidate.startsWith('custom_')) {
            return candidate;
          }
        }
        const responseMatch = (toolCreate.response || '').match(/ID:\s*(custom_[^\n\s\]]+)/);
        if (responseMatch && typeof responseMatch[1] === 'string') {
          return responseMatch[1].trim();
        }
        return undefined;
      })();
      expect(toolId).toBeTruthy();
      createdToolId = toolId ?? null;

      const toolListA = await harness.executeTool(
        'p1_tool',
        { action: 'list', workspaceId: workspaceA.id },
        'root-agent'
      );
      expect(toolListA.success).toBe(true);
      const customToolIdsA = extractIds(getResultData(toolListA).customTools);
      expect(customToolIdsA).toContain(toolId);

      const toolListB = await harness.executeTool(
        'p1_tool',
        { action: 'list', workspaceId: workspaceB.id },
        'root-agent'
      );
      expect(toolListB.success).toBe(true);
      const customToolIdsB = extractIds(getResultData(toolListB).customTools);
      expect(customToolIdsB).not.toContain(toolId);

      const toolGetWrongWorkspace = await harness.executeTool(
        'p1_tool',
        { action: 'get', workspaceId: workspaceB.id, toolId },
        'root-agent'
      );
      expect(isScopedGetDenied(toolGetWrongWorkspace)).toBe(true);
    },
    TEST_TIMEOUT_MS
  );
});
