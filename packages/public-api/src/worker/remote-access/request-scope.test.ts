import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveRemoteRouteInputs } from './request-scope';

test('device requests use explicit device and employee selectors without workspace query routing', () => {
  const scope = resolveRemoteRouteInputs(new Request('https://staging.aglit.ai/remote-access/api/agents/employee/folder-sync?deviceId=device&employeeId=employee'));
  assert.equal(scope.target.deviceId, 'device');
  assert.equal(scope.target.employeeId, 'employee');
  assert.equal(scope.target.workspaceId, null);
});

test('retired workspace query selectors cannot select or override a remote target', () => {
  for (const name of ['workspaceId', 'workspace_id']) {
    assert.throws(() => resolveRemoteRouteInputs(new Request(`https://staging.aglit.ai/remote-access/api/agents/employee/folder-sync?deviceId=device&${name}=retired`)));
  }
});
