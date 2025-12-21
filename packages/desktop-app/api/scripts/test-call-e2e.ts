/**
 * E2E Test for CallTool
 *
 * Run with: npx ts-node --transpile-only scripts/test-call-e2e.ts [phone_number]
 */

import { CallTool } from '../src/services/tool/first-party-providers/app/apple/tools/phone/call-transcription';

const TEST_PHONE_NUMBER = process.argv[2] || '+15555550100';
const CALL_DURATION_MS = 30000; // 30 seconds
const VIEW_INTERVAL_MS = 10000; // Check transcription every 10 seconds

async function runTest() {
  console.log('═'.repeat(60));
  console.log('📞 CallTool E2E Test');
  console.log('═'.repeat(60));
  console.log(`Phone: ${TEST_PHONE_NUMBER}`);
  console.log(`Duration: ${CALL_DURATION_MS / 1000}s`);
  console.log('═'.repeat(60));

  const tool = new CallTool();

  try {
    // Step 1: Start the call (fire and forget)
    console.log('\n[1/4] Starting call...');
    const startResult = await tool.execute({
      operation: 'start',
      phoneNumber: TEST_PHONE_NUMBER,
    });

    if (startResult.isError) {
      console.error('❌ Failed to start call:', startResult.content[0]);
      return;
    }

    console.log('✅ Call starting (fire and forget)');
    console.log('   Status:', (startResult._meta as any)?.status);

    // Step 2: Periodically view transcription
    const startTime = Date.now();
    let viewCount = 0;

    while (Date.now() - startTime < CALL_DURATION_MS) {
      await sleep(VIEW_INTERVAL_MS);
      viewCount++;

      const elapsed = Math.round((Date.now() - startTime) / 1000);
      console.log(`\n[2/4] Viewing transcription (check #${viewCount}, ${elapsed}s elapsed)...`);

      const viewResult = await tool.execute({ operation: 'view' });

      if (viewResult.isError) {
        console.log('   ⚠️ View error:', (viewResult.content[0] as any)?.text);
      } else {
        const meta = viewResult._meta as any;
        const transcription = meta?.transcription || '(no speech yet)';
        console.log('   Duration:', meta?.durationSeconds?.toFixed(1), 's');
        console.log('   Transcription:', transcription.substring(0, 100) + (transcription.length > 100 ? '...' : ''));
      }
    }

    // Step 3: End the call
    console.log('\n[3/4] Ending call...');
    const endResult = await tool.execute({ operation: 'end' });

    if (endResult.isError) {
      console.error('❌ Failed to end call:', endResult.content[0]);
      return;
    }

    // Step 4: Show results
    const meta = endResult._meta as any;
    console.log('\n[4/4] Final Results');
    console.log('═'.repeat(60));
    console.log('Phone:', meta?.phoneNumber);
    console.log('Duration:', meta?.durationSeconds?.toFixed(1), 's');
    console.log('Language:', meta?.language || 'en');
    console.log('─'.repeat(60));
    console.log('Transcription:');
    console.log(meta?.transcription || '(No speech detected)');
    console.log('═'.repeat(60));

    if (meta?.segments?.length > 0) {
      console.log('\nSegments:');
      for (const seg of meta.segments) {
        console.log(`  [${seg.start?.toFixed(1)}s - ${seg.end?.toFixed(1)}s] ${seg.text}`);
      }
    }

    console.log('\n✅ Test completed successfully!');

  } catch (error) {
    console.error('\n❌ Test failed:', error);

    // Try to cleanup
    try {
      await tool.execute({ operation: 'end' });
    } catch {
      // Ignore
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

runTest().catch(console.error);
