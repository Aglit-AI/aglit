#!/usr/bin/env npx tsx
/**
 * slides-tool.e2e.test.ts
 *
 * E2E test for the slides tool via p1_office (tool=slides) - creates a finance waterfall chart.
 *
 * Run with:
 *   # Direct bridge test (no server needed):
 *   npx tsx packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/slides-tool.e2e.test.ts --direct
 *
 *   # Via TestHarness (requires running server - pnpm run dev):
 *   npx tsx packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/slides-tool.e2e.test.ts
 */

import * as path from 'path';
import * as os from 'os';

// Check if running in direct mode (no server)
const isDirect = process.argv.includes('--direct');

// Waterfall chart data (from 12.9.25_Finance Waterfall Chart Mock Data.xlsx)
const WATERFALL_DATA = [
  { label: 'Forecast', value: 2928000000, isTotal: true },
  { label: 'AMS', value: -14000000, isTotal: false },
  { label: 'Asia', value: 17000000, isTotal: false },
  { label: 'EMEA', value: 5000000, isTotal: false },
  { label: 'Seasonality', value: -23000000, isTotal: false },
  { label: 'Actual', value: 2913000000, isTotal: true },
];

// Chart colors
const COLORS = {
  positive: '#2E7D32', // Green for increases
  negative: '#C62828', // Red for decreases
  total: '#1565C0', // Blue for totals (Forecast/Actual)
  background: '#1a1a2e', // Dark background
  text: '#FFFFFF', // White text
};

// Chart dimensions (in inches)
const CHART = {
  left: 1.5,
  top: 1.5,
  width: 10,
  height: 5,
  barWidth: 1.2,
  barGap: 0.4,
};

function formatCurrency(value: number): string {
  const absValue = Math.abs(value);
  if (absValue >= 1e9) {
    return `$${(value / 1e9).toFixed(1)}B`;
  } else if (absValue >= 1e6) {
    return `$${(value / 1e6).toFixed(0)}M`;
  }
  return `$${value.toLocaleString()}`;
}

// ============================================================================
// Direct Mode (uses slides-bridge directly, no server needed)
// ============================================================================

