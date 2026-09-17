import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createDesktopClient } from '../../packages/sdk/src/desktop-client';
import type { P1EmployeeListOutput } from '../../packages/types/src/generated/tool-schemas';

// Read-only verification through the real candidate tool boundary, without creating a chat.
async function main() {
  const argument = (name: string) => {
    const index = process.argv.indexOf(name);
    if (index < 0 || !process.argv[index + 1]) throw new Error(`${name} is required`);
    return process.argv[index + 1];
  };
  const agentId = argument('--agent-id');
  const workspaceId = argument('--workspace-id');
  const expectedEmployeeId = argument('--employee-id');
  const baseUrl = process.env.AGLIT_SDK_HTTP_BASE_URL || 'http://127.0.0.1:55217/';
  const url = new URL(baseUrl);
  assert.equal(url.protocol, 'http:');
  assert.equal(url.hostname, '127.0.0.1');
  const userData =
    process.env.AGLIT_USER_DATA_PATH ||
    path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI (Dev)');
  const { token } = JSON.parse(readFileSync(path.join(userData, 'ipc', 'sdk-ipc.json'), 'utf8'));
  assert.equal(typeof token, 'string');
  const client = createDesktopClient({ baseUrl, headers: { 'x-aglit-sdk-authorization': token } });
  const response = await client.POST('/agents/{agentId}/tools/execute', {
    params: { path: { agentId } },
    body: {
      jsonrpc: '2.0',
      id: randomUUID(),
      method: 'tools/call',
      context: { agentId },
      _meta: { persistExecution: false },
      params: {
        name: 'p1_employee',
        arguments: {
          action: 'list',
          workspace_id: workspaceId,
          x_aglit_ai_tool_reason: 'Verify task directory',
          x_aglit_ai_risk_score: 0,
        },
      },
    },
  });
  const payload = response.data as
    | {
        error?: unknown;
        result?: {
          isError?: boolean;
          _meta?: { result?: P1EmployeeListOutput };
          content?: Array<{ text?: string }>;
        };
      }
    | undefined;
  if (!payload?.result || payload.error || payload.result.isError) {
    throw new Error(
      `Candidate directory rejected the scoped request: ${JSON.stringify(payload?.error || payload?.result?.content || response.error)}`
    );
  }
  const directory = payload.result._meta?.result;
  assert.equal(directory?.action, 'list');
  assert.equal(directory?.self?.employee_id, expectedEmployeeId);
  for (const entry of [directory?.self, directory?.manager, ...(directory?.employees || [])].filter(
    Boolean
  )) {
    assert.ok(
      entry?.employee_id &&
        entry.agent_id &&
        entry.device_id &&
        entry.name &&
        entry.description?.trim(),
      'Directory must expose explicit routing, employee names, and code-owned descriptions'
    );
  }
  if (directory?.manager)
    assert.equal(directory.self?.manager_employee_id, directory.manager.employee_id);
  console.log(
    JSON.stringify(
      {
        passed: true,
        checkedAt: new Date().toISOString(),
        workspaceId,
        directory,
        proofScope: 'real candidate directory; responsive Tasks validation remains separate',
      },
      null,
      2
    )
  );
}
main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
