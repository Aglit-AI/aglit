#!/usr/bin/env npx tsx
/**
 * STT Benchmark: Moonshine vs Whisper (faster-whisper)
 *
 * Compares both STT backends using persistent servers for fair comparison.
 *
 * Usage:
 *   npx tsx api/scripts/stt_benchmark.ts
 *   npx tsx api/scripts/stt_benchmark.ts --short    # Only test short utterances
 *   npx tsx api/scripts/stt_benchmark.ts --long     # Only test long audio
 *
 * Requirements:
 *   - Moonshine venv: ~/.aglit-ai-dev/python-venvs/moonshine/
 *   - Whisper venv: ~/.aglit-ai-dev/python-venvs/whisper/
 *   - Audio files in: ~/.aglit-ai-dev/logs/voice-debug/
 */

import * as fs from 'fs';
import * as path from 'path';
import { spawn, ChildProcess } from 'child_process';
import * as readline from 'readline';

const USER_DATA = process.env.HOME + '/.aglit-ai-dev';
const MOONSHINE_VENV = path.join(USER_DATA, 'python-venvs/moonshine/bin/python3');
const WHISPER_VENV = path.join(USER_DATA, 'python-venvs/whisper/bin/python3');
const SCRIPTS_DIR = path.dirname(__filename);

interface TranscribeResult {
  text: string;
  elapsed: number;
  duration: number;
  error?: string;
}

class STTServer {
  private process: ChildProcess | null = null;
  private rl: readline.Interface | null = null;
  private pendingRequests: Map<string, { resolve: (r: any) => void }> = new Map();
  private ready = false;
  private name: string;
  private preloadTime = 0;

  constructor(name: string) {
    this.name = name;
  }

  async start(pythonPath: string, scriptPath: string): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!fs.existsSync(pythonPath)) {
        reject(new Error(`Python not found: ${pythonPath}`));
        return;
      }
      if (!fs.existsSync(scriptPath)) {
        reject(new Error(`Script not found: ${scriptPath}`));
        return;
      }

      this.process = spawn(pythonPath, [scriptPath], {
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      this.rl = readline.createInterface({ input: this.process.stdout! });

      this.rl.on('line', (line) => {
        try {
          const response = JSON.parse(line);

          if (response.ready) {
            this.ready = true;
            this.preloadTime = response.preload_time || 0;
            resolve();
            return;
          }

          if (response.id && this.pendingRequests.has(response.id)) {
            this.pendingRequests.get(response.id)!.resolve(response);
            this.pendingRequests.delete(response.id);
          }
        } catch {
          // Ignore non-JSON lines
        }
      });

      this.process.stderr?.on('data', (data) => {
        const msg = data.toString().trim();
        if (msg.includes('Error') || msg.includes('error')) {
          console.error(`[${this.name}] ${msg}`);
        }
      });

      this.process.on('error', reject);

      this.process.on('close', (code) => {
        if (!this.ready) {
          reject(new Error(`${this.name} exited with code ${code} before ready`));
        }
      });

      setTimeout(() => {
        if (!this.ready) reject(new Error(`${this.name} failed to start within 90s`));
      }, 90000);
    });
  }

  getPreloadTime(): number {
    return this.preloadTime;
  }

  async transcribe(audioPath: string, model: string = 'base'): Promise<TranscribeResult> {
    if (!this.process || !this.ready) {
      return { text: '', elapsed: 0, duration: 0, error: 'Server not ready' };
    }

    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const start = performance.now();

    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(id);
        resolve({ text: '', elapsed: performance.now() - start, duration: 0, error: 'Timeout' });
      }, 60000);

      this.pendingRequests.set(id, {
        resolve: (response) => {
          clearTimeout(timeout);
          const elapsed = performance.now() - start;
          if (response.error) {
            resolve({ text: '', elapsed, duration: 0, error: response.error });
          } else {
            resolve({
              text: response.text || '',
              elapsed: response.elapsed ? response.elapsed * 1000 : elapsed,
              duration: response.duration || 0,
            });
          }
        },
      });

      const request = JSON.stringify({ id, audio_path: audioPath, model }) + '\n';
      this.process!.stdin!.write(request);
    });
  }

  stop(): void {
    if (this.process) {
      this.process.stdin?.write(JSON.stringify({ cmd: 'shutdown' }) + '\n');
      setTimeout(() => this.process?.kill(), 500);
    }
  }
}

