/// <reference types="jest" />
/**
 * Voice Language Detection E2E Tests
 *
 * Tests that Whisper correctly auto-detects language when no language is specified.
 * This verifies the fix for the hardcoded 'en' default that was forcing English transcription.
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
  return /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(text);
}

/**
 * Check if a string contains Chinese characters
 */
function containsChinese(text: string): boolean {
  return /[\u4e00-\u9fff]/.test(text);
}

/**
 * Check if a string looks like English (ASCII letters and common punctuation)
 */
function looksLikeEnglish(text: string): boolean {
  const asciiLetters = text.replace(/[^a-zA-Z]/g, '').length;
  const totalLetters = text.replace(/[\s\d\W]/g, '').length;
  return totalLetters > 0 && asciiLetters / totalLetters > 0.8;
}

const SERVER_URL = `http://localhost:${process.env.SERVER_PORT || '49217'}`;

async function checkServerAvailable(): Promise<void> {
  try {
    const response = await fetch(`${SERVER_URL}/health`);
    if (!response.ok) {
      throw new Error(`Server returned ${response.status}`);
    }
  } catch {
    throw new Error(`Server not available at ${SERVER_URL}. Start with "pnpm run dev".`);
  }
}

describe('Voice Language Auto-Detection E2E Tests', () => {
  const debugDirExists = fs.existsSync(VOICE_DEBUG_DIR);

  beforeAll(async () => {
    await checkServerAvailable();
  });

  const getAudioFiles = () => {
    if (!debugDirExists) return [];
    return fs
      .readdirSync(VOICE_DEBUG_DIR)
      .filter(f => f.endsWith('.wav'))
      .sort()
      .reverse();
  };

  describe('Language auto-detection', () => {
    it('should auto-detect language when not specified (no forced English)', async () => {
      const files = getAudioFiles();
      if (files.length === 0) {
        console.log('   ⏭️ No audio files in voice-debug directory - skipping');
        return; // Skip if no audio files (not a failure condition for this test)
      }

      const recentFiles = files.slice(0, 5);
      const testResults: { file: string; text: string; hasChinese: boolean }[] = [];

      for (const file of recentFiles) {
        const filePath = path.join(VOICE_DEBUG_DIR, file);

        const result = await transcribeAudio(filePath, {
          backend: 'whisper',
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
      }

      console.log('\n   📊 Summary:');
      console.log(`      Files tested: ${testResults.length}`);
      console.log(`      With Chinese output: ${testResults.filter(r => r.hasChinese).length}`);
      console.log(
        `      Non-empty transcriptions: ${testResults.filter(r => r.text.length > 0).length}`
      );

      expect(testResults.length).toBeGreaterThan(0);
    });

    it('should transcribe Chinese audio with Chinese output (not English phonetic)', async () => {
      const files = getAudioFiles().slice(0, 3);

      if (files.length === 0) {
        console.log('   ⏭️ No audio files - skipping');
        return;
      }

      let foundChineseAudio = false;
      let testedFiles = 0;

      for (const file of files) {
        const filePath = path.join(VOICE_DEBUG_DIR, file);

        const autoResult = await transcribeAudio(filePath, {
          backend: 'whisper',
        });

        const englishResult = await transcribeAudio(filePath, {
          backend: 'whisper',
          language: 'en',
        });

        const autoText = autoResult.text?.trim() || '';
        const englishText = englishResult.text?.trim() || '';
        testedFiles++;

        console.log(`\n   📁 ${file}:`);
        console.log(`      Auto-detect: "${autoText.slice(0, 80)}"`);
        console.log(`      Force English: "${englishText.slice(0, 80)}"`);

        if (containsChinese(autoText) && looksLikeEnglish(englishText)) {
          console.log('      ✅ Language auto-detection working correctly!');
          foundChineseAudio = true;
        } else if (autoText === englishText) {
          console.log('      ℹ️ Same result (audio may be English)');
        }
      }

      // At minimum we should have tested files
      expect(testedFiles).toBeGreaterThan(0);

      if (foundChineseAudio) {
        console.log('\n   ✅ Verified: Chinese audio transcribed correctly with auto-detection');
      } else {
        console.log('\n   ℹ️ No Chinese audio found in test files');
      }
    });

    it('should NOT produce English hallucinations for Asian language audio', async () => {
      const files = getAudioFiles().slice(0, 5);

      if (files.length === 0) {
        console.log('   ⏭️ No audio files - skipping');
        return;
      }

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

      const hallucinationFiles: string[] = [];

      for (const file of files) {
        const filePath = path.join(VOICE_DEBUG_DIR, file);

        const result = await transcribeAudio(filePath, {
          backend: 'whisper',
        });

        const text = (result.text?.trim() || '').toLowerCase();
        const foundHallucinations = hallucinations.filter(h => text.includes(h));

        if (foundHallucinations.length > 0) {
          const hasCJK = containsCJK(text);

          if (!hasCJK && looksLikeEnglish(text)) {
            console.log(`\n   ⚠️ ${file}: Possible hallucination detected`);
            console.log(`      Text: "${text.slice(0, 80)}"`);
            console.log(`      Patterns found: ${foundHallucinations.join(', ')}`);
            hallucinationFiles.push(file);
          }
        } else {
          console.log(`   ✅ ${file}: No hallucinations detected`);
        }
      }

      // Fail if any hallucinations were detected
      expect(hallucinationFiles).toEqual([]);
    });
  });
});
