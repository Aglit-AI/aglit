/**
 * smart-home-tool.e2e.test.ts
 *
 * E2E check for Home Assistant provider listing.
 *
 * Run with:
 *   npx tsx packages/desktop-app/api/src/services/tool/first-party-providers/smart-home/tools/smart-home-tool.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();

async function main() {
  const available = await harness.ensureServerAvailable();
  if (!available) {
    throw new Error('Server not available. Start with "pnpm run dev".');
  }

  const result = await harness.executeTool(
    'p1_device',
    { device: 'smart_home', action: 'list_providers' },
    'root-agent'
  );

  if (!result.success) {
    throw new Error(`list_providers failed: ${result.error || 'unknown error'}`);
  }

  const metaResult = result.rawResult?._meta?.result as
    | { providers?: Array<Record<string, unknown>> }
    | undefined;
  const responseText = result.response || '';
  let payload: { providers?: Array<Record<string, unknown>> } | null = null;

  if (metaResult && Array.isArray(metaResult.providers)) {
    payload = metaResult;
  } else {
    const jsonStart = responseText.indexOf('{');
    const jsonEnd = responseText.lastIndexOf('}');
    const jsonPayload =
      jsonStart >= 0 && jsonEnd > jsonStart
        ? responseText.slice(jsonStart, jsonEnd + 1)
        : responseText;
    try {
      payload = JSON.parse(jsonPayload);
    } catch {
      console.error('Failed to parse list_providers response text:', responseText);
    }
  }

  const providers = Array.isArray(payload?.providers) ? payload?.providers : [];

  if (providers.length === 0) {
    console.error('list_providers returned 0 providers.', {
      responseText,
      rawResult: result.rawResult,
    });
    throw new Error('Expected at least one provider from Home Assistant.');
  }

  console.log(`✅ list_providers returned ${providers.length} provider(s).`);
}

const IS_JEST = process.env.JEST_WORKER_ID !== undefined;

if (IS_JEST) {
  describe('Smart home tool E2E (manual)', () => {
    it.skip('skipped under Jest', () => {});
  });
} else {
  main().catch(error => {
    console.error('❌ smart-home-tool.e2e.test.ts failed:', error);
    process.exit(1);
  });
}
