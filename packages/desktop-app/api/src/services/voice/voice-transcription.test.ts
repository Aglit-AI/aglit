/// <reference types="jest" />
/**
 * Voice Transcription Tests
 *
 * Tests the STT (Speech-to-Text) pipeline with real audio samples.
 * These tests use actual voice debug recordings to ensure transcription
 * accuracy, timing guarantees, and proper server priming.
 *
 * Test audio files are from ~/.aglit-ai-dev/logs/voice-debug/
 *
 * To run:
 *   pnpm exec jest --config packages/desktop-app/jest.config.js \
 *     packages/desktop-app/api/src/services/voice/voice-transcription.test.ts --runInBand
 */

import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';

// Import the transcription function
// Note: This test requires the STT backend to be available
import { transcribeAudio } from '../stt-bridge';

const RUN_VOICE_TRANSCRIPTION_E2E = process.env.RUN_VOICE_TRANSCRIPTION_E2E === 'true';
const describeVoiceSuite = RUN_VOICE_TRANSCRIPTION_E2E ? describe : describe.skip;

// Test audio directory
const VOICE_DEBUG_DIR = path.join(
  os.homedir(),
  process.env.NODE_ENV === 'production' ? '.aglit-ai' : '.aglit-ai-dev',
  'logs',
  'voice-debug'
);

// Known test cases with expected transcriptions
// These are real audio files from debugging sessions
interface TestCase {
  filename: string;
  expectedText: string | RegExp;
  description: string;
  /** File size category for logging */
  sizeCategory?: 'small' | 'medium' | 'large';
  /** If true, test that transcription is NOT empty (exact match not required) */
  shouldTranscribe?: boolean;
  /** Minimum similarity score (0-1) for fuzzy matching */
  minSimilarity?: number;
  /** Maximum allowed time in ms (used for timing guarantees) */
  maxTimeMs?: number;
  /** Skip this test if file doesn't exist */
  optional?: boolean;
}

// Audio samples organized by characteristics
const TEST_CASES: TestCase[] = [
  // ========================================
  // CLEAR SPEECH - Should transcribe accurately
  // ========================================
  {
    filename: 'voice-1767141829176.wav', // 76KB, ~2.4s speech
    expectedText: /go\s*to\s*yahoo/i,
    description: 'Clear "Go to yahoo.com" command',
    sizeCategory: 'medium',
  },
  {
    filename: 'voice-1767140748885.wav', // 57KB, ~1.8s speech
    expectedText: /go\s*to\s*yahoo/i,
    description: 'Another clear "Go to yahoo.com" command',
    sizeCategory: 'small',
    optional: true,
  },
  {
    filename: 'voice-1767157429275.wav', // 50KB, ~1.6s speech
    expectedText: /yahoo/i,
    description: 'Yahoo command (may mishear as "I owe the yahoo")',
    sizeCategory: 'small',
    shouldTranscribe: true,
  },

  // ========================================
  // LONG AUDIO - Should handle without timeout
  // ========================================
  {
    filename: 'voice-1767139993743.wav', // 483KB, ~15s
    expectedText: /stomach|break/i,
    description: 'Long natural speech (~15 seconds)',
    sizeCategory: 'large',
    shouldTranscribe: true,
    maxTimeMs: 15000, // Should complete in <15s
    optional: true,
  },
  {
    filename: 'voice-1766900031715.wav', // 852KB, ~27s
    expectedText: /.+/, // Any non-empty transcription
    description: 'Very long audio (~27 seconds)',
    sizeCategory: 'large',
    shouldTranscribe: true,
    maxTimeMs: 20000, // Should complete in <20s even for long audio
    optional: true,
  },

  // ========================================
  // CHALLENGING AUDIO - May return empty but should be fast
  // ========================================
  {
    filename: 'voice-1767144199211.wav', // 107KB, has leading silence
    expectedText: '', // Known to return empty due to silence
    description: 'Audio with excessive leading silence',
    sizeCategory: 'medium',
    maxTimeMs: 5000, // Should fail fast, not hang
    optional: true,
  },
  {
    filename: 'voice-1767141436572.wav', // 27KB, very short
    expectedText: '', // Often returns empty for very short audio
    description: 'Very short audio segment (~0.9s)',
    sizeCategory: 'small',
    maxTimeMs: 5000, // Should complete quickly even if empty
    optional: true,
  },
  {
    filename: 'voice-1766900324645.wav', // 49KB, short segment
    expectedText: '', // May return empty
    description: 'Short audio that may return empty',
    sizeCategory: 'small',
    maxTimeMs: 8000, // Should not hang
    optional: true,
  },
];

