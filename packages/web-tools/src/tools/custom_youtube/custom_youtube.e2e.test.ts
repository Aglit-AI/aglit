#!/usr/bin/env npx tsx
/**
 * E2E test for YouTube transcription extraction tool
 *
 * Uses TestHarness for XPC/IPC-based tool execution.
 *
 * Usage:
 *   npx tsx packages/web-tools/src/tools/custom_youtube/custom_youtube.e2e.test.ts
 *   npx tsx packages/web-tools/src/tools/custom_youtube/custom_youtube.e2e.test.ts --tags=videoId
 */

import { TestHarness } from '@aglit-ai/types/testing/tool-test-harness';

const harness = new TestHarness();

// Parse command line args for tag filtering
const args = process.argv.slice(2);
const tagsArg = args.find(arg => arg.startsWith('--tags='));
const selectedTags = tagsArg ? tagsArg.replace('--tags=', '').split(',') : null;

// Track window IDs created during tests so we can close only those
const createdWindowIds: string[] = [];

interface TestDefinition {
  name: string;
  tags: string[];
  fn: () => Promise<boolean>;
}

const tests: TestDefinition[] = [];

function defineTest(name: string, tags: string[], fn: () => Promise<boolean>) {
  tests.push({ name, tags, fn });
}

function stripExecutionIdSuffix(text: string): string {
  return text.replace(/\n\n\[Tool Execution ID: [^\]]+\]$/, '');
}

function parseToolResponse(result: { response: string }): any {
  return JSON.parse(stripExecutionIdSuffix(result.response));
}

// ============================================================================
// Test Definitions
// ============================================================================

defineTest(
  'Test 1: Extract transcription using Video ID',
  ['videoId', 'transcription'],
  async () => {
    console.log('📝 Test 1: Using Video ID');
    console.log('─'.repeat(80));

    try {
      const videoId = 'pHJIhxZEoxg';
      console.log(`   Video ID: ${videoId}`);
      console.log(`   URL: https://www.youtube.com/watch?v=${videoId}\n`);
      console.log('   ⏳ Navigating to video and extracting captions...\n');

      const toolResult = await harness.executeCustomTool(
        'custom_youtube',
        {
          action: 'get_transcription',
          videoId: videoId,
          waitMs: 2000,
        },
        'root-agent'
      );

      console.log('   📊 Raw toolResult:', JSON.stringify(toolResult, null, 2).substring(0, 2000));

      if (!toolResult?.success) {
        console.error(`\n   ❌ Tool execution failed: ${toolResult?.error || 'Unknown error'}`);
        return false;
      }

      let result: any;
      try {
        result = parseToolResponse(toolResult);
      } catch (error) {
        console.error(`\n   ❌ Failed to parse tool response JSON`);
        console.error(error instanceof Error ? error.message : String(error));
        console.error('   Raw response:', toolResult.response?.substring(0, 1000));
        return false;
      }

      // Track the window ID so we can close it later
      if (result?.windowId) {
        createdWindowIds.push(result.windowId as string);
      }

      console.log('   📊 Result object:');
      console.log(`      success: ${result?.success === true}`);
      console.log(`      error: ${result?.error || 'none'}`);
      console.log(`      toolResult.success: ${toolResult?.success}`);
      console.log(`      toolResult.error: ${toolResult?.error}`);

      if (!result?.success) {
        console.error(`\n   ❌ Tool failed: ${result?.error || toolResult.error || 'Unknown error'}`);
        console.error(`   Full result:`, JSON.stringify(result, null, 2).substring(0, 1000));
        return false;
      }

      console.log(`\n   ✅ Success`);
      console.log(`   📄 Title: ${result?.title || 'Unknown'}`);
      console.log(`   🔗 URL: ${result?.url || 'N/A'}`);

      const transcription = result?.data?.transcription as any[];
      if (transcription && Array.isArray(transcription) && transcription.length > 0) {
        console.log(`   📝 Transcription: ${transcription.length} entries\n`);
        console.log('   First 10 captions:');
        transcription.slice(0, 10).forEach((entry: any) => {
          console.log(`     [${entry.timestamp}] ${entry.text}`);
        });
        if (transcription.length > 10) {
          console.log(`     ... and ${transcription.length - 10} more`);
        }
        console.log('\n   ✅✅✅ TEST 1 PASSED - TRANSCRIPTION EXTRACTED! ✅✅✅\n');
        return true;
      } else {
        console.log(`   ⚠️  No transcription data found in response`);
        console.log(`   ℹ️  Note: This video may not have captions enabled.\n`);
        return false;
      }
    } catch (error) {
      console.error(`\n   ❌ Error: ${error instanceof Error ? error.message : String(error)}\n`);
      return false;
    }
  }
);

