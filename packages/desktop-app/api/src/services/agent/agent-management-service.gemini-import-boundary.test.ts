import * as fs from 'node:fs';
import * as path from 'node:path';

const serviceSource = fs.readFileSync(
  path.join(__dirname, 'agent-management-service.ts'),
  'utf8'
);

describe('AgentManagementService Gemini CLI import boundary', () => {
  it('does not import Gemini CLI core private implementation modules', () => {
    expect(serviceSource).not.toMatch(/@google\/gemini-cli-core\/dist\/src/);
  });

  it('has no callers left for the removed account-tier probe and tool delay', () => {
    const removedIdentifiers = [
      'getOauthClient',
      'setupUser',
      'AuthType',
      'geminiProStatusCache',
      'probeGeminiProAccountStatus',
      'readGeminiProAccountStatus',
      'resolveGeminiMinimumToolDurationMs',
      'waitForMinimumToolDuration',
      'geminiMinimumToolDurationMs',
      'GEMINI_MIN_TOOL_DURATION_MS',
      'GEMINI_PRO_STATUS_CACHE_TTL_MS',
    ];

    for (const identifier of removedIdentifiers) {
      expect(serviceSource).not.toContain(identifier);
    }
  });
});
