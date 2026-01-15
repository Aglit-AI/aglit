/// <reference types="jest" />
/**
 * call-transcription.e2e.test.ts
 *
 * E2E Test for CallTool
 *
 * This test makes a real phone call and tests the transcription flow.
 * Run with: pnpm exec jest call-transcription.e2e.test.ts --testTimeout=120000
 */

import { CallTool } from './call-transcription';

// Test phone number - set via environment variable or use default
const TEST_PHONE_NUMBER = process.env.TEST_PHONE_NUMBER || '+15555550100';

describe('CallTool E2E', () => {
  let tool: CallTool;

  beforeAll(() => {
    tool = new CallTool();
  });

  afterAll(async () => {
    // Ensure we clean up any active call
    try {
      await tool.execute({ action: 'end' });
    } catch {
      // Ignore errors during cleanup
    }
  });

  it('should have correct metadata', () => {
    expect(tool.id).toBe('office_app_call');
    expect(tool.name).toBe('office_app_call');
    expect(tool.displayName).toBe('Call');
  });

  it('should return error for unknown operation', async () => {
    const result = await tool.execute({ action: 'invalid' });
    expect(result.isError).toBe(true);
    expect((result.content as Array<{ type: string; text: string }>)[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('Unknown action'),
    });
  });

  it('should return error when starting call without phone number', async () => {
    const result = await tool.execute({ action: 'start' });
    expect(result.isError).toBe(true);
    expect((result.content as Array<{ type: string; text: string }>)[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('phoneNumber is required'),
    });
  });

  it('should return error when viewing without active call', async () => {
    const result = await tool.execute({ action: 'view' });
    expect(result.isError).toBe(true);
    expect((result.content as Array<{ type: string; text: string }>)[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('No active call'),
    });
  });

  it('should return error when ending without active call', async () => {
    const result = await tool.execute({ action: 'end' });
    expect(result.isError).toBe(true);
    expect((result.content as Array<{ type: string; text: string }>)[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('No active call'),
    });
  });

  describe('Full call flow', () => {
    // Skip this test in CI or if no phone number provided
    const shouldRunE2E = process.env.RUN_E2E_TESTS === 'true';

    (shouldRunE2E ? it : it.skip)(
      'should start call, view transcription, and end call',
      async () => {
        console.log(`\n📞 Starting E2E test with phone: ${TEST_PHONE_NUMBER}\n`);

        // Step 1: Start the call (fire and forget)
        console.log('Step 1: Starting call...');
        const startResult = await tool.execute({
          action: 'start',
          phoneNumber: TEST_PHONE_NUMBER,
        });

        expect(startResult.isError).toBe(false);
        expect(startResult._meta).toMatchObject({
          phoneNumber: TEST_PHONE_NUMBER,
          status: 'starting',
        });
        console.log('✅ Call started');

        // Step 2: Wait for call to connect and some audio to be captured
        console.log('Step 2: Waiting 10 seconds for call to connect...');
        await sleep(10000);

        // Step 3: View transcription (first check)
        console.log('Step 3: Viewing transcription (first check)...');
        const viewResult1 = await tool.execute({ action: 'view' });
        expect(viewResult1.isError).toBe(false);
        console.log('Transcription so far:', viewResult1._meta?.transcription || '(none yet)');

        // Step 4: Wait more and view again
        console.log('Step 4: Waiting 10 more seconds...');
        await sleep(10000);

        console.log('Step 5: Viewing transcription (second check)...');
        const viewResult2 = await tool.execute({ action: 'view' });
        expect(viewResult2.isError).toBe(false);
        console.log('Transcription so far:', viewResult2._meta?.transcription || '(none yet)');

        // Step 5: End the call
        console.log('Step 6: Ending call...');
        const endResult = await tool.execute({ action: 'end' });
        expect(endResult.isError).toBe(false);
        expect(endResult._meta).toMatchObject({
          phoneNumber: TEST_PHONE_NUMBER,
        });

        console.log('\n📝 Final transcription:');
        const meta = endResult._meta as { transcription?: string; durationSeconds?: number };
        console.log(meta?.transcription || '(No speech detected)');
        console.log(`\n⏱️ Duration: ${meta?.durationSeconds?.toFixed(1)}s`);
      },
      120000 // 2 minute timeout
    );
  });
});

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