defineTest(
  'Test 2: Extract transcription using Direct URL',
  ['url', 'transcription'],
  async () => {
    console.log('📝 Test 2: Using Direct URL');
    console.log('─'.repeat(80));

    try {
      const videoUrl = 'https://www.youtube.com/watch?v=pHJIhxZEoxg';
      console.log(`   URL: ${videoUrl}\n`);
      console.log('   ⏳ Navigating to video...\n');

      const toolResult = await harness.executeCustomTool(
        'custom_youtube',
        {
          action: 'get_transcription',
          videoUrl: videoUrl,
          waitMs: 2000,
        },
        'root-agent'
      );

      if (!toolResult?.success) {
        console.error(`   ❌ Tool execution failed: ${toolResult?.error || 'Unknown error'}`);
        return false;
      }

      let result: any;
      try {
        result = parseToolResponse(toolResult);
      } catch (error) {
        console.error(`\n   ❌ Failed to parse tool response JSON`);
        console.error(error instanceof Error ? error.message : String(error));
        console.error('   Raw response:', toolResult.response?.substring(0, 1000));
        return false;
      }

      if (!result?.success) {
        console.error(`   ❌ Failed: ${result?.error || toolResult.error || 'Unknown error'}`);
        return false;
      }

      console.log(`   ✅ Success`);
      console.log(`   📄 Title: ${result?.title || 'Unknown'}`);

      const transcription = result?.data?.transcription as any[];
      if (transcription && Array.isArray(transcription) && transcription.length > 0) {
        console.log(`   📝 Transcription: ${transcription.length} entries`);
        console.log('   ✅ TEST 2 PASSED\n');
        return true;
      } else {
        console.log(`   ⚠️  No transcription data found\n`);
        return false;
      }
    } catch (error) {
      console.error(`   ❌ Error: ${error instanceof Error ? error.message : String(error)}\n`);
      return false;
    }
  }
);

defineTest(
  'Test 3: Extract transcription from video with captions',
  ['captions', 'transcription'],
  async () => {
    console.log('📝 Test 3: Using Video with Known Captions');
    console.log('─'.repeat(80));

    try {
      // YouTube video with auto-generated captions
      const videoId = 'jNQXAC9IVRw'; // "Me at the zoo" - first YouTube video, has captions
      console.log(`   Video ID: ${videoId}`);
      console.log(`   URL: https://www.youtube.com/watch?v=${videoId}\n`);
      console.log('   ⏳ Navigating to video and extracting captions...\n');

      const toolResult = await harness.executeCustomTool(
        'custom_youtube',
        {
          action: 'get_transcription',
          videoId: videoId,
          waitMs: 2000,
        },
        'root-agent'
      );

      if (!toolResult?.success) {
        console.error(`   ❌ Tool execution failed: ${toolResult?.error || 'Unknown error'}`);
        return false;
      }

      let result: any;
      try {
        result = parseToolResponse(toolResult);
      } catch (error) {
        console.error(`\n   ❌ Failed to parse tool response JSON`);
        console.error(error instanceof Error ? error.message : String(error));
        console.error('   Raw response:', toolResult.response?.substring(0, 1000));
        return false;
      }

      if (!result?.success) {
        console.error(`   ❌ Failed: ${result?.error || toolResult.error || 'Unknown error'}`);
        return false;
      }

      console.log(`   ✅ Success`);
      console.log(`   📄 Title: ${result?.title || 'Unknown'}`);

      const transcription = result?.data?.transcription as any[];
      if (transcription && Array.isArray(transcription) && transcription.length > 0) {
        console.log(`   📝 Transcription: ${transcription.length} entries`);
        console.log('   ✅ TEST 3 PASSED - CAPTIONS EXTRACTED!\n');
        return true;
      } else {
        console.log(`   ⚠️  No transcription data found\n`);
        return false;
      }
    } catch (error) {
      console.error(`   ❌ Error: ${error instanceof Error ? error.message : String(error)}\n`);
      return false;
    }
  }
);

// ============================================================================
// Test Runner
// ============================================================================

async function main() {
  console.log('🎥 YouTube Transcription E2E Test\n');
  console.log('═'.repeat(80));

  // Server check
  console.log('⏳ Checking server availability...');
  const serverAvailable = await harness.ensureServerAvailable();
  if (!serverAvailable) {
    console.error('\n❌ Server not available. Start with: pnpm run dev');
    process.exit(1);
  }
  console.log('✅ Server available\n');

  // Filter tests by tags if specified
  let testsToRun = tests;
  if (selectedTags && selectedTags.length > 0) {
    testsToRun = tests.filter((test) =>
      selectedTags.some((tag) => test.tags.includes(tag))
    );
    console.log(`📌 Running tests with tags: ${selectedTags.join(', ')}\n`);
    if (testsToRun.length === 0) {
      console.error(`❌ No tests found with tags: ${selectedTags.join(', ')}`);
      process.exit(1);
    }
  }

  // Run all selected tests
  let passed = 0;
  let failed = 0;

  for (const test of testsToRun) {
    try {
      const result = await test.fn();
      if (result) {
        passed++;
      } else {
        failed++;
      }
    } catch (error) {
      console.error(`\n❌ Test crashed: ${error instanceof Error ? error.message : String(error)}\n`);
      failed++;
    }
  }

  // Summary
  console.log('═'.repeat(80));
  console.log(`\n📊 Test Summary:`);
  console.log(`   ✅ Passed: ${passed}`);
  console.log(`   ❌ Failed: ${failed}`);
  console.log(`   📝 Total: ${passed + failed}\n`);

  // Cleanup: Close only the windows created during testing
  console.log('🧹 Cleaning up: Closing test windows...');
  let closedCount = 0;
  for (const windowId of createdWindowIds) {
    try {
      await harness.executeTool(
        'p1_browser',
        { action: 'close', windowId: windowId },
        'root-agent'
      );
      closedCount++;
    } catch (error) {
      // Silently ignore if window already closed
    }
  }
  if (closedCount > 0) {
    console.log(`   ✅ Closed ${closedCount} test window${closedCount !== 1 ? 's' : ''}\n`);
  } else {
    console.log('   ℹ️  No test windows to close\n');
  }

  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((error) => {
  console.error('\n❌ Fatal error:', error instanceof Error ? error.message : String(error));
  if (error instanceof Error && error.stack) {
    console.error(error.stack);
  }
  process.exit(1);
});
