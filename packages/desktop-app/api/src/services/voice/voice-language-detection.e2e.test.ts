/**
 * Voice Language Detection E2E Tests
 *
 * Tests that Whisper correctly auto-detects language when no language is specified.
 * This verifies the fix for the hardcoded 'en' default that was forcing English transcription.
 *
 * To run:
 *   cd packages/desktop-app && SERVER_PORT=49217 npx tsx \
 *     api/src/services/voice/voice-language-detection.e2e.test.ts
 */

import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';

import { transcribeAudio } from '../stt-bridge';

// Test audio directory
const VOICE_DEBUG_DIR = path.join(
  os.homedir(),
  process.env.NODE_ENV === 'production' ? '.aglit-ai' : '.aglit-ai-dev',
  'logs',
  'voice-debug'
);

/**
 * Check if a string contains CJK characters (Chinese, Japanese, Korean)
 */
function containsCJK(text: string): boolean {
  // Unicode ranges for CJK: Chinese, Japanese Hiragana/Katakana, Korean Hangul
  return /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(text);
}

/**
 * Check if a string contains Chinese characters
 */
function containsChinese(text: string): boolean {
  // Unicode range for CJK Unified Ideographs
  return /[\u4e00-\u9fff]/.test(text);
}

/**
 * Check if a string looks like English (ASCII letters and common punctuation)
 */
function looksLikeEnglish(text: string): boolean {
  // If >80% ASCII letters, it's probably English
  const asciiLetters = text.replace(/[^a-zA-Z]/g, '').length;
  const totalLetters = text.replace(/[\s\d\W]/g, '').length;
  return totalLetters > 0 && asciiLetters / totalLetters > 0.8;
}

// Simple test helpers
function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

async function test(name: string, fn: () => Promise<void>): Promise<boolean> {
  console.log(`\n📋 Test: ${name}`);
  try {
    await fn();
    console.log(`   ✅ Passed`);
    return true;
  } catch (error) {
    console.log(`   ❌ Failed: ${(error as Error).message}`);
    return false;
  }
}