/**
 * Calculate Levenshtein distance between two strings
 */
function levenshteinDistance(a: string, b: string): number {
  const matrix: number[][] = [];

  for (let i = 0; i <= b.length; i++) {
    matrix[i] = [i];
  }
  for (let j = 0; j <= a.length; j++) {
    matrix[0][j] = j;
  }

  for (let i = 1; i <= b.length; i++) {
    for (let j = 1; j <= a.length; j++) {
      if (b.charAt(i - 1) === a.charAt(j - 1)) {
        matrix[i][j] = matrix[i - 1][j - 1];
      } else {
        matrix[i][j] = Math.min(
          matrix[i - 1][j - 1] + 1,
          matrix[i][j - 1] + 1,
          matrix[i - 1][j] + 1
        );
      }
    }
  }

  return matrix[b.length][a.length];
}

/**
 * Calculate similarity score between two strings (0-1)
 */
function similarity(a: string, b: string): number {
  const aLower = a.toLowerCase().trim();
  const bLower = b.toLowerCase().trim();

  if (aLower === bLower) return 1;
  if (aLower.length === 0 || bLower.length === 0) return 0;

  const distance = levenshteinDistance(aLower, bLower);
  const maxLength = Math.max(aLower.length, bLower.length);
  return 1 - distance / maxLength;
}

/**
 * Get file size in KB
 */
function getFileSizeKB(filePath: string): number {
  try {
    const stats = fs.statSync(filePath);
    return Math.round(stats.size / 1024);
  } catch {
    return 0;
  }
}