async function runDirectTest() {
  console.log('🎨 Creating Finance Waterfall Chart (Direct Mode)...\n');

  const {
    ensureSlidesEnvironment,
    createPresentation,
    addSlide,
    addText,
    addShape,
    setBackground,
    savePresentation,
    openPresentation,
  } = await import('./slides-bridge');

  // Ensure environment is set up
  console.log('📦 Setting up slides environment...');
  await ensureSlidesEnvironment();

  // Create presentation
  console.log('📊 Creating presentation...');
  const createResult = await createPresentation({
    title: 'Finance Waterfall Chart',
    width: 13.333,
    height: 7.5,
  });

  if (!createResult.success || !createResult.data?.presentation_id) {
    throw new Error(`Failed to create presentation: ${createResult.error}`);
  }

  const presentationId = createResult.data.presentation_id;
  console.log(`   ✓ Created presentation: ${presentationId}`);

  // Add a slide
  await addSlide({ presentationId, layout: 'blank' });
  console.log('   ✓ Added slide');

  // Set dark background
  await setBackground({ presentationId, slideIndex: 0, color: COLORS.background });
  console.log('   ✓ Set background');

  // Add title
  await addText({
    presentationId,
    slideIndex: 0,
    text: 'Q4 2024 Revenue Bridge',
    x: 0.5,
    y: 0.3,
    width: 12,
    height: 0.8,
    fontSize: 36,
    fontColor: COLORS.text,
    fontBold: true,
    alignment: 'center',
  });
  console.log('   ✓ Added title');

  // Calculate bar positions for waterfall
  const minValue = 2900000000;
  const maxValue = 2950000000;
  const valueRange = maxValue - minValue;

  const scaleY = (value: number): number => {
    const normalized = (value - minValue) / valueRange;
    return CHART.top + CHART.height - normalized * CHART.height;
  };

  const scaleHeight = (diff: number): number => {
    return Math.abs(diff / valueRange) * CHART.height;
  };

  let runningTotal = 0;

  for (let i = 0; i < WATERFALL_DATA.length; i++) {
    const item = WATERFALL_DATA[i];
    const x = CHART.left + i * (CHART.barWidth + CHART.barGap);

    let barY: number;
    let barHeight: number;
    let barColor: string;

    if (item.isTotal) {
      barHeight = scaleHeight(item.value - minValue);
      barY = scaleY(item.value);
      barColor = COLORS.total;
      runningTotal = item.value;
    } else {
      const prevTotal = runningTotal;
      runningTotal += item.value;

      if (item.value >= 0) {
        barY = scaleY(runningTotal);
        barHeight = scaleHeight(item.value);
        barColor = COLORS.positive;
      } else {
        barY = scaleY(prevTotal);
        barHeight = scaleHeight(item.value);
        barColor = COLORS.negative;
      }
    }

    // Add bar
    await addShape({
      presentationId,
      slideIndex: 0,
      shapeType: 'rectangle',
      x,
      y: barY,
      width: CHART.barWidth,
      height: Math.max(barHeight, 0.05),
      fillColor: barColor,
    });

    // Add value label
    const labelY = item.value >= 0 || item.isTotal ? barY - 0.35 : barY + barHeight + 0.05;
    await addText({
      presentationId,
      slideIndex: 0,
      text: formatCurrency(item.value),
      x: x - 0.1,
      y: labelY,
      width: CHART.barWidth + 0.2,
      height: 0.3,
      fontSize: 11,
      fontColor: COLORS.text,
      fontBold: true,
      alignment: 'center',
    });

    // Add category label
    await addText({
      presentationId,
      slideIndex: 0,
      text: item.label,
      x: x - 0.1,
      y: CHART.top + CHART.height + 0.15,
      width: CHART.barWidth + 0.2,
      height: 0.3,
      fontSize: 12,
      fontColor: COLORS.text,
      alignment: 'center',
    });

    console.log(`   ✓ Added bar: ${item.label} (${formatCurrency(item.value)})`);
  }

  // Save presentation
  const outputPath = path.join(os.homedir(), 'Desktop', 'Finance_Waterfall_Chart.pptx');
  const saveResult = await savePresentation({ presentationId, outputPath });

  if (!saveResult.success) {
    throw new Error(`Failed to save presentation: ${saveResult.error}`);
  }
  console.log(`\n✅ Saved to: ${outputPath}`);

  // Open the presentation
  console.log('📂 Opening presentation...');
  await openPresentation(outputPath);

  printSummary();
}

// ============================================================================
// Server Mode (uses TestHarness to execute p1_office tool via API)
// ============================================================================

