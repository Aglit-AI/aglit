/**
 * E2E test: invoke custom_web_google_analytics and check the full response.
 *
 * Run with:
 *   npx tsx packages/default-workspace/src/tools/custom_web_google_analytics/custom_google_analytics.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();

async function main() {
  await harness.ensureServerAvailable({ throwOnFailure: true });

  console.log('Invoking custom_web_google_analytics ask...');
  const result = await harness.executeTool(
    'p1_custom',
    {
      action: 'invoke',
      x_aglit_tool_name: 'custom_web_google_analytics',
      payload: { action: 'ask', query: 'How many users did we have yesterday?' },
    },
    'root-agent',
    { timeout: 120_000 }
  );

  console.log(JSON.stringify(result, null, 2));

  const data = (result as any)?.data;
  const success = (result as any)?.success;
  const querySubmitted = data?.querySubmitted;
  const responseFound = data?.responseFound;

  console.log('\n--- Summary ---');
  console.log('success:', success);
  console.log('querySubmitted:', querySubmitted);
  console.log('submitMethod:', data?.submitMethod);
  console.log('responseFound:', responseFound);
  console.log('responseText:', data?.responseText?.slice(0, 200));

  await harness.cleanup();
  process.exit(0);
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
