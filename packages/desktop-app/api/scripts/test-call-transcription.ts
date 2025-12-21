/**
 * Test script for CallTool
 * Run with: npx ts-node --transpile-only scripts/test-call-transcription.ts
 */

import { CallTool } from '../src/services/tool/first-party-providers/app/apple/tools/phone/call-transcription';

async function main() {
  console.log('🧪 Testing CallTool...\n');

  const tool = new CallTool();

  console.log('Tool ID:', tool.id);
  console.log('Tool Name:', tool.displayName);
  console.log('Description:', tool.description);

  // Test phone number - replace with actual number to test
  const testPhoneNumber = process.argv[2] || '+15555550100';

  console.log(`\n--- Starting call to ${testPhoneNumber} ---\n`);

  try {
    // Step 1: Start the call
    console.log('📞 Operation: start');
    const startResult = await tool.execute({
      operation: 'start',
      phoneNumber: testPhoneNumber,
    });
    console.log('Start result:', JSON.stringify(startResult, null, 2));

    if (startResult.isError) {
      console.error('Failed to start call');
      return;
    }

    // Step 2: Wait and view transcription periodically
    console.log('\n⏳ Waiting 10 seconds then viewing transcription...\n');
    await sleep(10000);

    console.log('👁️ Operation: view');
    const viewResult = await tool.execute({
      operation: 'view',
    });
    console.log('View result:', JSON.stringify(viewResult, null, 2));

    // Step 3: Wait a bit more then end
    console.log('\n⏳ Waiting 10 more seconds...\n');
    await sleep(10000);

    // Step 4: End the call
    console.log('🛑 Operation: end');
    const endResult = await tool.execute({
      operation: 'end',
    });
    console.log('End result:', JSON.stringify(endResult, null, 2));

  } catch (error) {
    console.error('Test failed:', error);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

main().catch(console.error);