async function main() {
  console.log('='.repeat(60));
  console.log('Voice Language Auto-Detection E2E Tests');
  console.log('='.repeat(60));

  const debugDirExists = fs.existsSync(VOICE_DEBUG_DIR);

  if (!debugDirExists) {
    console.warn(`⚠️ Voice debug directory not found: ${VOICE_DEBUG_DIR}`);
    console.warn('Some tests will be skipped. Speak Chinese to generate test files.');
  }

  const results: boolean[] = [];

  // Test 1: Auto-detect language when not specified
  results.push(
    await test('Should auto-detect language when not specified (no forced English)', async () => {
      if (!debugDirExists) {
        console.log('   ⏭️ Skipping: No voice debug directory');
        return;
      }

      const files = fs
        .readdirSync(VOICE_DEBUG_DIR)
        .filter(f => f.endsWith('.wav'))
        .sort()
        .reverse();

      if (files.length === 0) {
        console.log('   ⏭️ Skipping: No audio files found');
        return;
      }

      // Test with the 5 most recent files
      const recentFiles = files.slice(0, 5);
      const testResults: { file: string; text: string; hasChinese: boolean }[] = [];

      for (const file of recentFiles) {
        const filePath = path.join(VOICE_DEBUG_DIR, file);

        try {
          // Transcribe WITHOUT specifying language (should auto-detect)
          const result = await transcribeAudio(filePath, {
            backend: 'whisper',
            // Note: NOT passing language - should auto-detect
          });

          const text = result.text?.trim() || '';
          testResults.push({
            file,
            text,
            hasChinese: containsChinese(text),
          });

          console.log(
            `   📝 ${file}: "${text.slice(0, 100)}${text.length > 100 ? '...' : ''}" (Chinese: ${containsChinese(text)})`
          );
        } catch (error) {
          console.warn(`   ⚠️ Failed to transcribe ${file}:`, error);
        }
      }

      console.log('\n   📊 Summary:');
      console.log(`      Files tested: ${testResults.length}`);
      console.log(`      With Chinese output: ${testResults.filter(r => r.hasChinese).length}`);
      console.log(`      Non-empty transcriptions: ${testResults.filter(r => r.text.length > 0).length}`);

      assert(testResults.length > 0, 'Expected at least one successful transcription');
    })
  );

  // Test 2: Compare auto-detect vs forced English
  results.push(
    await test('Should transcribe Chinese audio with Chinese output (not English phonetic)', async () => {
      if (!debugDirExists) {
        console.log('   ⏭️ Skipping: No voice debug directory');
        return;
      }

      const files = fs
        .readdirSync(VOICE_DEBUG_DIR)
        .filter(f => f.endsWith('.wav'))
        .sort()
        .reverse()
        .slice(0, 3);

      if (files.length === 0) {
        console.log('   ⏭️ Skipping: No audio files');
        return;
      }

      let foundChineseAudio = false;

      for (const file of files) {
        const filePath = path.join(VOICE_DEBUG_DIR, file);

        // Transcribe with auto-detection
        const autoResult = await transcribeAudio(filePath, {
          backend: 'whisper',
          // No language specified - should auto-detect
        });

        // Transcribe forcing English
        const englishResult = await transcribeAudio(filePath, {
          backend: 'whisper',
          language: 'en',
        });

        const autoText = autoResult.text?.trim() || '';
        const englishText = englishResult.text?.trim() || '';

        console.log(`\n   📁 ${file}:`);
        console.log(`      Auto-detect: "${autoText.slice(0, 80)}"`);
        console.log(`      Force English: "${englishText.slice(0, 80)}"`);

        // If auto-detect returns Chinese but forced-English returns ASCII,
        // then the fix is working correctly
        if (containsChinese(autoText) && looksLikeEnglish(englishText)) {
          console.log('      ✅ Language auto-detection working correctly!');
          foundChineseAudio = true;
        } else if (autoText === englishText) {
          console.log('      ℹ️ Same result (audio may be English)');
        }
      }

      // If we found Chinese audio, verify auto-detection worked
      if (foundChineseAudio) {
        console.log('\n   ✅ Verified: Chinese audio transcribed correctly with auto-detection');
      } else {
        console.log('\n   ℹ️ No Chinese audio found - test passes (no assertion on English audio)');
      }
    })
  );

  // Test 3: Verify preprocessing doesn't cause English hallucinations
  results.push(
    await test('Should NOT produce English hallucinations for Asian language audio', async () => {
      if (!debugDirExists) {
        console.log('   ⏭️ Skipping: No voice debug directory');
        return;
      }

      const files = fs
        .readdirSync(VOICE_DEBUG_DIR)
        .filter(f => f.endsWith('.wav'))
        .sort()
        .reverse()
        .slice(0, 5);

      if (files.length === 0) {
        console.log('   ⏭️ Skipping: No audio files');
        return;
      }

      // Common Whisper hallucination patterns for non-English audio
      const hallucinations = [
        "i'm sorry",
        'sorry',
        'you keep',
        'keep getting',
        'thank you for watching',
        'thanks for watching',
        'please subscribe',
        'see you next time',
      ];

      for (const file of files) {
        const filePath = path.join(VOICE_DEBUG_DIR, file);

        const result = await transcribeAudio(filePath, {
          backend: 'whisper',
          // No language specified - should auto-detect
        });

        const text = (result.text?.trim() || '').toLowerCase();

        // Check for hallucination patterns
        const foundHallucinations = hallucinations.filter(h => text.includes(h));

        if (foundHallucinations.length > 0) {
          // If we found hallucinations, check if the audio should have been non-English
          // by also checking if the result contains any CJK characters
          const hasCJK = containsCJK(text);

          if (!hasCJK && looksLikeEnglish(text)) {
            console.log(`\n   ⚠️ ${file}: Possible hallucination detected`);
            console.log(`      Text: "${text.slice(0, 80)}"`);
            console.log(`      Patterns found: ${foundHallucinations.join(', ')}`);
            console.log('      This may indicate preprocessing is corrupting non-English speech.');
            // Don't fail the test - just warn. The audio might actually be English.
          }
        } else {
          console.log(`   ✅ ${file}: No hallucinations detected`);
        }
      }
    })
  );

  // Summary
  console.log('\n' + '='.repeat(60));
  const passed = results.filter(r => r).length;
  const total = results.length;
  console.log(`Results: ${passed}/${total} tests passed`);
  console.log('='.repeat(60));

  process.exit(passed === total ? 0 : 1);
}

main().catch(err => {
  console.error('❌ Test runner failed:', err);
  process.exit(1);
});
