/**
 * Standalone workspace-scoping smoke test for p1_task / p1_agent / p1_tool.
 *
 * Run with dev server active:
 *   pnpm run dev
 *   npx tsx packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/workspace-scoped-system-tools.standalone.ts
 */

import path from 'path';

import { TestHarness, type ToolExecutionResult } from '@aglit-ai/testing';
import type { ToolInput } from '@aglit-ai/types';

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
      const tool =
        record.tool && typeof record.tool === 'object'
          ? (record.tool as Record<string, unknown>)
          : null;
      return typeof tool?.id === 'string' ? tool.id : undefined;
    })
    .filter((value): value is string => typeof value === 'string' && value.length > 0);
};

const assertTrue = (condition: unknown, message: string): void => {
  if (!condition) {
    throw new Error(message);
  }
};

const assertContains = (list: string[], value: string, label: string): void => {
  if (!list.includes(value)) {
    throw new Error(`${label}: expected "${value}" in [${list.join(', ')}]`);
  }
};

const assertNotContains = (list: string[], value: string, label: string): void => {
  if (list.includes(value)) {
    throw new Error(`${label}: did not expect "${value}" in [${list.join(', ')}]`);
  }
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
  assertTrue(
    listResult.success,
    `Workspace list failed: ${listResult.error || listResult.response}`
  );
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
  const registerArgs = {
    action: 'register_reference',
    sourceType: 'local_path',
    packagePath,
    updatePreference: 'latest',
  } as any;
  const registerResult = await harness.executeTool(
    'p1_workspaces',
    registerArgs,
    'root-agent'
  );
  assertTrue(
    registerResult.success,
    `Workspace registration failed for "${packageRelativePath}": ${
      registerResult.error || registerResult.response
    }`
  );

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
    throw new Error(`Workspace ID not returned for "${packageRelativePath}"`);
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

async function main() {
  const harness = new TestHarness();
  const available = await harness.ensureServerAvailable({
    timeoutMs: 20000,
    attempts: 8,
    delayMs: 2000,
  });
  if (!available) {
    throw new Error(`Server not available at ${harness.baseUrl}. Start with: pnpm run dev`);
  }

  let workspaceA: { id: string; created: boolean } | null = null;
  let workspaceB: { id: string; created: boolean } | null = null;
  let createdTaskId: string | null = null;
  let createdAgentId: string | null = null;
  let createdToolId: string | null = null;

  try {
    const trackedA = await resolveWorkspace(harness, 'packages/default-workspace');
    const trackedB = await resolveWorkspace(harness, 'packages/enterprise-workspace');
    assertTrue(
      trackedA.workspaceId !== trackedB.workspaceId,
      'Expected two distinct workspace IDs for scoping checks'
    );
    workspaceA = { id: trackedA.workspaceId, created: trackedA.created };
    workspaceB = { id: trackedB.workspaceId, created: trackedB.created };

    const nonce = Date.now();
    const taskName = `Workspace Scoped Task ${nonce}`;
    const agentName = `Workspace Scoped Agent ${nonce}`;
    const toolName = `WS Tool ${nonce}`;

    console.log(`Using workspace A: ${workspaceA.id}`);
    console.log(`Using workspace B: ${workspaceB.id}`);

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
              agentId: 'root-agent',
              arguments: { action: 'wait', seconds: 1 },
            },
          },
        },
      },
      'root-agent'
    );
    assertTrue(taskCreate.success, `Task create failed: ${taskCreate.error || taskCreate.response}`);
    const taskCreateData = getResultData(taskCreate);
    const taskIdValue = (() => {
      if (typeof taskCreateData.taskId === 'string') {
        return taskCreateData.taskId.trim();
      }
      const nestedTask =
        taskCreateData.task && typeof taskCreateData.task === 'object'
          ? (taskCreateData.task as Record<string, unknown>)
          : undefined;
      if (nestedTask && typeof nestedTask.id === 'string') {
        return nestedTask.id.trim();
      }
      return '';
    })();
    if (!taskIdValue) {
      throw new Error('Task ID missing from create result');
    }
    const taskId = taskIdValue;
    createdTaskId = taskId;

    const taskListA = await harness.executeTool(
      'p1_task',
      { action: 'list', workspaceId: workspaceA.id },
      'root-agent'
    );
    assertTrue(taskListA.success, `Task list A failed: ${taskListA.error || taskListA.response}`);
    const taskIdsA = extractIds(getResultData(taskListA).tasks);
    assertContains(taskIdsA, taskId, 'Task list in workspace A');

    const taskListB = await harness.executeTool(
      'p1_task',
      { action: 'list', workspaceId: workspaceB.id },
      'root-agent'
    );
    assertTrue(taskListB.success, `Task list B failed: ${taskListB.error || taskListB.response}`);
    const taskIdsB = extractIds(getResultData(taskListB).tasks);
    assertNotContains(taskIdsB, taskId, 'Task list in workspace B');

    const taskGetWrongWorkspace = await harness.executeTool(
      'p1_task',
      { action: 'get', workspaceId: workspaceB.id, taskId },
      'root-agent'
    );
    assertTrue(isScopedGetDenied(taskGetWrongWorkspace), 'Task get should fail in wrong workspace');

    const agentCreate = await harness.executeTool(
      'p1_agent',
      {
        action: 'create',
        workspaceId: workspaceA.id,
        name: agentName,
        systemPrompt: 'You are a workspace-scoping smoke-test agent.',
        toolIds: ['p1_system'],
      },
      'root-agent'
    );
    assertTrue(
      agentCreate.success,
      `Agent create failed: ${agentCreate.error || agentCreate.response}`
    );
    const agentCreateData = getResultData(agentCreate);
    const agentIdValue = (() => {
      if (typeof agentCreateData.agentId === 'string') {
        return agentCreateData.agentId.trim();
      }
      const nestedConfig =
        agentCreateData.config && typeof agentCreateData.config === 'object'
          ? (agentCreateData.config as Record<string, unknown>)
          : undefined;
      if (nestedConfig && typeof nestedConfig.id === 'string') {
        return nestedConfig.id.trim();
      }
      return '';
    })();
    if (!agentIdValue) {
      throw new Error('Agent ID missing from create result');
    }
    const agentId = agentIdValue;
    createdAgentId = agentId;

    const agentListA = await harness.executeTool(
      'p1_agent',
      { action: 'list', workspaceId: workspaceA.id },
      'root-agent'
    );
    assertTrue(
      agentListA.success,
      `Agent list A failed: ${agentListA.error || agentListA.response}`
    );
    const agentIdsA = extractIds(getResultData(agentListA).agents);
    assertContains(agentIdsA, agentId, 'Agent list in workspace A');

    const agentListB = await harness.executeTool(
      'p1_agent',
      { action: 'list', workspaceId: workspaceB.id },
      'root-agent'
    );
    assertTrue(
      agentListB.success,
      `Agent list B failed: ${agentListB.error || agentListB.response}`
    );
    const agentIdsB = extractIds(getResultData(agentListB).agents);
    assertNotContains(agentIdsB, agentId, 'Agent list in workspace B');

    const agentGetWrongWorkspace = await harness.executeTool(
      'p1_agent',
      { action: 'get', workspaceId: workspaceB.id, agentId },
      'root-agent'
    );
    assertTrue(isScopedGetDenied(agentGetWrongWorkspace), 'Agent get should fail in wrong workspace');

    const toolListBefore = await harness.executeTool(
      'p1_tool',
      { action: 'list', workspaceId: workspaceA.id },
      'root-agent'
    );
    assertTrue(
      toolListBefore.success,
      `Tool list (before create) failed: ${toolListBefore.error || toolListBefore.response}`
    );
    const customToolIdsBefore = new Set(extractIds(getResultData(toolListBefore).customTools));

    const toolCreate = await harness.executeTool(
      'p1_tool',
      {
        action: 'create',
        workspaceId: workspaceA.id,
        name: toolName,
        description: 'Workspace-scoped standalone smoke-test tool',
        categories: ['Shell'],
        inputSchema: { type: 'object', properties: {} },
        outputSchema: { type: 'object', properties: { success: { type: 'boolean' } } },
        useTemplate: 'bash',
      },
      'root-agent'
    );
    assertTrue(toolCreate.success, `Tool create failed: ${toolCreate.error || toolCreate.response}`);
    const toolCreateData = getResultData(toolCreate);
    const toolIdValue = (() => {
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
      return '';
    })();
    const toolListA = await harness.executeTool(
      'p1_tool',
      { action: 'list', workspaceId: workspaceA.id },
      'root-agent'
    );
    assertTrue(toolListA.success, `Tool list A failed: ${toolListA.error || toolListA.response}`);
    const customToolIdsA = extractIds(getResultData(toolListA).customTools);
    const toolId =
      toolIdValue && customToolIdsA.includes(toolIdValue)
        ? toolIdValue
        : customToolIdsA.find(candidate => !customToolIdsBefore.has(candidate)) || '';
    if (!toolId) {
      throw new Error(
        `Tool ID missing from create result (value="${toolIdValue}" response="${(
          toolCreate.response || ''
        ).slice(0, 400)}" customToolsAfter=${customToolIdsA.length})`
      );
    }
    createdToolId = toolId;
    assertContains(customToolIdsA, toolId, 'Tool list in workspace A');

    const toolListB = await harness.executeTool(
      'p1_tool',
      { action: 'list', workspaceId: workspaceB.id },
      'root-agent'
    );
    assertTrue(toolListB.success, `Tool list B failed: ${toolListB.error || toolListB.response}`);
    const customToolIdsB = extractIds(getResultData(toolListB).customTools);
    assertNotContains(customToolIdsB, toolId, 'Tool list in workspace B');

    const toolGetWrongWorkspace = await harness.executeTool(
      'p1_tool',
      { action: 'get', workspaceId: workspaceB.id, toolId },
      'root-agent'
    );
    assertTrue(isScopedGetDenied(toolGetWrongWorkspace), 'Tool get should fail in wrong workspace');

    console.log('✅ Workspace-scoped create/list/get smoke test passed.');
  } finally {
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
  }
}

main().catch(error => {
  console.error('❌ Workspace-scoped smoke test failed:', error);
  process.exit(1);
});
