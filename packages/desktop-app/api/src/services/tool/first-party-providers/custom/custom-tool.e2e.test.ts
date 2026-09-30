/**
 * E2E tests for p1_custom tool - testing the describe action with query-based ranking.
 *
 * Run with:
 *   npx tsx packages/desktop-app/api/src/services/tool/first-party-providers/custom/custom-tool.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();

async function main() {
  console.log('🧪 p1_custom describe E2E Test - Query-Based Ranking');
  console.log('='.repeat(60));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    process.exit(1);
  }

  console.log('\n📋 Testing p1_custom describe with query parameter...\n');

  // Test 1: Default (no query) - Suno should NOT be in top 10
  console.log('Test 1: Default (no query, limit 10)');
  console.log('-'.repeat(40));

  const defaultResult = await harness.executeCustomTool(
    'p1_custom',
    { action: 'describe' },
    'root-agent',
    { timeout: 30000 }
  );

  const defaultRaw = defaultResult.rawResult?.content?.[0]?.text || defaultResult.response;
  const defaultIds = extractToolIds(defaultRaw);

  console.log(`Tools returned: ${defaultIds.length}`);
  console.log(
    `Contains "suno": ${defaultRaw.toLowerCase().includes('custom_web_suno') ? '✅ YES' : '❌ NO'}`
  );
  console.log('Top tools:', defaultIds.slice(0, 5).join(', '));

  // Test 2: With query "make a song" - Suno SHOULD be in top 10
  console.log('\n\nTest 2: With query "make a song"');
  console.log('-'.repeat(40));

  const songResult = await harness.executeCustomTool(
    'p1_custom',
    { action: 'describe', query: 'make a song' },
    'root-agent',
    { timeout: 30000 }
  );

  console.log('Success:', songResult.success);
  if (!songResult.success) {
    console.log('Error:', songResult.error);
  }

  const songRaw = songResult.rawResult?.content?.[0]?.text || songResult.response;
  console.log('Raw response (first 500 chars):', songRaw.substring(0, 500));

  const songIds = extractToolIds(songRaw);

  console.log(`Tools returned: ${songIds.length}`);
  console.log(
    `Contains "suno": ${songRaw.toLowerCase().includes('custom_web_suno') ? '✅ YES' : '❌ NO'}`
  );
  console.log('Top tools:', songIds.slice(0, 5).join(', '));

  const sunoPosition = songIds.findIndex(id => id.toLowerCase().includes('suno'));
  if (sunoPosition >= 0) {
    console.log(`✅ custom_web_suno is at position ${sunoPosition + 1}`);
  } else {
    console.log('❌ custom_web_suno not found in results');
  }

  // Test 3: With query "play music" - Both Spotify and Suno should be boosted
  console.log('\n\nTest 3: With query "play music"');
  console.log('-'.repeat(40));

  const musicResult = await harness.executeCustomTool(
    'p1_custom',
    { action: 'describe', query: 'play music' },
    'root-agent',
    { timeout: 30000 }
  );

  const musicRaw = musicResult.rawResult?.content?.[0]?.text || musicResult.response;
  const musicIds = extractToolIds(musicRaw);

  console.log(`Tools returned: ${musicIds.length}`);
  console.log('Top 5 tools:', musicIds.slice(0, 5).join(', '));

  const spotifyPos = musicIds.findIndex(id => id.toLowerCase().includes('spotify'));
  const sunoPos = musicIds.findIndex(id => id.toLowerCase().includes('suno'));

  console.log(`Spotify position: ${spotifyPos >= 0 ? spotifyPos + 1 : 'not found'}`);
  console.log(`Suno position: ${sunoPos >= 0 ? sunoPos + 1 : 'not found'}`);

  // Test 4: With query "watch anime"
  console.log('\n\nTest 4: With query "watch anime"');
  console.log('-'.repeat(40));

  const animeResult = await harness.executeCustomTool(
    'p1_custom',
    { action: 'describe', query: 'watch anime' },
    'root-agent',
    { timeout: 30000 }
  );

  const animeRaw = animeResult.rawResult?.content?.[0]?.text || animeResult.response;
  const animeIds = extractToolIds(animeRaw);

  console.log(`Tools returned: ${animeIds.length}`);
  console.log('Top 5 tools:', animeIds.slice(0, 5).join(', '));

  const crunchyrollPos = animeIds.findIndex(id => id.toLowerCase().includes('crunchyroll'));
  console.log(`Crunchyroll position: ${crunchyrollPos >= 0 ? crunchyrollPos + 1 : 'not found'}`);

  // Summary
  console.log('\n' + '='.repeat(60));
  console.log('\n📊 SUMMARY:');
  console.log(
    `   Without query: Suno in top 10 = ${defaultRaw.toLowerCase().includes('custom_web_suno') ? 'YES' : 'NO'}`
  );
  console.log(
    `   With "make a song": Suno in top 10 = ${sunoPosition >= 0 && sunoPosition < 10 ? 'YES' : 'NO'} (position ${sunoPosition + 1})`
  );
  console.log(
    `   With "play music": Spotify/Suno boosted = ${spotifyPos < 5 || sunoPos < 5 ? 'YES' : 'NO'}`
  );

  const success = sunoPosition >= 0 && sunoPosition < 10;
  if (success) {
    console.log('\n✅ Query-based ranking is working! Music-related tools are now boosted.');
  } else {
    console.log(
      '\n❌ Query-based ranking needs adjustment - Suno should be in top 10 for music queries.'
    );
  }

  process.exit(success ? 0 : 1);
}

function extractToolIds(raw: string): string[] {
  const matches = raw.match(/"id":\s*"([^"]+)"/g) || [];
  return matches
    .map(m => m.match(/"id":\s*"([^"]+)"/)?.[1])
    .filter((id): id is string => Boolean(id));
}

const IS_JEST = process.env.JEST_WORKER_ID !== undefined;

if (IS_JEST) {
  describe('Custom tool describe E2E (manual)', () => {
    it.skip('skipped under Jest', () => {});
  });
} else {
  main().catch(error => {
    console.error('Fatal error:', error);
    process.exit(1);
  });
}
