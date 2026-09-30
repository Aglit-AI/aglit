import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadMeshyApiKeyFromEnvFiles, redactMeshyApiKey } from './meshy-api-smoke';

describe('Meshy API smoke script helpers', () => {
  test('redacts real Meshy API keys in console output', () => {
    expect(redactMeshyApiKey('msy-1234567890abcdef')).toBe('msy-...cdef');
    expect(redactMeshyApiKey('short')).toBe('<redacted>');
  });

  test('does not redact the documented Meshy dummy key', () => {
    expect(redactMeshyApiKey('msy_dummy_api_key_for_test_mode_12345678')).toBe(
      'msy_dummy_api_key_for_test_mode_12345678'
    );
  });

  test('loads MESHY_API_KEY from local env files without printing the value', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meshy-api-smoke-'));
    try {
      fs.writeFileSync(
        path.join(tempDir, '.env.local'),
        [
          '# unrelated comments are ignored',
          'OTHER_KEY=ignored',
          'MESHY_API_KEY="msy-test-local-key"',
          '',
        ].join('\n'),
        'utf8'
      );

      expect(loadMeshyApiKeyFromEnvFiles(tempDir)).toBe('msy-test-local-key');
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