function findAudioFiles(minSize: number, maxSize: number, limit: number): string[] {
  const voiceDebugDir = path.join(USER_DATA, 'logs/voice-debug');

  if (!fs.existsSync(voiceDebugDir)) {
    console.error(`Voice debug directory not found: ${voiceDebugDir}`);
    return [];
  }

  return fs.readdirSync(voiceDebugDir)
    .filter(f => f.endsWith('.wav'))
    .map(f => ({
      path: path.join(voiceDebugDir, f),
      size: fs.statSync(path.join(voiceDebugDir, f)).size,
    }))
    .filter(f => f.size >= minSize && f.size <= maxSize)
    .sort((a, b) => b.size - a.size)
    .slice(0, limit)
    .map(f => f.path);
}

async function runBenchmark(
  moonshine: STTServer,
  whisper: STTServer,
  audioFiles: string[],
  label: string
): Promise<{ moonshineAvg: number; whisperAvg: number }> {
  console.log(`\n--- ${label} ---\n`);
  console.log('File                          | Duration | Moonshine | Whisper   | Winner');
  console.log('------------------------------|----------|-----------|-----------|--------');

  let moonshineTotal = 0;
  let whisperTotal = 0;
  let count = 0;

  for (const audioPath of audioFiles) {
    const [m, w] = await Promise.all([
      moonshine.transcribe(audioPath),
      whisper.transcribe(audioPath),
    ]);

    const fileName = path.basename(audioPath).substring(0, 28);
    const duration = m.duration || w.duration;
    const winner = m.elapsed < w.elapsed ? 'M' : 'W';

    console.log(
      `${fileName.padEnd(29)} | ${duration.toFixed(1).padStart(6)}s | ${m.elapsed.toFixed(0).padStart(7)}ms | ${w.elapsed.toFixed(0).padStart(7)}ms | ${winner}`
    );

    moonshineTotal += m.elapsed;
    whisperTotal += w.elapsed;
    count++;
  }

  console.log('------------------------------|----------|-----------|-----------|--------');

  const avgM = moonshineTotal / count;
  const avgW = whisperTotal / count;

  console.log(
    `${'AVERAGE'.padEnd(29)} |          | ${avgM.toFixed(0).padStart(7)}ms | ${avgW.toFixed(0).padStart(7)}ms | ${avgM < avgW ? 'M' : 'W'}`
  );

  return { moonshineAvg: avgM, whisperAvg: avgW };
}

