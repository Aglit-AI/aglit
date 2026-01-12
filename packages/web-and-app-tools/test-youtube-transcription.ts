#!/usr/bin/env npx ts-node
/**
 * Test YouTube transcription extraction
 * Run with: npx ts-node packages/web-and-app-tools/test-youtube-transcription.ts
 *
 * Prerequisites:
 *   - Dev server running (pnpm run dev)
 */

import { TestHarness } from '@aglit-ai/types/testing/tool-test-harness';

const harness = new TestHarness();

function stripExecutionIdSuffix(text: string): string {
  return text.replace(/\n\n\[Tool Execution ID: [^\]]+\]$/, '');
}

function parseToolResponse(result: { response: string }): any {
  return JSON.parse(stripExecutionIdSuffix(result.response));
}

async function main() {
  console.log('🎥 Testing YouTube transcription extraction...\n');

  // Check if server is available
  console.log('Checking server availability...');
  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Make sure:');
    console.error('  1. pnpm run dev is running');
    console.error('  2. Desktop app is launched');
    console.error('  3. Wait for all services to be ready');
    process.exit(1);
  }
  console.log('✅ Server available\n');

  try {
    // Test with video ID
    const videoId = 'pHJIhxZEoxg';
    console.log(`📹 Testing with video ID: ${videoId}`);
    console.log(`   URL: https://www.youtube.com/watch?v=${videoId}\n`);

    const result = await harness.executeTool(
      'custom_youtube',
      {
        action: 'get_transcription',
        videoId: videoId,
        waitMs: 5000, // Wait 5 seconds for video to load
      },
      'root-agent'
    );

    console.log('Response status:', result.success ? '✅ Success' : '❌ Failed');

    if (result.success) {
      let data: any;
      try {
        data = parseToolResponse(result);
      } catch (error) {
        console.error('\n❌ Failed to parse tool response JSON:');
        console.error(error instanceof Error ? error.message : String(error));
        console.error('Raw response:', result.response?.substring(0, 1000));
        process.exit(1);
      }
      console.log('Video title:', data.title);
      console.log('Action:', data.action);
      console.log('URL:', data.url);

      if (data.data?.transcription) {
        const transcription = data.data.transcription;
        console.log(`\n📝 Extracted ${transcription.length} caption entries:\n`);

        // Show first 5 entries
        transcription.slice(0, 5).forEach((entry: any, idx: number) => {
          console.log(`  [${entry.timestamp}] ${entry.text}`);
        });

        if (transcription.length > 5) {
          console.log(`  ... and ${transcription.length - 5} more entries\n`);
        }

        console.log('✅ Transcription extraction successful!');
      } else if (data.data) {
        console.log('\n⚠️ No transcription data returned:');
        console.log(JSON.stringify(data.data, null, 2));
      }
    } else {
      console.log('\n❌ Tool execution failed:');
      if (result.error) {
        console.log('Error:', result.error);
      }
      console.log('Raw result:', JSON.stringify(result, null, 2));
    }
  } catch (error) {
    console.error('\n❌ Test error:', error instanceof Error ? error.message : String(error));
    console.error(error);
    process.exit(1);
  }
}

main().catch(console.error);