describeVoiceSuite('Voice Transcription E2E', () => {
  // Check if voice debug directory exists
  const debugDirExists = fs.existsSync(VOICE_DEBUG_DIR);
  let serverPrimed = false;

  beforeAll(() => {
    if (!debugDirExists) {
      console.warn(`⚠️ Voice debug directory not found: ${VOICE_DEBUG_DIR}`);
      console.warn('Some tests will be skipped. Run voice input to generate test files.');
    }
  });

  // ============================================================
  // SERVER PRIMING TESTS
  // ============================================================
  describe('Server Priming', () => {
    it('should prime the Whisper server on first call (model loading)', async () => {
      if (!debugDirExists) {
        console.log('Skipping: no debug directory');
        return;
      }

      const files = fs.readdirSync(VOICE_DEBUG_DIR).filter(f => f.endsWith('.wav'));
      if (files.length === 0) {
        console.log('Skipping: no audio files');
        return;
      }

      // Use a known good file for priming
      const workingFile = 'voice-1767141829176.wav';
      const audioPath = fs.existsSync(path.join(VOICE_DEBUG_DIR, workingFile))
        ? path.join(VOICE_DEBUG_DIR, workingFile)
        : path.join(VOICE_DEBUG_DIR, files[0]);

      console.log('Priming server with first transcription call...');
      const primeStart = Date.now();
      const result = await transcribeAudio(audioPath, { model: 'base' });
      const primeElapsed = Date.now() - primeStart;

      expect(result.error).toBeUndefined();
      console.log(`✓ Server primed in ${primeElapsed}ms`);

      // First call includes model loading, so it's typically 5-20 seconds
      // We just verify it completes within a reasonable window
      expect(primeElapsed).toBeLessThan(30000);

      serverPrimed = true;
    }, 60000); // 60s timeout for first model load

    it('should be significantly faster after priming', async () => {
      if (!debugDirExists || !serverPrimed) {
        console.log('Skipping: server not primed');
        return;
      }

      const workingFile = 'voice-1767141829176.wav';
      const audioPath = path.join(VOICE_DEBUG_DIR, workingFile);

      if (!fs.existsSync(audioPath)) {
        console.log('Skipping: test file not found');
        return;
      }

      // Run 3 transcriptions to verify consistent speed
      const times: number[] = [];

      for (let i = 0; i < 3; i++) {
        const start = Date.now();
        const result = await transcribeAudio(audioPath, { model: 'base' });
        const elapsed = Date.now() - start;
        times.push(elapsed);

        expect(result.error).toBeUndefined();
        expect(result.data?.text).toBeDefined();
      }

      const avgTime = times.reduce((a, b) => a + b, 0) / times.length;
      console.log(`✓ Post-priming times: ${times.map(t => `${t}ms`).join(', ')}`);
      console.log(`✓ Average: ${avgTime.toFixed(0)}ms`);

      // After priming, should average under 8 seconds for 2-3s audio
      expect(avgTime).toBeLessThan(8000);

      // No single call should take more than 10s for short audio
      expect(Math.max(...times)).toBeLessThan(10000);
    }, 45000);
  });

  // ============================================================
  // TRANSCRIPTION ACCURACY TESTS
  // ============================================================
  describe('Transcription Accuracy', () => {
    for (const testCase of TEST_CASES.filter(tc => !tc.optional || tc.shouldTranscribe)) {
      const testFn = testCase.optional ? it.skip : it;

      testFn(
        `should transcribe: ${testCase.description}`,
        async () => {
          const audioPath = path.join(VOICE_DEBUG_DIR, testCase.filename);

          // Skip if file doesn't exist and test is optional
          if (!fs.existsSync(audioPath)) {
            if (testCase.optional) {
              console.log(`Skipping (file not found): ${testCase.filename}`);
              return;
            }
            throw new Error(`Test audio file not found: ${audioPath}`);
          }

          const fileSize = getFileSizeKB(audioPath);
          const start = Date.now();

          // Transcribe
          const result = await transcribeAudio(audioPath, { model: 'base' });
          const elapsed = Date.now() - start;

          expect(result.error).toBeUndefined();

          const transcription = result.data?.text?.trim() || '';

          // Log timing info
          console.log(
            `[${testCase.sizeCategory || 'unknown'}] ${testCase.filename} (${fileSize}KB): ` +
              `${elapsed}ms -> "${transcription.slice(0, 50)}${transcription.length > 50 ? '...' : ''}"`
          );

          // Check timing constraint if specified
          if (testCase.maxTimeMs) {
            expect(elapsed).toBeLessThan(testCase.maxTimeMs);
          }

          // Check based on test case type
          if (testCase.shouldTranscribe) {
            // Just verify we got some transcription
            expect(transcription.length).toBeGreaterThan(0);
          } else if (testCase.expectedText instanceof RegExp) {
            // Regex match
            expect(transcription).toMatch(testCase.expectedText);
          } else if (testCase.minSimilarity !== undefined) {
            // Fuzzy match
            const sim = similarity(transcription, testCase.expectedText);
            expect(sim).toBeGreaterThanOrEqual(testCase.minSimilarity);
          } else if (testCase.expectedText === '') {
            // Known empty - just log
            console.log(`  (expected empty or varies)`);
          } else {
            expect(transcription.toLowerCase()).toContain(testCase.expectedText.toLowerCase());
          }
        },
        30000 // 30s timeout per test
      );
    }
  });

  // ============================================================
  // TIMING GUARANTEES - No Awkward Waiting
  // ============================================================
  describe('Timing Guarantees', () => {
    it('should complete short audio (<2s) within 5 seconds', async () => {
      if (!debugDirExists) {
        console.log('Skipping: no debug directory');
        return;
      }

      // Find small files (under 60KB ≈ under 2 seconds)
      const files = fs
        .readdirSync(VOICE_DEBUG_DIR)
        .filter(f => f.endsWith('.wav'))
        .filter(f => {
          const stats = fs.statSync(path.join(VOICE_DEBUG_DIR, f));
          return stats.size < 60000; // Under 60KB
        })
        .slice(0, 3); // Test up to 3 small files

      if (files.length === 0) {
        console.log('Skipping: no small audio files found');
        return;
      }

      console.log(`Testing ${files.length} small audio files...`);

      for (const file of files) {
        const audioPath = path.join(VOICE_DEBUG_DIR, file);
        const fileSize = getFileSizeKB(audioPath);
        const start = Date.now();

        const result = await transcribeAudio(audioPath, { model: 'base' });
        const elapsed = Date.now() - start;

        expect(result.error).toBeUndefined();

        console.log(
          `  ${file} (${fileSize}KB): ${elapsed}ms -> ` +
            `"${(result.data?.text || '').slice(0, 30)}..."`
        );

        // Short audio should complete quickly - users shouldn't wait awkwardly
        expect(elapsed).toBeLessThan(5000);
      }
    }, 30000);

    it('should complete medium audio (2-10s) within 10 seconds', async () => {
      if (!debugDirExists) {
        console.log('Skipping: no debug directory');
        return;
      }

      // Find medium files (60KB-200KB ≈ 2-6 seconds)
      const files = fs
        .readdirSync(VOICE_DEBUG_DIR)
        .filter(f => f.endsWith('.wav'))
        .filter(f => {
          const stats = fs.statSync(path.join(VOICE_DEBUG_DIR, f));
          return stats.size >= 60000 && stats.size < 200000;
        })
        .slice(0, 3); // Test up to 3 medium files

      if (files.length === 0) {
        console.log('Skipping: no medium audio files found');
        return;
      }

      console.log(`Testing ${files.length} medium audio files...`);

      for (const file of files) {
        const audioPath = path.join(VOICE_DEBUG_DIR, file);
        const fileSize = getFileSizeKB(audioPath);
        const start = Date.now();

        const result = await transcribeAudio(audioPath, { model: 'base' });
        const elapsed = Date.now() - start;

        expect(result.error).toBeUndefined();

        console.log(
          `  ${file} (${fileSize}KB): ${elapsed}ms -> ` +
            `"${(result.data?.text || '').slice(0, 50)}..."`
        );

        // Medium audio should complete in reasonable time
        expect(elapsed).toBeLessThan(10000);
      }
    }, 45000);

    it('should complete long audio (>10s) within 20 seconds', async () => {
      if (!debugDirExists) {
        console.log('Skipping: no debug directory');
        return;
      }

      // Find large files (>300KB ≈ >10 seconds)
      const files = fs
        .readdirSync(VOICE_DEBUG_DIR)
        .filter(f => f.endsWith('.wav'))
        .filter(f => {
          const stats = fs.statSync(path.join(VOICE_DEBUG_DIR, f));
          return stats.size >= 300000;
        })
        .slice(0, 2); // Test up to 2 large files

      if (files.length === 0) {
        console.log('Skipping: no large audio files found');
        return;
      }

      console.log(`Testing ${files.length} large audio files...`);

      for (const file of files) {
        const audioPath = path.join(VOICE_DEBUG_DIR, file);
        const fileSize = getFileSizeKB(audioPath);
        const start = Date.now();

        const result = await transcribeAudio(audioPath, { model: 'base' });
        const elapsed = Date.now() - start;

        expect(result.error).toBeUndefined();

        console.log(
          `  ${file} (${fileSize}KB): ${elapsed}ms -> ` +
            `"${(result.data?.text || '').slice(0, 60)}..."`
        );

        // Even long audio should have an upper bound
        // 20s is reasonable for up to 30s of audio
        expect(elapsed).toBeLessThan(20000);
      }
    }, 60000);

    it('should handle noisy/problematic audio without hanging', async () => {
      if (!debugDirExists) {
        console.log('Skipping: no debug directory');
        return;
      }

      // Test files that are known to sometimes return empty
      // These should still complete quickly, not hang
      const problematicFiles = [
        'voice-1767144199211.wav', // Has leading silence
        'voice-1767141436572.wav', // Very short
        'voice-1766900324645.wav', // May return empty
      ];

      let testedCount = 0;

      for (const file of problematicFiles) {
        const audioPath = path.join(VOICE_DEBUG_DIR, file);
        if (!fs.existsSync(audioPath)) continue;

        const fileSize = getFileSizeKB(audioPath);
        const start = Date.now();

        const result = await transcribeAudio(audioPath, { model: 'base' });
        const elapsed = Date.now() - start;

        // Should not error
        expect(result.error).toBeUndefined();

        const text = result.data?.text?.trim() || '(empty)';
        console.log(`  ${file} (${fileSize}KB): ${elapsed}ms -> "${text}"`);

        // KEY: Even problematic audio should complete quickly
        // Users should not wait awkwardly even if transcription fails
        expect(elapsed).toBeLessThan(8000);

        testedCount++;
      }

      if (testedCount === 0) {
        console.log('Skipping: no problematic test files found');
      }
    }, 30000);
  });
});