async function main() {
  const args = process.argv.slice(2);
  const testShort = args.includes('--short') || !args.includes('--long');
  const testLong = args.includes('--long') || !args.includes('--short');

  console.log('╔════════════════════════════════════════════════════════════════╗');
  console.log('║     STT Benchmark: Moonshine vs Whisper (faster-whisper)       ║');
  console.log('╚════════════════════════════════════════════════════════════════╝\n');

  // Check venvs
  if (!fs.existsSync(MOONSHINE_VENV)) {
    console.error(`Moonshine venv not found: ${MOONSHINE_VENV}`);
    console.error('Run the app once to auto-install, or manually create the venv.');
    process.exit(1);
  }
  if (!fs.existsSync(WHISPER_VENV)) {
    console.error(`Whisper venv not found: ${WHISPER_VENV}`);
    console.error('Run the app once to auto-install, or manually create the venv.');
    process.exit(1);
  }

  // Start servers
  const moonshine = new STTServer('Moonshine');
  const whisper = new STTServer('Whisper');

  console.log('Starting servers...');
  try {
    await Promise.all([
      moonshine.start(MOONSHINE_VENV, path.join(SCRIPTS_DIR, 'moonshine_server.py')),
      whisper.start(WHISPER_VENV, path.join(SCRIPTS_DIR, 'whisper_server.py')),
    ]);
  } catch (err) {
    console.error('Failed to start servers:', err);
    moonshine.stop();
    whisper.stop();
    process.exit(1);
  }

  console.log(`Moonshine ready (preload: ${moonshine.getPreloadTime().toFixed(2)}s)`);
  console.log(`Whisper ready (preload: ${whisper.getPreloadTime().toFixed(2)}s)`);

  // Find audio files
  // Short: 30KB-150KB (~1-5 seconds at 16kHz 16-bit mono)
  // Long: 500KB+ (~15+ seconds)
  const shortFiles = findAudioFiles(30000, 150000, 8);
  const longFiles = findAudioFiles(500000, 10000000, 5);

  if (shortFiles.length === 0 && longFiles.length === 0) {
    console.error('\nNo audio files found in ~/.aglit-ai-dev/logs/voice-debug/');
    console.error('Record some voice to create test files.');
    moonshine.stop();
    whisper.stop();
    process.exit(1);
  }

  // Warm up
  const warmupFile = shortFiles[0] || longFiles[0];
  if (warmupFile) {
    console.log('\nWarming up servers...');
    await moonshine.transcribe(warmupFile);
    await whisper.transcribe(warmupFile);
    console.log('Warmup complete.');
  }

  // Run benchmarks
  let shortResult = { moonshineAvg: 0, whisperAvg: 0 };
  let longResult = { moonshineAvg: 0, whisperAvg: 0 };

  if (testShort && shortFiles.length > 0) {
    shortResult = await runBenchmark(
      moonshine,
      whisper,
      shortFiles,
      'Short Utterances (1-5s) - Voice Assistant Use Case'
    );
  }

  if (testLong && longFiles.length > 0) {
    longResult = await runBenchmark(
      moonshine,
      whisper,
      longFiles,
      'Long Audio (15s+) - Batch Transcription'
    );
  }

  // Summary
  console.log('\n╔════════════════════════════════════════════════════════════════╗');
  console.log('║                          SUMMARY                               ║');
  console.log('╚════════════════════════════════════════════════════════════════╝\n');

  console.log('Preload times:');
  console.log(`  Moonshine: ${moonshine.getPreloadTime().toFixed(2)}s`);
  console.log(`  Whisper:   ${whisper.getPreloadTime().toFixed(2)}s`);
  console.log('');

  if (testShort && shortFiles.length > 0) {
    const winner = shortResult.moonshineAvg < shortResult.whisperAvg ? 'Moonshine' : 'Whisper';
    const ratio =
      shortResult.moonshineAvg < shortResult.whisperAvg
        ? shortResult.whisperAvg / shortResult.moonshineAvg
        : shortResult.moonshineAvg / shortResult.whisperAvg;

    console.log('Short utterances (voice assistant):');
    console.log(`  Moonshine: ${shortResult.moonshineAvg.toFixed(0)}ms avg`);
    console.log(`  Whisper:   ${shortResult.whisperAvg.toFixed(0)}ms avg`);
    console.log(`  Winner:    ${winner} (${ratio.toFixed(1)}x faster)`);
    console.log('');
  }

  if (testLong && longFiles.length > 0) {
    const winner = longResult.moonshineAvg < longResult.whisperAvg ? 'Moonshine' : 'Whisper';
    const ratio =
      longResult.moonshineAvg < longResult.whisperAvg
        ? longResult.whisperAvg / longResult.moonshineAvg
        : longResult.moonshineAvg / longResult.whisperAvg;

    console.log('Long audio (batch transcription):');
    console.log(`  Moonshine: ${longResult.moonshineAvg.toFixed(0)}ms avg`);
    console.log(`  Whisper:   ${longResult.whisperAvg.toFixed(0)}ms avg`);
    console.log(`  Winner:    ${winner} (${ratio.toFixed(1)}x faster)`);
    console.log('');
  }

  console.log('Notes:');
  console.log('  - Both use persistent servers (models stay in memory)');
  console.log('  - Whisper = faster-whisper (CTranslate2 optimized)');
  console.log('  - Moonshine = HuggingFace Transformers');
  console.log('  - M = Moonshine won, W = Whisper won');

  // Cleanup
  moonshine.stop();
  whisper.stop();
}

main().catch(console.error);
