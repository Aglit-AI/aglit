import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('email group checks cover each managed employee with their own team mailbox', () => {
  const script = fileURLToPath(new URL('./check-managed-email-groups.mjs', import.meta.url));
  const env = { ...process.env };
  for (const name of [
    'AGLIT_GOOGLE_ADMIN_ACCESS_TOKEN',
    'GOOGLE_ADMIN_ACCESS_TOKEN',
    'AGLIT_GOOGLE_ADMIN_TOKEN_COMMAND',
    'GOOGLE_ADMIN_TOKEN_COMMAND',
    'AGLIT_MANAGED_EMAIL_GROUP_REQUIRED_MEMBER',
  ]) {
    delete env[name];
  }
  const result = spawnSync(process.execPath, [script, '--mode', 'settings', '--json'], {
    encoding: 'utf8',
    env,
  });
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.status, 'auth_skipped');
  assert.deepEqual(
    output.groups.map(({ email, requiredMember }) => [email, requiredMember]),
    [
      ['agle@aglit.ai', 'allen@aglit.ai'],
      ['brian@aglit.ai', 'allen@aglit.ai'],
      ['eglit@aglit.ai', 'allen@aglit.ai'],
      ['iris@aglit.ai', 'allen@aglit.ai'],
      ['mike@aglit.ai', 'allen@aglit.ai'],
      ['miki@aglit.ai', 'allen@aglit.ai'],
      ['milly@aglit.ai', 'allen@aglit.ai'],
    ]
  );
  assert.deepEqual(output.skippedWorkspaces, []);
});