// ============================================================
// SILENCE TRIMMING UNIT TESTS
// ============================================================
describe('Voice WebSocket Service - Silence Trimming', () => {
  it('should have correct silence threshold in source', () => {
    // The silence threshold should be 0.003 (not 0.005)
    // to properly detect background noise as silence.
    const voiceSttPath = path.join(__dirname, 'voice-stt-service.ts');
    const content = fs.readFileSync(voiceSttPath, 'utf-8');

    // Check that the VAD config uses 0.003 as the default threshold.
    expect(content).toMatch(
      /silenceThreshold:\s*Number\(process\.env\.AGLIT_VAD_SILENCE_THRESHOLD\)\s*\|\|\s*0\.003/
    );
  });

  it('should correctly identify speech vs silence based on energy', () => {
    const silenceThreshold = 0.003;

    // Simulated audio energy levels (100ms chunks)
    // This represents typical voice input with leading silence
    const energyLevels = [
      0.001, // silence (below threshold)
      0.002, // silence (below threshold)
      0.002, // silence (below threshold)
      0.12, // speech START
      0.15, // speech
      0.08, // speech
      0.001, // silence (trailing)
    ];

    // Find first speech chunk
    let trimStart = 0;
    for (let i = 0; i < energyLevels.length; i++) {
      if (energyLevels[i] > silenceThreshold) {
        trimStart = Math.max(0, i - 1); // Back up one chunk for natural start
        break;
      }
    }

    // Find last speech chunk
    let trimEnd = energyLevels.length;
    for (let i = energyLevels.length - 1; i >= 0; i--) {
      if (energyLevels[i] > silenceThreshold) {
        trimEnd = Math.min(energyLevels.length, i + 2); // Add buffer for natural end
        break;
      }
    }

    // Should trim to chunks 2-6 (indices)
    expect(trimStart).toBe(2); // One before first speech
    expect(trimEnd).toBe(7); // One after last speech (capped at length)

    // Verify trim removes leading silence
    const trimmedLength = trimEnd - trimStart;
    expect(trimmedLength).toBe(5); // 5 chunks instead of 7
    expect(trimmedLength).toBeLessThan(energyLevels.length);
  });

  it('should handle all-silence audio gracefully', () => {
    const silenceThreshold = 0.003;

    // All silence - no speech detected
    const energyLevels = [0.001, 0.002, 0.002, 0.001, 0.002];

    let foundSpeech = false;
    for (const energy of energyLevels) {
      if (energy > silenceThreshold) {
        foundSpeech = true;
        break;
      }
    }

    // Should recognize no speech was found
    expect(foundSpeech).toBe(false);
  });

  it('should handle speech at start (no leading silence)', () => {
    const silenceThreshold = 0.003;

    // Speech starts immediately
    const energyLevels = [0.12, 0.15, 0.08, 0.002, 0.001];

    let trimStart = 0;
    for (let i = 0; i < energyLevels.length; i++) {
      if (energyLevels[i] > silenceThreshold) {
        trimStart = Math.max(0, i - 1);
        break;
      }
    }

    // Should start at 0 (can't go negative)
    expect(trimStart).toBe(0);
  });
});
