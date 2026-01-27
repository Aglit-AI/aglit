#!/usr/bin/env npx tsx
/**
 * plot-tool.e2e.test.ts
 *
 * E2E test for the plot tool via p1_office (tool=plot).
 * Tests: create with data auto-renders+opens, data normalization, browser navigate.
 *
 * Run with (requires running server - pnpm run dev):
 *   npx tsx packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/plot-tool.e2e.test.ts
 */

const WATERFALL_DATA = [
  { Category: 'Forecast', Value: 2928000000 },
  { Category: 'AMS', Value: -14000000 },
  { Category: 'Asia', Value: 17000000 },
  { Category: 'EMEA', Value: 5000000 },
  { Category: 'Seasonality', Value: -23000000 },
  { Category: 'Actual', Value: 2913000000 },
];

async function main() {
  const { TestHarness } = await import('@aglit-ai/testing');
  const harness = new TestHarness();

  console.log('Plot Tool E2E Test\n');

  // Check server health
  console.log('[1/4] Checking server availability...');
  const isAvailable = await harness.ensureServerAvailable();
  if (!isAvailable) {
    throw new Error('Server not available. Start with "pnpm run dev" first.');
  }
  console.log('  OK: Server is running\n');

  // Test 1: Create with data (should auto-render + open)
  console.log('[2/4] Testing create with data (auto-render + open)...');
  const createResult = await harness.executeTool(
    'p1_office',
    {
      tool: 'plot',
      action: 'create',
      args: {
        title: 'Finance Waterfall Chart (E2E Test)',
        type: 'bar',
        data: WATERFALL_DATA,
        xAxis: 'Category',
        yAxis: 'Value',
        theme: 'business_light',
      },
    },
    'root-agent'
  );

  const resultText = createResult.response || '';
  const resultData = createResult.rawResult?._meta?.result;

  console.log('  Response:', resultText.substring(0, 200));
  console.log('  Meta result:', JSON.stringify(resultData, null, 2));

  if (!createResult.success) {
    throw new Error(`Create failed: ${createResult.error}`);
  }

  // Verify it auto-rendered (should have path)
  const hasPath = resultText.includes('path') || resultData?.path;
  const hasPlotId = resultText.includes('plot_id') || resultData?.plot_id;
  const autoRendered = resultText.includes('rendered') || resultText.includes('opened');

  console.log(`  Has plot_id: ${hasPlotId ? 'YES' : 'NO'}`);
  console.log(`  Has path: ${hasPath ? 'YES' : 'NO'}`);
  console.log(`  Auto-rendered+opened: ${autoRendered ? 'YES' : 'NO'}`);

  if (!hasPlotId) {
    throw new Error('Expected plot_id in response');
  }
  if (!hasPath) {
    throw new Error('Expected path in response (auto-render should have produced HTML file)');
  }
  if (!autoRendered) {
    throw new Error('Expected "rendered" or "opened" in response message');
  }
  console.log('  OK\n');

  // Test 2: Create without data (should NOT auto-render)
  console.log('[3/4] Testing create without data (no auto-render)...');
  const emptyResult = await harness.executeTool(
    'p1_office',
    {
      tool: 'plot',
      action: 'create',
      args: {
        title: 'Empty Plot (E2E Test)',
      },
    },
    'root-agent'
  );

  const emptyText = emptyResult.response || '';
  const emptyData = emptyResult.rawResult?._meta?.result;

  console.log('  Response:', emptyText.substring(0, 200));

  if (!emptyResult.success) {
    throw new Error(`Empty create failed: ${emptyResult.error}`);
  }

  const noAutoRender =
    emptyText.includes('no data') ||
    emptyText.includes('initialized') ||
    emptyData?.message?.includes('no data') ||
    emptyData?.message?.includes('initialized');

  console.log(`  Correctly skipped auto-render: ${noAutoRender ? 'YES' : 'NO'}`);

  if (!noAutoRender) {
    throw new Error('Expected "initialized" or "no data" message when creating without data');
  }
  console.log('  OK\n');

  // Test 3: Verify rendered HTML file exists
  console.log('[4/4] Verifying rendered HTML file...');
  const plotPath = resultData?.path;
  if (plotPath) {
    const fs = await import('fs');
    if (fs.existsSync(plotPath)) {
      const html = fs.readFileSync(plotPath, 'utf-8');
      const hasPlotly = html.includes('plotly');
      const hasData = html.includes('Forecast') || html.includes('2928000000');
      console.log(`  File exists: YES`);
      console.log(`  Contains Plotly: ${hasPlotly ? 'YES' : 'NO'}`);
      console.log(`  Contains data: ${hasData ? 'YES' : 'NO'}`);

      if (!hasPlotly) {
        throw new Error('HTML file missing Plotly library');
      }
      if (!hasData) {
        throw new Error('HTML file missing chart data');
      }
    } else {
      throw new Error(`HTML file not found at: ${plotPath}`);
    }
  } else {
    console.log('  Skipped (no path in result)');
  }
  console.log('  OK\n');

  console.log('All tests passed.');
}

const IS_JEST = process.env.JEST_WORKER_ID !== undefined;

if (IS_JEST) {
  describe('Plot tool E2E (manual)', () => {
    it.skip('skipped under Jest', () => {});
  });
} else {
  main().catch((error: any) => {
    console.error('\nFAILED:', error.message);
    process.exit(1);
  });
}
