/**
 * E2E test for custom_kdenlive video editing tool + p1_system play_video live stream playback.
 *
 * Validates that:
 * - We can generate two tiny MP4 clips via ffmpeg
 * - custom_kdenlive can stitch them into a single MP4
 * - p1_system play_video publishes a file live stream and includes subtitle tracks
 * - Deep link can be used to open the session in the windowed chat UI
 *
 * Run with:
 *   SERVER_PORT=49217 npx tsx packages/desktop-app/api/src/services/tool/first-party-providers/custom/custom-kdenlive.e2e.test.ts
 *
 * Requires:
 * - Desktop API server running (pnpm run dev)
 * - ffmpeg installed (custom_kdenlive uses it)
 * - Desktop app running (for the deep link open at the end)
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();

function parseJsonOrThrow(text: string, label: string): any {
  const trimmed = (text || '').trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // Tool responses may append non-JSON footer text (e.g., "[Tool Execution ID: ...]").
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      const candidate = trimmed.slice(start, end + 1);
      try {
        return JSON.parse(candidate);
      } catch {
        // fallthrough
      }
    }
    throw new Error(`${label}: expected JSON response but got: ${trimmed.slice(0, 300)}`);
  }
}

function runFfmpeg(args: string[]): void {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function assertFileLooksLikeMp4(filePath: string): void {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Missing expected MP4 at ${filePath}`);
  }
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size < 1024) {
    throw new Error(`Invalid MP4 file at ${filePath} (size=${stat.size})`);
  }
  const head = fs.readFileSync(filePath).subarray(0, 32);
  // MP4 typically contains "ftyp" early in the file.
  const asAscii = head.toString('ascii');
  if (!asAscii.includes('ftyp')) {
    throw new Error(`MP4 header missing "ftyp" for ${filePath}. head=${JSON.stringify(asAscii)}`);
  }
}

async function main(): Promise<void> {
  console.log('🧪 custom_kdenlive + play_video E2E Test');
  console.log('='.repeat(60));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    process.exit(1);
  }

  const agentId = 'root-agent';
  const sessionId = `e2e-kdenlive-${Date.now()}`;

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-kdenlive-e2e-'));
  const clip1 = path.join(workDir, 'clip-1.mp4');
  const clip2 = path.join(workDir, 'clip-2.mp4');
  const stitched = path.join(workDir, 'stitched.mp4');
  const subtitles = path.join(workDir, 'stitched.srt');

  console.log('\n1) Generating two small test clips with ffmpeg...\n');
  runFfmpeg([
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=red:s=640x360:d=1',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=1',
    '-shortest',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-ar',
    '48000',
    '-ac',
    '2',
    '-movflags',
    '+faststart',
    clip1,
  ]);
  runFfmpeg([
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=blue:s=640x360:d=1',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=880:duration=1',
    '-shortest',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-ar',
    '48000',
    '-ac',
    '2',
    '-movflags',
    '+faststart',
    clip2,
  ]);
  assertFileLooksLikeMp4(clip1);
  assertFileLooksLikeMp4(clip2);

  console.log('\n2) Stitching clips using custom_kdenlive...\n');
  const stitchResult = await harness.executeCustomTool(
    'custom_kdenlive',
    {
      action: 'stitch_clips',
      clips: [clip1, clip2],
      outputPath: stitched,
      overwrite: true,
    },
    agentId,
    { sessionId, timeout: 120000, reason: 'E2E: custom_kdenlive stitch_clips' }
  );
  if (!stitchResult.success) {
    throw new Error(stitchResult.error || stitchResult.response || 'stitch_clips failed');
  }
  const stitchJson = parseJsonOrThrow(stitchResult.response, 'stitch_clips');
  if (!stitchJson?.success) {
    throw new Error(`stitch_clips returned success=false: ${stitchResult.response}`);
  }
  if (String(stitchJson?.outputPath || '') !== stitched) {
    throw new Error(
      `stitch_clips outputPath mismatch: expected=${stitched} got=${stitchJson?.outputPath}`
    );
  }
  assertFileLooksLikeMp4(stitched);
  console.log(`   stitched: ${stitched}`);

  console.log('\n3) Writing a sidecar SRT subtitle file...\n');
  fs.writeFileSync(
    subtitles,
    [
      '1',
      '00:00:00,000 --> 00:00:00,900',
      'Hello from subtitles (segment 1)',
      '',
      '2',
      '00:00:00,900 --> 00:00:02,000',
      'Segment 2 (stitched clip)',
      '',
    ].join('\n'),
    'utf8'
  );
  if (!fs.existsSync(subtitles)) {
    throw new Error(`Failed to write subtitles at ${subtitles}`);
  }

  console.log(
    '\n4) Calling p1_system play_video (should publish a live stream player + subtitle tracks)...\n'
  );
  const playResult = await harness.executeTool(
    'p1_system',
    {
      action: 'play_video',
      path: stitched,
      subtitle_path: subtitles,
      copy_to_session: true,
    },
    agentId,
    { sessionId, timeout: 60000, reason: 'E2E: p1_system play_video (with subtitles)' }
  );
  if (!playResult.success) {
    throw new Error(playResult.error || playResult.response || 'play_video failed');
  }
  const playJson = parseJsonOrThrow(playResult.response, 'play_video');
  const sessionAssetUri = String(playJson?.sessionAssetUri || '');
  const subtitleTracks = Array.isArray(playJson?.subtitleTracks) ? playJson.subtitleTracks : [];
  if (!sessionAssetUri) {
    throw new Error(`play_video did not return sessionAssetUri. Response: ${playResult.response}`);
  }
  if (subtitleTracks.length < 1) {
    throw new Error(`play_video did not return subtitleTracks. Response: ${playResult.response}`);
  }
  console.log(`   sessionAssetUri: ${sessionAssetUri}`);
  console.log(`   subtitleTracks:  ${subtitleTracks.length}`);

  const scheme =
    process.env.AGLIT_APP_SCHEME ||
    (process.env.NODE_ENV === 'production' ? 'aglit-ai' : 'aglit-ai-dev');
  const deepLink = `${scheme}://chats/${encodeURIComponent(sessionId)}`;
  console.log('\n5) Deep link for windowed chat:\n');
  console.log(`   ${deepLink}`);

  // Best-effort: open the deep link so the desktop app focuses the session.
  if (process.platform === 'darwin') {
    try {
      execFileSync('open', [deepLink], { stdio: 'ignore' });
      console.log('\n   (Triggered macOS "open" for the deep link.)');
    } catch (error) {
      console.log(
        `\n   (Could not auto-open deep link: ${error instanceof Error ? error.message : String(error)})`
      );
    }
  }

  console.log('\n✅ Success: stitched video + subtitles ready in live stream');
  console.log(`   sessionId: ${sessionId}`);
  console.log(`   agentId:   ${agentId}`);
  console.log(`   video:     ${stitched}`);
  console.log(`   subtitles: ${subtitles}`);

  process.exit(0);
}

const IS_JEST = process.env.JEST_WORKER_ID !== undefined;

if (IS_JEST) {
  describe('custom_kdenlive E2E (manual)', () => {
    it.skip('skipped under Jest', () => {});
  });
} else {
  main().catch(error => {
    console.error('Fatal error:', error);
    process.exit(1);
  });
}
