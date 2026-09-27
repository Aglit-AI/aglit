import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

test('homepage login can submit session sync only to the canonical console endpoint', () => {
  const headers = readFileSync(resolve(__dirname, '../../public/_headers'), 'utf8');
  const policies = headers.split('\n').filter(line => line.includes('Content-Security-Policy:'));
  expect(policies).toHaveLength(2);
  for (const policy of policies) {
    const formAction = policy.split(';').find(directive => directive.trim().startsWith('form-action'));
    expect(formAction?.trim()).toBe(
      "form-action 'self' https://accounts.google.com https://console.aglit.ai/remote-access/api/session/sync"
    );
  }
});