async function runServerTest() {
  console.log('🎨 Creating Finance Waterfall Chart (Server Mode)...\n');

  const { TestHarness } = await import('@aglit-ai/testing');
  const harness = new TestHarness();

  // Check server health
  console.log('🔍 Checking server availability...');
  const isAvailable = await harness.ensureServerAvailable();
  if (!isAvailable) {
    throw new Error('Server not available. Start with "pnpm run dev" first.');
  }
  console.log('   ✓ Server is running\n');

  // Helper to execute slides tool
  async function executeSlides(action: string, args: Record<string, any>) {
    const result = await harness.executeTool(
      'p1_office',
      { tool: 'slides', action, args },
      'root-agent'
    );
    if (!result.success) {
      throw new Error(`p1_office (slides) ${action} failed: ${result.error}`);
    }
    return result.rawResult?._meta?.result || JSON.parse(result.response || '{}');
  }

  // Create presentation
  console.log('📊 Creating presentation...');
  const createResult = await executeSlides('create', {
    title: 'Finance Waterfall Chart',
    width: 13.333,
    height: 7.5,
  });
  const presentationId = createResult.presentation_id;
  console.log(`   ✓ Created presentation: ${presentationId}`);

  // Add a slide
  await executeSlides('add_slide', { presentation_id: presentationId, layout: 'blank' });
  console.log('   ✓ Added slide');

  // Set dark background
  await executeSlides('set_background', {
    presentation_id: presentationId,
    slide_index: 0,
    background_color: COLORS.background,
  });
  console.log('   ✓ Set background');

  // Add title
  await executeSlides('add_text', {
    presentation_id: presentationId,
    slide_index: 0,
    text: 'Q4 2024 Revenue Bridge',
    x: 0.5,
    y: 0.3,
    text_width: 12,
    text_height: 0.8,
    font_size: 36,
    font_color: COLORS.text,
    font_bold: true,
    alignment: 'center',
  });
  console.log('   ✓ Added title');

  // Calculate bar positions
  const minValue = 2900000000;
  const maxValue = 2950000000;
  const valueRange = maxValue - minValue;

  const scaleY = (value: number): number => {
    const normalized = (value - minValue) / valueRange;
    return CHART.top + CHART.height - normalized * CHART.height;
  };

  const scaleHeight = (diff: number): number => {
    return Math.abs(diff / valueRange) * CHART.height;
  };

  let runningTotal = 0;

  for (let i = 0; i < WATERFALL_DATA.length; i++) {
    const item = WATERFALL_DATA[i];
    const x = CHART.left + i * (CHART.barWidth + CHART.barGap);

    let barY: number;
    let barHeight: number;
    let barColor: string;

    if (item.isTotal) {
      barHeight = scaleHeight(item.value - minValue);
      barY = scaleY(item.value);
      barColor = COLORS.total;
      runningTotal = item.value;
    } else {
      const prevTotal = runningTotal;
      runningTotal += item.value;

      if (item.value >= 0) {
        barY = scaleY(runningTotal);
        barHeight = scaleHeight(item.value);
        barColor = COLORS.positive;
      } else {
        barY = scaleY(prevTotal);
        barHeight = scaleHeight(item.value);
        barColor = COLORS.negative;
      }
    }

    // Add bar
    await executeSlides('add_shape', {
      presentation_id: presentationId,
      slide_index: 0,
      shape_type: 'rectangle',
      x,
      y: barY,
      shape_width: CHART.barWidth,
      shape_height: Math.max(barHeight, 0.05),
      fill_color: barColor,
    });

    // Add value label
    const labelY = item.value >= 0 || item.isTotal ? barY - 0.35 : barY + barHeight + 0.05;
    await executeSlides('add_text', {
      presentation_id: presentationId,
      slide_index: 0,
      text: formatCurrency(item.value),
      x: x - 0.1,
      y: labelY,
      text_width: CHART.barWidth + 0.2,
      text_height: 0.3,
      font_size: 11,
      font_color: COLORS.text,
      font_bold: true,
      alignment: 'center',
    });

    // Add category label
    await executeSlides('add_text', {
      presentation_id: presentationId,
      slide_index: 0,
      text: item.label,
      x: x - 0.1,
      y: CHART.top + CHART.height + 0.15,
      text_width: CHART.barWidth + 0.2,
      text_height: 0.3,
      font_size: 12,
      font_color: COLORS.text,
      alignment: 'center',
    });

    console.log(`   ✓ Added bar: ${item.label} (${formatCurrency(item.value)})`);
  }

  // Save presentation
  const outputPath = path.join(os.homedir(), 'Desktop', 'Finance_Waterfall_Chart.pptx');
  await executeSlides('save', { presentation_id: presentationId, output_path: outputPath });
  console.log(`\n✅ Saved to: ${outputPath}`);

  // Open the presentation
  console.log('📂 Opening presentation...');
  await executeSlides('open', { file_path: outputPath });

  printSummary();
}

function printSummary() {
  console.log('\n🎉 Finance Waterfall Chart created successfully!');
  console.log('\nData summary (from Excel):');
  console.log('  Forecast:     $2,928,000,000');
  console.log('  - AMS:           -$14,000,000');
  console.log('  + Asia:          +$17,000,000');
  console.log('  + EMEA:           +$5,000,000');
  console.log('  - Seasonality:   -$23,000,000');
  console.log('  ─────────────────────────────');
  console.log('  = Actual:     $2,913,000,000');
}

// ============================================================================
// Main
// ============================================================================

async function main() {
  try {
    if (isDirect) {
      await runDirectTest();
    } else {
      await runServerTest();
    }
  } catch (error: any) {
    console.error('\n❌ Error:', error.message);
    process.exit(1);
  }
}

const IS_JEST = process.env.JEST_WORKER_ID !== undefined;

if (IS_JEST) {
  describe('Slides tool E2E (manual)', () => {
    it.skip('skipped under Jest', () => {});
  });
} else {
  main();
}
