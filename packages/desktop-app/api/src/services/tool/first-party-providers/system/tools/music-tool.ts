import { createHash, randomUUID } from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as os from 'os';
import * as path from 'path';
import * as readline from 'readline';
import { spawn, spawnSync } from 'child_process';

import type { CallToolResult, LiveStream, VisualFrame } from '@aglit-ai/types';
import { WELL_KNOWN_APP_IDS } from '@aglit-ai/types';

import { buildSessionAssetUri, isAnySessionAssetUri } from '../../../../../config/app-scheme';
import { PathManager } from '../../../../../utils/path-manager';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';
import type { LiveStreamControllerService } from '../../../../live-stream/live-stream-controller-service';

type AudioAction =
  | 'list_models'
  | 'uninstall_model'
  | 'check_status'
  | 'create'
  | 'edit'
  | 'mlx_benchmark'
  | 'benchmark_backends'
  | 'transcribe'
  | 'publish_preview';
type JobStatus = 'queued' | 'running' | 'completed' | 'failed';
type AudioJobAction = 'create' | 'edit';
type AudioInstallStatus = 'queued' | 'running' | 'completed' | 'failed';

type AudioInstallOptions = {
  source?: AudioModelState['source'];
  runtime_path?: string;
  download_url?: string;
  checkpoint_path?: string;
  python_path?: string;
  force?: boolean;
  install_deps?: boolean;
};

type PythonProbeResult =
  | { ok: true; mode?: 'with_home' | 'no_home' }
  | { ok: false; error: string };

type AudioMask = {
  start_sec: number;
  end_sec: number;
};

type AudioAssets = {
  source_audio_path?: string;
  reference_audio_path?: string;
  mask?: AudioMask;
};

type AudioModelState = {
  model: string;
  source: 'bundled' | 'local_path' | 'url';
  runtimePath: string;
  checkpointPath?: string;
  pythonPath?: string;
  runtimeVersion?: string;
  installedAt: string;
};

type AudioJob = {
  id: string;
  action: AudioJobAction;
  model: string;
  prompt: string;
  lyrics?: string;
  durationSeconds?: number;
  assets?: AudioAssets;
  config?: Record<string, unknown>;
  status: JobStatus;
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
  outputPath?: string;
  error?: string;
  runnerDetails?: Record<string, unknown>;
  logs: string[];
  install?: AudioInstallOptions;
};

type AudioInstallJob = {
  model: string;
  status: AudioInstallStatus;
  requestedAt: string;
  startedAt?: string;
  completedAt?: string;
  error?: string;
  details?: Record<string, unknown>;
  options?: AudioInstallOptions;
};

type AudioJobStore = {
  jobs: Map<string, AudioJob>;
  queue: string[];
  running: boolean;
  installJobs: Map<string, AudioInstallJob>;
  installQueue: string[];
  installRunning: boolean;
  aceServer?: AceStepServerState;
  mlxServer?: AceStepServerState;
};

type AceStepServerState = {
  key: string;
  pythonPath: string;
  runtimePath: string;
  pid: number;
  child: ReturnType<typeof spawn> & {
    stdin: NodeJS.WritableStream;
    stdout: NodeJS.ReadableStream;
    stderr: NodeJS.ReadableStream;
  };
  rl: readline.Interface;
  stderrTail: string;
  startedAt: number;
};

type BundledAudioManifest = {
  version?: number;
  models?: Array<{
    model: string;
    runtimeVersion?: string;
    archive: string;
    runtimeDir?: string;
    checkpointDir?: string;
    pythonPath?: string;
  }>;
};

type RunnerResult = {
  output_path?: string;
  details?: Record<string, unknown>;
};

const DEFAULT_MODEL = 'ace_step_legacy_edit';
const DEFAULT_RUNTIME_DIR = 'ace-step-main-ref';
const DEFAULT_BUNDLE_ARCHIVE = 'ace-step-main-ref.tar.gz';
const ACE_STEP_OG_PORTABLE_URL = 'https://files.acemusic.ai/acemusic/win/ACE-Step-1.5.7z';
const ACE_STEP_OG_SOURCE_URL =
  'https://github.com/ace-step/ACE-Step/archive/refs/heads/main.tar.gz';
const MODEL_STATE_FILE = 'model-state.json';
const MAX_JOB_LOG_CHARS = 8000;
const MAX_STATUS_JOBS = 25;
const INSTALL_QUEUE_WAIT_MS = 1500;
const MAX_GITHUB_REDIRECTS = 5;
const REQUIREMENTS_MARKER_FILE = '.aglit_requirements.json';
const MLX_BENCH_DIR = '__mlx_bench';
const MAX_PIP_OUTPUT_CHARS = 20_000;

const AUDIO_JOB_STORE_KEY = '__p1AudioJobStore';
const AUDIO_JOB_SNAPSHOT_FILE = '__p1_music_job_store.json';
const AUDIO_JOB_SNAPSHOT_VERSION = 1;

type PersistedAudioJobStore = {
  version: number;
  savedAt: string;
  jobs: Array<AudioJob>;
  installJobs: Array<AudioInstallJob>;
};

function getAudioJobSnapshotPath(): string {
  return path.join(PathManager.getUserDataPath(), 'audio-models', AUDIO_JOB_SNAPSHOT_FILE);
}

function sanitizeJobForSnapshot(job: AudioJob): AudioJob {
  const logs = Array.isArray(job.logs) ? job.logs : [];
  const trimmedLogs = logs
    .slice(Math.max(0, logs.length - 200))
    .map(line => trimLogs(String(line || '')))
    .filter(Boolean);
  // Store only fields we already have; avoid accidentally serializing huge transient objects.
  return {
    ...job,
    logs: trimmedLogs,
    // Queue/runtime state is ephemeral; don't keep restart-sensitive values.
    // If we restart while queued/running, we will surface as interrupted.
  };
}

function persistAudioJobStoreSnapshot(store: AudioJobStore): void {
  try {
    const snapshotDir = path.dirname(getAudioJobSnapshotPath());
    fs.mkdirSync(snapshotDir, { recursive: true });
    const jobs = Array.from(store.jobs.values())
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, MAX_STATUS_JOBS)
      .map(j => sanitizeJobForSnapshot(j));
    const installJobs = Array.from(store.installJobs.values()).map(j => ({ ...j }));
    const snapshot: PersistedAudioJobStore = {
      version: AUDIO_JOB_SNAPSHOT_VERSION,
      savedAt: new Date().toISOString(),
      jobs,
      installJobs,
    };
    const outPath = getAudioJobSnapshotPath();
    const tmpPath = `${outPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(snapshot, null, 2), 'utf8');
    fs.renameSync(tmpPath, outPath);
  } catch {
    // Best-effort only. Never break tool execution due to snapshot failure.
  }
}

function restoreAudioJobStoreSnapshot(store: AudioJobStore): void {
  try {
    const snapshotPath = getAudioJobSnapshotPath();
    if (!fs.existsSync(snapshotPath)) {
      return;
    }
    const parsed = JSON.parse(fs.readFileSync(snapshotPath, 'utf8')) as PersistedAudioJobStore;
    if (!parsed || parsed.version !== AUDIO_JOB_SNAPSHOT_VERSION) {
      return;
    }
    const nowIso = new Date().toISOString();
    let mutated = false;
    for (const job of Array.isArray(parsed.jobs) ? parsed.jobs : []) {
      if (!job?.id) continue;
      // If we restarted mid-job, mark it as interrupted; callers should re-run.
      if (job.status === 'queued' || job.status === 'running') {
        store.jobs.set(job.id, {
          ...job,
          status: 'failed',
          completedAt: job.completedAt || nowIso,
          error: job.error || 'Job was interrupted by a server restart (state restored from disk).',
        });
        mutated = true;
      } else {
        store.jobs.set(job.id, job);
      }
    }
    for (const installJob of Array.isArray(parsed.installJobs) ? parsed.installJobs : []) {
      if (!installJob?.model) continue;
      if (installJob.status === 'queued' || installJob.status === 'running') {
        store.installJobs.set(installJob.model, {
          ...installJob,
          status: 'failed',
          completedAt: installJob.completedAt || nowIso,
          error:
            installJob.error ||
            'Install was interrupted by a server restart (state restored from disk).',
        });
        mutated = true;
      } else {
        store.installJobs.set(installJob.model, installJob);
      }
    }

    // Keep the on-disk snapshot consistent with in-memory state so external tooling
    // (and humans tailing the JSON) don't see stale "running" statuses forever.
    if (mutated) {
      persistAudioJobStoreSnapshot(store);
    }
  } catch {
    // Ignore corrupt snapshots.
  }
}

function getAudioJobStore(): AudioJobStore {
  const globalObj = globalThis as typeof globalThis & {
    [AUDIO_JOB_STORE_KEY]?: AudioJobStore;
  };
  if (!globalObj[AUDIO_JOB_STORE_KEY]) {
    const store: AudioJobStore = {
      jobs: new Map<string, AudioJob>(),
      queue: [],
      running: false,
      installJobs: new Map<string, AudioInstallJob>(),
      installQueue: [],
      installRunning: false,
    };
    restoreAudioJobStoreSnapshot(store);
    globalObj[AUDIO_JOB_STORE_KEY] = store;
  }
  return globalObj[AUDIO_JOB_STORE_KEY] as AudioJobStore;
}

function sanitizeSegment(input: string): string {
  return input.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'default';
}

function toFiniteNumber(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function trimLogs(text: string): string {
  if (text.length <= MAX_JOB_LOG_CHARS) {
    return text;
  }
  return text.slice(text.length - MAX_JOB_LOG_CHARS);
}

function appendTail(current: string, chunk: string, maxChars: number): string {
  const next = current + chunk;
  if (next.length <= maxChars) return next;
  return next.slice(next.length - maxChars);
}

function fileExists(filePath: string | undefined): boolean {
  return Boolean(filePath && fs.existsSync(filePath));
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function isPidRunning(pid: number | undefined): boolean {
  if (!pid || !Number.isFinite(pid) || pid <= 0) return false;
  try {
    // Works on POSIX and Windows. Throws ESRCH if the process doesn't exist.
    process.kill(pid, 0);
    return true;
  } catch (err: any) {
    if (err?.code === 'ESRCH') return false;
    // EPERM (or other) means it exists but we can't signal it.
    return true;
  }
}

async function downloadFile(url: string, targetPath: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const parsed = new URL(url);
    const client = parsed.protocol === 'http:' ? http : https;
    const req = client.get(url, res => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        const next = new URL(res.headers.location, url).toString();
        downloadFile(next, targetPath).then(resolve).catch(reject);
        return;
      }
      if (status < 200 || status >= 300) {
        res.resume();
        reject(new Error(`Download failed with status ${status}`));
        return;
      }
      const tmpPath = `${targetPath}.download`;
      const out = fs.createWriteStream(tmpPath);
      res.pipe(out);
      out.on('finish', () => {
        out.close(err => {
          if (err) {
            reject(err);
            return;
          }
          fs.rename(tmpPath, targetPath, renameErr => {
            if (renameErr) {
              reject(renameErr);
              return;
            }
            resolve();
          });
        });
      });
      out.on('error', err => reject(err));
    });
    req.on('error', err => reject(err));
  });
}

async function acquireFileLock(
  lockPath: string,
  opts?: { staleMs?: number; waitMs?: number }
): Promise<() => void> {
  const staleMs = opts?.staleMs ?? 60 * 60 * 1000; // 1h
  const waitMs = opts?.waitMs ?? 1000;
  const started = Date.now();
  const info = JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() });

  // Cross-process lock to prevent multiple heavyweight python jobs running concurrently
  // (can easily OOM on 16GB machines when the 3.5B model is loaded twice).
  while (true) {
    try {
      fs.writeFileSync(lockPath, info, { encoding: 'utf8', flag: 'wx' });
      return () => {
        try {
          fs.unlinkSync(lockPath);
        } catch {
          // ignore
        }
      };
    } catch (err: any) {
      if (err?.code !== 'EEXIST') throw err;
      try {
        // If the lock holder process is gone, treat the lock as stale immediately.
        try {
          const raw = fs.readFileSync(lockPath, 'utf8');
          const parsed = JSON.parse(raw) as { pid?: number; startedAt?: string };
          if (parsed?.pid && !isPidRunning(parsed.pid)) {
            fs.unlinkSync(lockPath);
            continue;
          }
        } catch {
          // ignore parse errors and fall back to mtime-based staleness below
        }

        const st = fs.statSync(lockPath);
        if (Date.now() - st.mtimeMs > staleMs) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch {
        // If it disappeared between checks, retry immediately.
        continue;
      }
      // Wait and retry.
      await sleep(waitMs);
      // Safety: don't block forever.
      if (Date.now() - started > staleMs) {
        throw new Error(`Timed out waiting for existing lock: ${lockPath}`);
      }
    }
  }
}

export class MusicTool extends BaseTool {
  constructor(private readonly liveStreamControllerService: LiveStreamControllerService) {
    super();
  }

  get id(): string {
    return 'p1_music';
  }

  get name(): string {
    return 'p1_music';
  }

  get shortDescription(): string {
    return 'Run music create/edit jobs with automatic background model setup.';
  }

  get categories(): string[] {
    return ['System', 'App'];
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const action = String(args.action || '').trim() as AudioAction;
    if (!action) {
      return this.createErrorResult('action is required');
    }

    try {
      switch (action) {
        case 'list_models':
          return this.listModels(args);
        case 'uninstall_model':
          return await this.uninstallModel(args);
        case 'check_status':
          return this.checkStatus(args);
        case 'create':
          return this.queueJob('create', args);
        case 'edit':
          return this.queueJob('edit', args);
        case 'mlx_benchmark':
          return await this.mlxBenchmark(args);
        case 'benchmark_backends':
          return await this.benchmarkBackends(args);
        case 'transcribe':
          return await this.transcribe(args);
        case 'publish_preview':
          return await this.publishPreview(args, context);
        default:
          return this.createErrorResult(
            `Unsupported action: ${action}. Valid actions: list_models, uninstall_model, check_status, create, edit, mlx_benchmark, benchmark_backends, transcribe, publish_preview`
          );
      }
    } catch (error) {
      return this.createErrorResult(error instanceof Error ? error.message : String(error));
    }
  }

  private getBasicPitchRuntimeRoot(): string {
    return path.join(this.getAudioModelsRoot(), '__basic_pitch_ts');
  }

  private getBasicPitchOutputsRoot(): string {
    return path.join(this.getAudioOutputsRoot(), 'basic-pitch');
  }

  private async ensureBasicPitchRuntime(): Promise<{ runtimeRoot: string; nodePath: string }> {
    const runtimeRoot = this.getBasicPitchRuntimeRoot();
    fs.mkdirSync(runtimeRoot, { recursive: true });

    const pkgJsonPath = path.join(runtimeRoot, 'package.json');
    const desiredPkg = {
      name: 'aglit-basic-pitch-runtime',
      private: true,
      type: 'module',
      dependencies: {
        '@spotify/basic-pitch': '^1.0.0',
        '@tonejs/midi': '^2.0.28',
        '@tensorflow/tfjs': '^3.2.0',
        'ffmpeg-static': '^5.2.0',
      },
    };
    const desiredText = JSON.stringify(desiredPkg, null, 2) + '\n';
    if (!fs.existsSync(pkgJsonPath) || fs.readFileSync(pkgJsonPath, 'utf8') !== desiredText) {
      fs.writeFileSync(pkgJsonPath, desiredText, 'utf8');
    }

    // When this tool runs inside Electron, process.execPath is the Electron binary, not Node.
    // Running our `.mjs` transcribe script via Electron is extremely slow and can hang.
    // Prefer a real Node executable.
    const nodePath = (() => {
      const execPath = process.execPath || '';
      const base = path.basename(execPath).toLowerCase();
      if (base === 'electron' || base === 'electron.exe') {
        // Fall back to Node in PATH.
        return process.platform === 'win32' ? 'node.exe' : 'node';
      }
      return execPath;
    })();

    const hasDep = (dep: string): boolean => {
      try {
        return fs.existsSync(path.join(runtimeRoot, 'node_modules', dep));
      } catch {
        return false;
      }
    };

    if (
      !hasDep('@spotify/basic-pitch') ||
      !hasDep('@tonejs/midi') ||
      !hasDep('@tensorflow/tfjs') ||
      !hasDep('ffmpeg-static')
    ) {
      const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
      const stdout: string[] = [];
      const stderr: string[] = [];

      await new Promise<void>((resolve, reject) => {
        const child = spawn(npm, ['install', '--silent', '--no-fund', '--no-audit'], {
          cwd: runtimeRoot,
          env: {
            ...process.env,
          },
        });
        child.stdout?.on('data', chunk => stdout.push(chunk.toString()));
        child.stderr?.on('data', chunk => stderr.push(chunk.toString()));
        child.on('error', err => reject(err));
        child.on('close', code => {
          if (code === 0) {
            resolve();
            return;
          }
          reject(
            new Error(
              trimLogs(
                `Failed to install basic-pitch runtime deps (exit ${code}).\n` +
                  `${stderr.join('') || stdout.join('') || 'No logs.'}`
              )
            )
          );
        });
      });

      if (!hasDep('@spotify/basic-pitch')) {
        throw new Error(
          'basic-pitch runtime install completed but @spotify/basic-pitch is missing.'
        );
      }
    }

    return { runtimeRoot, nodePath };
  }

  private writeBasicPitchTranscribeScript(runtimeRoot: string): string {
    const scriptPath = path.join(runtimeRoot, 'transcribe.mjs');
    const script = `import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

import ffmpegPath from 'ffmpeg-static';
import midiPkg from '@tonejs/midi';
import basicPitchPkg from '@spotify/basic-pitch';
import tfPkg from '@tensorflow/tfjs';

const { Midi } = midiPkg;
const { BasicPitch, outputToNotesPoly, noteFramesToTime } = basicPitchPkg;
const tf = tfPkg?.default ?? tfPkg;

const args = (() => {
  const out = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 1) {
    const k = argv[i];
    if (!k?.startsWith('--')) continue;
    const key = k.slice(2);
    const val = argv[i + 1];
    if (val && !val.startsWith('--')) {
      out[key] = val;
      i += 1;
    } else {
      out[key] = true;
    }
  }
  return out;
})();

const inputPath = String(args.input || '');
const outputPath = String(args.output || '');
const tempoBpm = Number(args.tempo_bpm || 120);
const minNoteMs = Number(args.minimum_note_length_ms || 50);
const onsetThreshold = Number(args.onset_threshold || 0.5);
const frameThreshold = Number(args.frame_threshold || 0.3);
const targetMaxNotes = args.max_notes ? Number(args.max_notes) : null;
const maxPasses = args.max_passes ? Number(args.max_passes) : 6;

if (!inputPath || !outputPath) {
  throw new Error('Missing --input or --output');
}
if (!fs.existsSync(inputPath)) {
  throw new Error('Input audio not found: ' + inputPath);
}

const decodeToF32 = async () => {
  const ff = ffmpegPath || 'ffmpeg';
  const chunks = [];
  await new Promise((resolve, reject) => {
    const child = spawn(ff, [
      '-hide_banner',
      '-loglevel', 'error',
      '-i', inputPath,
      '-ac', '1',
      '-ar', '22050',
      '-f', 'f32le',
      'pipe:1',
    ]);
    child.stdout.on('data', c => chunks.push(c));
    let err = '';
    child.stderr.on('data', c => { err += c.toString('utf8'); });
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) return resolve();
      reject(new Error('ffmpeg decode failed (exit ' + code + '): ' + err));
    });
  });
  const buf = Buffer.concat(chunks);
  const float = new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
  return new Float32Array(float);
};

const require = createRequire(import.meta.url);
const pkgPath = require.resolve('@spotify/basic-pitch/package.json');
const pkgDir = path.dirname(pkgPath);
const modelDir = path.join(pkgDir, 'model');
const modelJsonPath = path.join(modelDir, 'model.json');
if (!fs.existsSync(modelJsonPath)) {
  throw new Error('basic-pitch model.json not found at: ' + modelJsonPath);
}

    const loadGraphModelFromDisk = async () => {
      const raw = JSON.parse(fs.readFileSync(modelJsonPath, 'utf8'));
      const weightsManifest = Array.isArray(raw.weightsManifest) ? raw.weightsManifest : [];
      const weightSpecs = weightsManifest.flatMap(g => Array.isArray(g.weights) ? g.weights : []);
      const weightPaths = weightsManifest.flatMap(g => Array.isArray(g.paths) ? g.paths : []);
      if (weightPaths.length === 0) {
        throw new Error('basic-pitch model.json has no weightsManifest paths');
      }
      const shards = weightPaths.map(p => fs.readFileSync(path.join(modelDir, p)));
      const weightDataBuf = Buffer.concat(shards);
      const weightData = weightDataBuf.buffer.slice(
        weightDataBuf.byteOffset,
        weightDataBuf.byteOffset + weightDataBuf.byteLength
      );

  const handler = {
    load: async () => ({
      modelTopology: raw.modelTopology,
      weightSpecs,
      weightData,
      format: raw.format,
      generatedBy: raw.generatedBy,
      convertedBy: raw.convertedBy,
    }),
  };

  return tf.loadGraphModel(handler);
};

const pcm = await decodeToF32();
const graphModel = await loadGraphModelFromDisk();
const basicPitch = new BasicPitch(graphModel);

const frames = [];
const onsets = [];
const contours = [];
await basicPitch.evaluateModel(
  pcm,
  (f, o, c) => {
    frames.push(...f);
    onsets.push(...o);
    contours.push(...c);
  },
  () => {}
);

const fps = Math.floor(22050 / 256);
let minNoteFrames = Math.max(1, Math.round((minNoteMs / 1000) * fps));

// Basic Pitch can generate extremely note-dense MIDI (esp. noisy/complex audio),
// which can OOM downstream score renderers like MuseScore. When max_notes is set,
// we first increase the minimum note length (cheap, no re-inference) until the
// note count drops, then as a final fallback prune by a simple salience score.
let noteFrames = outputToNotesPoly(frames, onsets, onsetThreshold, frameThreshold, minNoteFrames);
let passes = 0;
if (targetMaxNotes && Number.isFinite(targetMaxNotes) && targetMaxNotes > 0) {
  const limit = Math.floor(targetMaxNotes);
  const maxIters = Math.max(0, Math.min(12, Math.floor(maxPasses)));
  while (noteFrames.length > limit && passes < maxIters) {
    passes += 1;
    // Increase minimum note length by ~35% each pass.
    minNoteFrames = Math.max(minNoteFrames + 1, Math.round(minNoteFrames * 1.35));
    noteFrames = outputToNotesPoly(frames, onsets, onsetThreshold, frameThreshold, minNoteFrames);
  }
}

let notes = noteFramesToTime(noteFrames);
const rawCount = notes.length;
if (targetMaxNotes && Number.isFinite(targetMaxNotes) && targetMaxNotes > 0 && notes.length > targetMaxNotes) {
  const limit = Math.floor(targetMaxNotes);
  notes = notes
    .map(n => ({
      n,
      // Favor longer, louder notes.
      w:
        Math.max(0, Number(n.durationSeconds || 0)) *
        Math.max(0.01, Math.min(1.0, Number(n.amplitude ?? 0.8))),
    }))
    .sort((a, b) => b.w - a.w)
    .slice(0, limit)
    .map(x => x.n)
    .sort((a, b) => Number(a.startTimeSeconds || 0) - Number(b.startTimeSeconds || 0));
}

const midi = new Midi();
midi.header.setTempo(Math.max(30, Math.min(300, tempoBpm)));
const track = midi.addTrack();
for (const n of notes) {
  const midiNum = typeof n.pitchMidi === 'number' ? n.pitchMidi : null;
  if (midiNum === null) continue;
  const start = Number(n.startTimeSeconds || 0);
  const dur = Math.max(0, Number(n.durationSeconds || 0));
  const velocity = typeof n.amplitude === 'number' ? Math.max(0.05, Math.min(1.0, n.amplitude)) : 0.8;
  track.addNote({ midi: Math.round(midiNum), time: start, duration: dur, velocity });
}

fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, Buffer.from(midi.toArray()));

console.log(
  JSON.stringify({
    ok: true,
    outputPath,
    noteCount: notes.length,
    rawNoteCount: rawCount,
    passes,
    minNoteFrames,
  })
);
`;

    if (!fs.existsSync(scriptPath) || fs.readFileSync(scriptPath, 'utf8') !== script) {
      fs.writeFileSync(scriptPath, script, 'utf8');
    }
    return scriptPath;
  }

  private async transcribe(args: Record<string, any>): Promise<CallToolResult> {
    const audioPath = String(args.audio_path || '').trim();
    if (!audioPath) {
      return this.createErrorResult('audio_path is required');
    }
    if (!fs.existsSync(audioPath)) {
      return this.createErrorResult(`audio_path not found: ${audioPath}`);
    }

    const force = Boolean(args.force);
    const tempoBpm = Number(args.tempo_bpm ?? 120);
    const minimumNoteLengthMs = Number(args.minimum_note_length_ms ?? 50);
    const onsetThreshold = Number(args.onset_threshold ?? 0.5);
    const frameThreshold = Number(args.frame_threshold ?? 0.3);
    const maxNotes = args.max_notes === undefined ? 12_000 : Number(args.max_notes);
    const maxPasses = args.max_passes === undefined ? 6 : Number(args.max_passes);

    const outRoot = this.getBasicPitchOutputsRoot();
    fs.mkdirSync(outRoot, { recursive: true });
    const defaultName =
      path.basename(audioPath).replace(/\.[^/.]+$/, '') +
      `-basic-pitch-${new Date().toISOString().replace(/[:.]/g, '-')}.mid`;
    const outputPath = String(args.output_path || path.join(outRoot, defaultName)).trim();
    if (!outputPath) {
      return this.createErrorResult('output_path resolved to empty');
    }
    if (fs.existsSync(outputPath) && !force) {
      return this.createErrorResult(`output_path already exists: ${outputPath} (set force=true)`);
    }

    const { runtimeRoot, nodePath } = await this.ensureBasicPitchRuntime();
    const scriptPath = this.writeBasicPitchTranscribeScript(runtimeRoot);

    const stdout: string[] = [];
    const stderr: string[] = [];
    const startedAt = Date.now();

    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        nodePath,
        [
          scriptPath,
          '--input',
          audioPath,
          '--output',
          outputPath,
          '--tempo_bpm',
          String(tempoBpm),
          '--minimum_note_length_ms',
          String(minimumNoteLengthMs),
          '--onset_threshold',
          String(onsetThreshold),
          '--frame_threshold',
          String(frameThreshold),
          '--max_notes',
          String(maxNotes),
          '--max_passes',
          String(maxPasses),
        ],
        {
          cwd: runtimeRoot,
          env: {
            ...process.env,
            NODE_PATH: path.join(runtimeRoot, 'node_modules'),
          },
        }
      );
      child.stdout?.on('data', chunk => stdout.push(chunk.toString()));
      child.stderr?.on('data', chunk => stderr.push(chunk.toString()));
      child.on('error', err => reject(err));
      child.on('close', code => {
        if (code === 0) {
          resolve();
          return;
        }
        reject(
          new Error(
            trimLogs(
              `basic-pitch transcribe failed (exit ${code}).\n${stderr.join('') || stdout.join('') || 'No logs.'}`
            )
          )
        );
      });
    });

    const elapsedMs = Date.now() - startedAt;
    if (!fs.existsSync(outputPath)) {
      return this.createErrorResult(`Transcribe succeeded but output_path missing: ${outputPath}`, {
        stdout: trimLogs(stdout.join('')),
        stderr: trimLogs(stderr.join('')),
      });
    }

    let details: any = { elapsed_ms: elapsedMs };
    try {
      const lines = stdout
        .join('')
        .split(/\r?\n/g)
        .map(line => line.trim())
        .filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        try {
          details = { ...details, ...(JSON.parse(lines[i]) as any) };
          break;
        } catch {
          continue;
        }
      }
    } catch {
      // ignore
    }

    return this.createSuccessResult({
      success: true,
      action: 'transcribe',
      output_path: outputPath,
      details,
    });
  }

  private resolveToSessionAssetUri(params: {
    input: string;
    agentId: string;
    sessionId: string;
    songId: string;
    kind: 'pdf' | 'audio' | 'midi' | 'musicxml';
  }): string {
    const { input, agentId, sessionId, songId, kind } = params;
    const raw = String(input || '').trim();
    if (!raw) {
      throw new Error(`${kind}_path is required`);
    }

    if (isAnySessionAssetUri(raw)) {
      return raw;
    }

    if (raw.startsWith('/session-assets/')) {
      // Normalized asset URL path; the frontend can resolve this directly.
      return raw;
    }

    if (!fs.existsSync(raw)) {
      throw new Error(`${kind}_path not found: ${raw}`);
    }
    const st = fs.statSync(raw);
    if (!st.isFile()) {
      throw new Error(`${kind}_path is not a file: ${raw}`);
    }

    const safeSong = sanitizeSegment(songId);
    const fileName = path.basename(raw);
    const rel = [
      'agents',
      agentId,
      'sessions',
      sessionId,
      'artifacts',
      'music',
      safeSong,
      fileName,
    ];
    const dstAbs = path.join(PathManager.getUserDataPath(), ...rel);
    fs.mkdirSync(path.dirname(dstAbs), { recursive: true });
    if (path.resolve(raw) !== path.resolve(dstAbs)) {
      fs.copyFileSync(raw, dstAbs);
    }

    return buildSessionAssetUri(
      `agents/${agentId}/sessions/${sessionId}/artifacts/music/${safeSong}/${fileName}`
    );
  }

  private async publishPreview(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const agentId = String(context?.agentId || '').trim();
    const sessionId = String(context?.sessionId || '').trim();
    if (!agentId || !sessionId) {
      return this.createErrorResult(
        'publish_preview requires an agent/session context. Run this from an active chat session.'
      );
    }

    const songId = String(args.song_id || '').trim();
    if (!songId) {
      return this.createErrorResult('song_id is required');
    }

    const title = String(args.title || '').trim() || 'Song';
    const status = (String(args.status || 'ended') as 'running' | 'ended' | 'error') || 'ended';

    const pdfPathRaw = typeof args.pdf_path === 'string' ? args.pdf_path : '';
    const audioPathRaw = typeof args.audio_path === 'string' ? args.audio_path : '';
    const midiPathRaw = typeof args.midi_path === 'string' ? args.midi_path : '';
    const musicXmlPathRaw = typeof args.musicxml_path === 'string' ? args.musicxml_path : '';

    const pdfAssetUri = pdfPathRaw
      ? this.resolveToSessionAssetUri({
          input: pdfPathRaw,
          agentId,
          sessionId,
          songId,
          kind: 'pdf',
        })
      : '';
    const audioAssetUri = audioPathRaw
      ? this.resolveToSessionAssetUri({
          input: audioPathRaw,
          agentId,
          sessionId,
          songId,
          kind: 'audio',
        })
      : '';
    const midiAssetUri = midiPathRaw
      ? this.resolveToSessionAssetUri({
          input: midiPathRaw,
          agentId,
          sessionId,
          songId,
          kind: 'midi',
        })
      : '';
    const musicXmlAssetUri = musicXmlPathRaw
      ? this.resolveToSessionAssetUri({
          input: musicXmlPathRaw,
          agentId,
          sessionId,
          songId,
          kind: 'musicxml',
        })
      : '';

    const timestamp = Date.now();
    const streamId = `music:${sanitizeSegment(songId)}`;
    const frames: VisualFrame[] = [];
    let t = timestamp;
    if (pdfAssetUri) {
      frames.push({ type: 'visual', path: pdfAssetUri, timestamp: t++ });
    }
    if (audioAssetUri) {
      frames.push({ type: 'visual', path: audioAssetUri, timestamp: t++ });
    }
    if (midiAssetUri) {
      frames.push({ type: 'visual', path: midiAssetUri, timestamp: t++ });
    }
    if (musicXmlAssetUri) {
      frames.push({ type: 'visual', path: musicXmlAssetUri, timestamp: t++ });
    }

    const snapshot: LiveStream = {
      streamId,
      sessionId,
      agentId,
      appId: WELL_KNOWN_APP_IDS.MUSIC,
      appName: 'Music',
      windowId: songId,
      windowName: title,
      timestamp,
      updatedAt: timestamp,
      status,
      frames,
      annotations: [],
    };

    await this.liveStreamControllerService.publishEvent(agentId, sessionId, snapshot);
    await this.liveStreamControllerService.persistStreamSnapshot({
      agentId,
      sessionId,
      streamId,
      streamType: 'file',
      snapshot,
    });

    return this.createSuccessResult(
      {
        success: true,
        action: 'publish_preview',
        stream_id: streamId,
        pdf_asset_uri: pdfAssetUri || undefined,
        audio_asset_uri: audioAssetUri || undefined,
        midi_asset_uri: midiAssetUri || undefined,
        musicxml_asset_uri: musicXmlAssetUri || undefined,
      },
      songId,
      'Published music preview stream.'
    );
  }

  private async mlxBenchmark(args: Record<string, any>): Promise<CallToolResult> {
    const toFiniteNumber = (value: unknown, fallback: number): number => {
      const n = Number(value);
      return Number.isFinite(n) ? n : fallback;
    };
    const size = Math.max(256, Math.min(8192, Math.floor(toFiniteNumber(args.size, 2048))));
    const iterations = Math.max(5, Math.min(500, Math.floor(toFiniteNumber(args.iterations, 50))));

    const benchRoot = path.join(this.getAudioModelsRoot(), MLX_BENCH_DIR);
    fs.mkdirSync(benchRoot, { recursive: true });

    const pythonPath = await this.ensureRuntimeVenvPython(benchRoot, undefined);
    await this.ensurePythonImports(pythonPath, [
      { pip: 'mlx', importStmt: 'import mlx.core as mx' },
    ]);

    const scriptPath = path.join(benchRoot, 'mlx_benchmark.py');
    const scriptText =
      `import argparse, json, time\n\n` +
      `import mlx.core as mx\n\n` +
      `parser = argparse.ArgumentParser()\n` +
      `parser.add_argument('--size', type=int, required=True)\n` +
      `parser.add_argument('--iterations', type=int, required=True)\n` +
      `args = parser.parse_args()\n\n` +
      `# Strict GPU-only: fail if MLX is not using Metal.\n` +
      `try:\n` +
      `    mx.set_default_device(mx.gpu)\n` +
      `except Exception:\n` +
      `    pass\n` +
      `dev = str(mx.default_device())\n` +
      `if 'gpu' not in dev.lower():\n` +
      `    raise SystemExit('mlx default device is not gpu: ' + dev)\n\n` +
      `n = int(args.size)\n` +
      `iters = int(args.iterations)\n` +
      `mx.random.seed(0)\n` +
      `a = mx.random.normal((n, n), dtype=mx.float16)\n` +
      `b = mx.random.normal((n, n), dtype=mx.float16)\n\n` +
      `# Warmup\n` +
      `mx.eval(mx.matmul(a, b))\n\n` +
      `times = []\n` +
      `for _ in range(iters):\n` +
      `    t0 = time.perf_counter()\n` +
      `    c = mx.matmul(a, b)\n` +
      `    mx.eval(c)\n` +
      `    times.append((time.perf_counter() - t0) * 1000.0)\n\n` +
      `avg_ms = sum(times) / len(times)\n` +
      `print(json.dumps({'device': dev, 'size': n, 'iterations': iters, 'avg_ms': avg_ms}))\n`;

    if (!fs.existsSync(scriptPath) || fs.readFileSync(scriptPath, 'utf8') !== scriptText) {
      fs.writeFileSync(scriptPath, scriptText, 'utf8');
    }

    const stdout: string[] = [];
    const stderr: string[] = [];
    const startedAt = Date.now();

    try {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(
          pythonPath,
          [scriptPath, '--size', String(size), '--iterations', String(iterations)],
          {
            cwd: benchRoot,
            env: this.getPythonEnv('with_home'),
          }
        );
        child.stdout?.on('data', chunk => stdout.push(chunk.toString()));
        child.stderr?.on('data', chunk => stderr.push(chunk.toString()));
        child.on('error', err => reject(err));
        child.on('close', code => {
          if (code === 0) {
            resolve();
            return;
          }
          reject(
            new Error(
              trimLogs(
                `mlx_benchmark failed (code ${code}).\n${stderr.join('') || stdout.join('') || 'No logs.'}`
              )
            )
          );
        });
      });
    } catch (error) {
      return this.createErrorResult(error instanceof Error ? error.message : String(error), {
        stdout: trimLogs(stdout.join('')),
        stderr: trimLogs(stderr.join('')),
      });
    }

    const elapsedMs = Date.now() - startedAt;
    const stdoutText = stdout.join('');
    const lines = stdoutText
      .split(/\r?\n/g)
      .map(line => line.trim())
      .filter(Boolean);
    let parsed: any = null;
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        parsed = JSON.parse(lines[i]);
        break;
      } catch {
        continue;
      }
    }

    if (!parsed || typeof parsed !== 'object') {
      return this.createErrorResult('mlx_benchmark did not produce JSON output', {
        stdout: trimLogs(stdoutText),
        stderr: trimLogs(stderr.join('')),
      });
    }

    return this.createSuccessResult({
      success: true,
      action: 'mlx_benchmark',
      details: {
        ...parsed,
        elapsed_ms: elapsedMs,
      },
    });
  }

  private async benchmarkBackends(args: Record<string, any>): Promise<CallToolResult> {
    const model = String(args.model || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
    const size = Math.max(256, Math.min(8192, Math.floor(toFiniteNumber(args.size, 1024))));
    const iterations = Math.max(3, Math.min(200, Math.floor(toFiniteNumber(args.iterations, 20))));

    const state = this.readModelState(model);
    if (!state) {
      return this.createErrorResult(
        `Model "${model}" is not installed yet. Run p1_music create/edit to trigger install, or run list_models/check_status to confirm.`
      );
    }

    // Use the model runtime venv so torch is available (pip DNS is unreliable in some environments).
    let pythonPath = state.pythonPath || this.getRuntimeVenvPython(state.runtimePath);
    const pythonProbe = this.probePythonBinaryAuto(pythonPath, ['-c', 'import encodings, sys']);
    if (!pythonProbe.ok) {
      pythonPath = await this.ensureRuntimeVenvPython(state.runtimePath, state.pythonPath);
    }

    const torchProbe = this.probePythonBinaryAuto(pythonPath, [
      '-c',
      'import torch; print(torch.__version__)',
    ]);
    if (!torchProbe.ok) {
      return this.createErrorResult(
        `Python environment for "${model}" is missing torch. Try reinstall with install.install_deps: true. Probe error: ${torchProbe.error || 'unknown error'}`
      );
    }

    // MLX is optional. We'll attempt an offline wheel install (curl-based) if missing.
    try {
      await this.ensurePythonImports(pythonPath, [
        { pip: 'mlx', importStmt: 'import mlx.core as mx' },
      ]);
    } catch (err) {
      // Keep going; we'll report mlx as unavailable.
    }

    const benchRoot = path.join(this.getAudioModelsRoot(), '__backend_bench');
    fs.mkdirSync(benchRoot, { recursive: true });

    const scriptPath = path.join(benchRoot, 'benchmark_backends.py');
    const scriptText =
      `import argparse, json, time, os, platform, ctypes\n` +
      `import torch\n` +
      `\n` +
      `def metal_probe():\n` +
      `    if platform.system() != 'Darwin':\n` +
      `        return None\n` +
      `    try:\n` +
      `        lib = ctypes.cdll.LoadLibrary('/System/Library/Frameworks/Metal.framework/Metal')\n` +
      `        lib.MTLCreateSystemDefaultDevice.restype = ctypes.c_void_p\n` +
      `        ptr = lib.MTLCreateSystemDefaultDevice()\n` +
      `        return bool(ptr)\n` +
      `    except Exception as e:\n` +
      `        return 'error: ' + str(e)\n` +
      `\n` +
      `def bench_torch(device: str, n: int, iters: int):\n` +
      `    # Avoid tiny sizes where overhead dominates.\n` +
      `    a = torch.randn((n, n), device=device, dtype=torch.float32)\n` +
      `    b = torch.randn((n, n), device=device, dtype=torch.float32)\n` +
      `    # Warmup\n` +
      `    _ = a @ b\n` +
      `    if device == 'cuda':\n` +
      `        torch.cuda.synchronize()\n` +
      `    if device == 'mps':\n` +
      `        torch.mps.synchronize()\n` +
      `    times = []\n` +
      `    for _i in range(iters):\n` +
      `        t0 = time.perf_counter()\n` +
      `        _ = a @ b\n` +
      `        if device == 'cuda':\n` +
      `            torch.cuda.synchronize()\n` +
      `        if device == 'mps':\n` +
      `            torch.mps.synchronize()\n` +
      `        times.append((time.perf_counter() - t0) * 1000.0)\n` +
      `    return sum(times) / len(times)\n` +
      `\n` +
      `def bench_mlx(n: int, iters: int):\n` +
      `    try:\n` +
      `        import mlx.core as mx\n` +
      `    except Exception as e:\n` +
      `        return None, 'import_failed: ' + str(e)\n` +
      `    try:\n` +
      `        mx.set_default_device(mx.gpu)\n` +
      `    except Exception:\n` +
      `        pass\n` +
      `    dev = str(mx.default_device())\n` +
      `    if 'gpu' not in dev.lower():\n` +
      `        return None, 'not_gpu: ' + dev\n` +
      `    mx.random.seed(0)\n` +
      `    a = mx.random.normal((n, n), dtype=mx.float16)\n` +
      `    b = mx.random.normal((n, n), dtype=mx.float16)\n` +
      `    mx.eval(mx.matmul(a, b))\n` +
      `    times = []\n` +
      `    for _i in range(iters):\n` +
      `        t0 = time.perf_counter()\n` +
      `        c = mx.matmul(a, b)\n` +
      `        mx.eval(c)\n` +
      `        times.append((time.perf_counter() - t0) * 1000.0)\n` +
      `    return sum(times) / len(times), None\n` +
      `\n` +
      `parser = argparse.ArgumentParser()\n` +
      `parser.add_argument('--size', type=int, required=True)\n` +
      `parser.add_argument('--iterations', type=int, required=True)\n` +
      `args = parser.parse_args()\n` +
      `n = int(args.size)\n` +
      `iters = int(args.iterations)\n` +
      `out = {\n` +
      `  'torch': {\n` +
      `    'version': getattr(torch, '__version__', None),\n` +
      `    'cuda_available': bool(torch.cuda.is_available()),\n` +
      `    'mps_built': bool(getattr(torch.backends, 'mps', None) and torch.backends.mps.is_built()),\n` +
      `    'mps_available': bool(getattr(torch.backends, 'mps', None) and torch.backends.mps.is_available()),\n` +
      `    'pytorch_enable_mps_fallback': os.environ.get('PYTORCH_ENABLE_MPS_FALLBACK'),\n` +
      `    'metal_default_device': metal_probe(),\n` +
      `  },\n` +
      `  'bench': {\n` +
      `    'size': n,\n` +
      `    'iterations': iters,\n` +
      `  },\n` +
      `}\n` +
      `# Torch CPU\n` +
      `t0 = time.time()\n` +
      `out['bench']['torch_cpu_avg_ms'] = bench_torch('cpu', n, iters)\n` +
      `out['bench']['torch_cpu_elapsed_ms'] = int((time.time() - t0) * 1000)\n` +
      `# Torch MPS (if available)\n` +
      `if out['torch']['mps_available']:\n` +
      `  t1 = time.time()\n` +
      `  out['bench']['torch_mps_avg_ms'] = bench_torch('mps', n, iters)\n` +
      `  out['bench']['torch_mps_elapsed_ms'] = int((time.time() - t1) * 1000)\n` +
      `# MLX (strict gpu)\n` +
      `t2 = time.time()\n` +
      `mlx_avg, mlx_err = bench_mlx(n, iters)\n` +
      `out['bench']['mlx_avg_ms'] = mlx_avg\n` +
      `out['bench']['mlx_error'] = mlx_err\n` +
      `out['bench']['mlx_elapsed_ms'] = int((time.time() - t2) * 1000)\n` +
      `print(json.dumps(out))\n`;

    if (!fs.existsSync(scriptPath) || fs.readFileSync(scriptPath, 'utf8') !== scriptText) {
      fs.writeFileSync(scriptPath, scriptText, 'utf8');
    }

    const stdout: string[] = [];
    const stderr: string[] = [];
    const startedAt = Date.now();
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        pythonPath,
        [scriptPath, '--size', String(size), '--iterations', String(iterations)],
        {
          cwd: benchRoot,
          env: this.getPythonEnv('with_home'),
        }
      );
      child.stdout?.on('data', chunk => stdout.push(chunk.toString()));
      child.stderr?.on('data', chunk => stderr.push(chunk.toString()));
      child.on('error', err => reject(err));
      child.on('close', code => {
        if (code === 0) {
          resolve();
          return;
        }
        reject(
          new Error(
            trimLogs(
              `benchmark_backends failed (code ${code}).\n${stderr.join('') || stdout.join('') || 'No logs.'}`
            )
          )
        );
      });
    });
    const elapsedMs = Date.now() - startedAt;

    const stdoutText = stdout.join('');
    const lines = stdoutText
      .split(/\r?\n/g)
      .map(line => line.trim())
      .filter(Boolean);
    let parsed: any = null;
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        parsed = JSON.parse(lines[i]);
        break;
      } catch {
        continue;
      }
    }
    if (!parsed || typeof parsed !== 'object') {
      return this.createErrorResult('benchmark_backends did not produce JSON output', {
        stdout: trimLogs(stdoutText),
        stderr: trimLogs(stderr.join('')),
      });
    }

    return this.createSuccessResult({
      success: true,
      action: 'benchmark_backends',
      model,
      details: {
        ...parsed,
        elapsed_ms: elapsedMs,
      },
    });
  }

  private getAudioModelsRoot(): string {
    return path.join(PathManager.getUserDataPath(), 'audio-models');
  }

  private getAudioOutputsRoot(): string {
    return path.join(PathManager.getUserDataPath(), 'audio-outputs');
  }

  private getModelDir(model: string): string {
    return path.join(this.getAudioModelsRoot(), sanitizeSegment(model));
  }

  private getModelStatePath(model: string): string {
    return path.join(this.getModelDir(model), MODEL_STATE_FILE);
  }

  private readModelState(model: string): AudioModelState | null {
    const statePath = this.getModelStatePath(model);
    if (!fs.existsSync(statePath)) {
      return null;
    }
    try {
      const raw = fs.readFileSync(statePath, 'utf8');
      return JSON.parse(raw) as AudioModelState;
    } catch {
      return null;
    }
  }

  private writeModelState(model: string, state: AudioModelState): void {
    const modelDir = this.getModelDir(model);
    fs.mkdirSync(modelDir, { recursive: true });
    fs.writeFileSync(this.getModelStatePath(model), JSON.stringify(state, null, 2), 'utf8');
  }

  private getBundledRuntimeRootCandidates(): string[] {
    const appPath = PathManager.getAppInstallationPath();
    return [
      path.join(appPath, 'audio-runtime'),
      path.join(appPath, 'resources', 'audio-runtime'),
      path.join(appPath, 'app.asar.unpacked', 'audio-runtime'),
      path.resolve(process.cwd(), 'packages', 'desktop-app', 'resources', 'audio-runtime'),
    ];
  }

  private readBundledManifest(): { root: string; manifest: BundledAudioManifest } | null {
    for (const root of this.getBundledRuntimeRootCandidates()) {
      const manifestPath = path.join(root, 'manifest.json');
      if (!fs.existsSync(manifestPath)) {
        continue;
      }
      try {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as BundledAudioManifest;
        return { root, manifest };
      } catch {
        continue;
      }
    }
    return null;
  }

  private resolveBundledArchive(model: string): {
    archivePath: string;
    runtimeVersion?: string;
    runtimeDir?: string;
    checkpointDir?: string;
    pythonPath?: string;
  } | null {
    const manifestRecord = this.readBundledManifest();
    if (manifestRecord?.manifest?.models && manifestRecord.manifest.models.length > 0) {
      const entry = manifestRecord.manifest.models.find(item => item.model === model);
      if (entry) {
        return {
          archivePath: path.join(manifestRecord.root, entry.archive),
          runtimeVersion: entry.runtimeVersion,
          runtimeDir: entry.runtimeDir,
          checkpointDir: entry.checkpointDir,
          pythonPath: entry.pythonPath,
        };
      }
    }

    for (const root of this.getBundledRuntimeRootCandidates()) {
      const fallbackArchive = path.join(root, DEFAULT_BUNDLE_ARCHIVE);
      if (fs.existsSync(fallbackArchive)) {
        return {
          archivePath: fallbackArchive,
          runtimeVersion: 'ace-step-main-ref-legacy-edit',
          runtimeDir: DEFAULT_RUNTIME_DIR,
        };
      }
    }
    return null;
  }

  private getAppVersion(): string | null {
    const envVersion =
      process.env.AGLIT_RUNTIME_ASSET_VERSION ||
      process.env.AGLIT_APP_VERSION ||
      process.env.npm_package_version;
    if (envVersion && String(envVersion).trim()) {
      return String(envVersion).trim();
    }

    const appPath = PathManager.getAppInstallationPath();
    const candidates = [
      path.join(appPath, 'app.asar', 'package.json'),
      path.join(appPath, 'package.json'),
      path.join(appPath, '..', 'package.json'),
    ];
    for (const candidate of candidates) {
      try {
        if (!fs.existsSync(candidate)) {
          continue;
        }
        const raw = fs.readFileSync(candidate, 'utf8');
        const parsed = JSON.parse(raw) as { version?: unknown };
        if (parsed.version && String(parsed.version).trim()) {
          return String(parsed.version).trim();
        }
      } catch {
        continue;
      }
    }
    return null;
  }

  private resolveReleaseRepo(): string {
    const platformOverride =
      (process.platform === 'darwin' && process.env.AGLIT_RELEASE_REPO_MAC) ||
      (process.platform === 'win32' && process.env.AGLIT_RELEASE_REPO_WIN) ||
      (process.platform === 'linux' && process.env.AGLIT_RELEASE_REPO_LINUX);
    const override = platformOverride || process.env.AGLIT_RELEASE_REPO;
    if (override && String(override).trim()) {
      return String(override).trim();
    }
    if (process.platform === 'darwin') {
      return 'Aglit-AI/desktop-app-release-mac';
    }
    if (process.platform === 'win32') {
      return 'Aglit-AI/desktop-app-release-win';
    }
    if (process.platform === 'linux') {
      return 'Aglit-AI/desktop-app-release-linux';
    }
    return 'Aglit-AI/desktop-app-release';
  }

  private async fetchJson(url: string, depth = 0): Promise<Record<string, unknown> | null> {
    if (depth > MAX_GITHUB_REDIRECTS) {
      return null;
    }
    return await new Promise(resolve => {
      const parsed = new URL(url);
      const client = parsed.protocol === 'http:' ? http : https;
      const req = client.get(
        url,
        {
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': 'AglitAI-MusicTool',
            ...(process.env.GITHUB_TOKEN
              ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` }
              : {}),
          },
        },
        res => {
          const status = res.statusCode ?? 0;
          if (status >= 300 && status < 400 && res.headers.location) {
            res.resume();
            const next = new URL(res.headers.location, url).toString();
            void this.fetchJson(next, depth + 1).then(resolve);
            return;
          }
          if (status < 200 || status >= 300) {
            res.resume();
            resolve(null);
            return;
          }
          const chunks: Buffer[] = [];
          res.on('data', chunk => chunks.push(Buffer.from(chunk)));
          res.on('end', () => {
            try {
              const parsedJson = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<
                string,
                unknown
              >;
              resolve(parsedJson);
            } catch {
              resolve(null);
            }
          });
        }
      );
      req.on('error', () => resolve(null));
    });
  }

  private resolveReleaseAssetCandidates(model: string): string[] {
    const explicit = String(process.env.AGLIT_MUSIC_RUNTIME_ASSET || '').trim();
    const candidates = [
      explicit,
      `${model}.tar.gz`,
      `${model}.tgz`,
      `${model}-${process.platform}-${process.arch}.tar.gz`,
      `${DEFAULT_MODEL}-${process.platform}-${process.arch}.tar.gz`,
      DEFAULT_BUNDLE_ARCHIVE,
    ].filter(Boolean);
    return Array.from(new Set(candidates.map(item => item.toLowerCase())));
  }

  private async resolveGithubReleaseArchive(model: string): Promise<{
    downloadUrl: string;
    runtimeVersion?: string;
    assetName?: string;
  } | null> {
    const directUrl = String(process.env.AGLIT_MUSIC_RUNTIME_URL || '').trim();
    if (directUrl) {
      return {
        downloadUrl: directUrl,
        runtimeVersion: 'env:url',
        assetName: path.basename(directUrl),
      };
    }

    const repo = this.resolveReleaseRepo();
    const appVersion = this.getAppVersion();
    const endpoints = [
      ...(appVersion ? [`https://api.github.com/repos/${repo}/releases/tags/v${appVersion}`] : []),
      `https://api.github.com/repos/${repo}/releases/latest`,
    ];
    const nameCandidates = this.resolveReleaseAssetCandidates(model);

    for (const endpoint of endpoints) {
      const release = await this.fetchJson(endpoint);
      if (!release) {
        continue;
      }
      const assets = Array.isArray(release.assets)
        ? (release.assets as Array<Record<string, unknown>>)
        : [];
      if (assets.length === 0) {
        continue;
      }
      let match = assets.find(asset => {
        const name = String(asset.name || '').toLowerCase();
        return nameCandidates.includes(name);
      });
      if (!match) {
        match = assets.find(asset => {
          const name = String(asset.name || '').toLowerCase();
          return (
            (name.includes(model.toLowerCase()) || name.includes('ace-step')) &&
            (name.endsWith('.tar.gz') || name.endsWith('.tgz'))
          );
        });
      }
      if (!match) {
        continue;
      }
      const downloadUrl = String(match.browser_download_url || '').trim();
      if (!downloadUrl) {
        continue;
      }
      const tagName = String(release.tag_name || '').trim();
      return {
        downloadUrl,
        runtimeVersion: tagName ? `github:${repo}:${tagName}` : `github:${repo}:latest`,
        assetName: String(match.name || '').trim(),
      };
    }
    return null;
  }

  private resolveHardcodedFallbackArchive(model: string): {
    downloadUrl: string;
    runtimeVersion?: string;
    assetName?: string;
  } | null {
    if (model !== DEFAULT_MODEL) {
      return null;
    }

    if (process.platform === 'win32') {
      return {
        downloadUrl: ACE_STEP_OG_PORTABLE_URL,
        runtimeVersion: 'ace-step-og-portable',
        assetName: path.basename(ACE_STEP_OG_PORTABLE_URL),
      };
    }

    return {
      downloadUrl: ACE_STEP_OG_SOURCE_URL,
      runtimeVersion: 'ace-step-og-source',
      assetName: path.basename(ACE_STEP_OG_SOURCE_URL),
    };
  }

  private resolveArchiveFileName(downloadUrl: string, assetName?: string): string {
    const fromAsset = String(assetName || '').trim();
    if (fromAsset) {
      return sanitizeSegment(fromAsset);
    }
    try {
      const parsed = new URL(downloadUrl);
      const fromPath = path.basename(parsed.pathname || '').trim();
      if (fromPath) {
        return sanitizeSegment(fromPath);
      }
    } catch {
      // ignore and fall back below
    }
    return 'runtime.tar.gz';
  }

  private getLocalRuntimeCandidates(model: string, explicitRuntimePath?: string): string[] {
    const home = os.homedir();
    const normalizedModel = sanitizeSegment(model).replace(/[-_]+/g, '').toLowerCase();
    const explicit = explicitRuntimePath ? explicitRuntimePath.trim() : '';
    const envRuntime = String(process.env.AGLIT_MUSIC_LOCAL_RUNTIME_PATH || '').trim();
    const candidates = [
      explicit,
      envRuntime,
      path.join(home, 'Downloads', 'ACE-Step-main-ref'),
      path.join(home, 'Downloads', 'ACE-Step-1.5'),
      path.join(home, 'Downloads', 'ACE-Step'),
      path.join(home, 'Downloads', model),
      path.join(home, 'Downloads', sanitizeSegment(model)),
      path.join(home, 'Downloads', normalizedModel),
    ]
      .map(item => item.trim())
      .filter(Boolean);
    return Array.from(new Set(candidates));
  }

  private listModels(args: Record<string, any>): CallToolResult {
    const includeBundled = args.include_bundled !== false;
    const includeInstalled = args.include_installed !== false;
    const store = getAudioJobStore();
    const models: Array<Record<string, unknown>> = [];
    const seen = new Set<string>();

    if (includeBundled) {
      const bundled = this.readBundledManifest();
      if (bundled?.manifest?.models && bundled.manifest.models.length > 0) {
        for (const entry of bundled.manifest.models) {
          const id = String(entry.model || '').trim();
          if (!id || seen.has(id)) {
            continue;
          }
          seen.add(id);
          const installedState = this.readModelState(id);
          const installState = store.installJobs.get(id);
          models.push({
            model: id,
            bundled: true,
            installed: Boolean(installedState),
            runtime_version: entry.runtimeVersion,
            source: installedState?.source || 'bundled',
            install_path: installedState ? this.getModelDir(id) : undefined,
            install_status:
              installState?.status || (installedState ? 'completed' : 'not_installed'),
            install_error: installState?.error,
          });
        }
      } else {
        const fallback = this.resolveBundledArchive(DEFAULT_MODEL);
        if (fallback && !seen.has(DEFAULT_MODEL)) {
          seen.add(DEFAULT_MODEL);
          const installedState = this.readModelState(DEFAULT_MODEL);
          const installState = store.installJobs.get(DEFAULT_MODEL);
          models.push({
            model: DEFAULT_MODEL,
            bundled: true,
            installed: Boolean(installedState),
            runtime_version: fallback.runtimeVersion,
            source: installedState?.source || 'bundled',
            install_path: installedState ? this.getModelDir(DEFAULT_MODEL) : undefined,
            install_status:
              installState?.status || (installedState ? 'completed' : 'not_installed'),
            install_error: installState?.error,
          });
        }
      }
    }

    if (includeInstalled) {
      const root = this.getAudioModelsRoot();
      if (fs.existsSync(root)) {
        for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
          if (!entry.isDirectory()) {
            continue;
          }
          const statePath = path.join(root, entry.name, MODEL_STATE_FILE);
          if (!fs.existsSync(statePath)) {
            continue;
          }
          try {
            const state = JSON.parse(fs.readFileSync(statePath, 'utf8')) as AudioModelState;
            if (!state.model || seen.has(state.model)) {
              continue;
            }
            seen.add(state.model);
            const installState = store.installJobs.get(state.model);
            models.push({
              model: state.model,
              bundled: false,
              installed: true,
              source: state.source,
              runtime_version: state.runtimeVersion,
              install_path: path.join(root, entry.name),
              install_status: installState?.status || 'completed',
              install_error: installState?.error,
            });
          } catch {
            continue;
          }
        }
      }
    }

    return this.createSuccessResult({
      success: true,
      action: 'list_models',
      models: models.sort((a, b) => String(a.model).localeCompare(String(b.model))),
    });
  }

  private extractArchive(archivePath: string, targetDir: string): void {
    fs.mkdirSync(targetDir, { recursive: true });
    const lowerName = archivePath.toLowerCase();
    const commands: Array<{ bin: string; args: string[] }> = [];

    if (lowerName.endsWith('.7z')) {
      commands.push({ bin: '7z', args: ['x', '-y', `-o${targetDir}`, archivePath] });
      commands.push({ bin: 'tar', args: ['-xf', archivePath, '-C', targetDir] });
    } else if (lowerName.endsWith('.tar.gz') || lowerName.endsWith('.tgz')) {
      commands.push({ bin: 'tar', args: ['-xzf', archivePath, '-C', targetDir] });
    } else {
      commands.push({ bin: 'tar', args: ['-xf', archivePath, '-C', targetDir] });
    }

    let lastError = '';
    for (const cmd of commands) {
      const result = spawnSync(cmd.bin, cmd.args, {
        encoding: 'utf8',
        timeout: 30 * 60 * 1000,
      });
      if (result.status === 0) {
        return;
      }
      lastError = (result.stderr || result.stdout || '').trim();
    }

    throw new Error(lastError || `Failed to extract archive: ${archivePath}`);
  }

  private extractNestedArchiveIfPresent(extractRoot: string): string {
    if (!fs.existsSync(extractRoot)) {
      return extractRoot;
    }
    const entries = fs.readdirSync(extractRoot, { withFileTypes: true });
    const dirs = entries.filter(entry => entry.isDirectory());
    const files = entries.filter(entry => entry.isFile());
    if (dirs.length > 0 || files.length !== 1) {
      return extractRoot;
    }

    const nestedArchive = files[0].name;
    const nestedLower = nestedArchive.toLowerCase();
    const isArchive =
      nestedLower.endsWith('.7z') ||
      nestedLower.endsWith('.tar.gz') ||
      nestedLower.endsWith('.tgz') ||
      nestedLower.endsWith('.tar');
    if (!isArchive) {
      return extractRoot;
    }

    const nestedPath = path.join(extractRoot, nestedArchive);
    const nestedRoot = path.join(extractRoot, '__nested');
    this.extractArchive(nestedPath, nestedRoot);
    return nestedRoot;
  }

  private resolveRuntimeAndCheckpoint(
    extractedRoot: string,
    runtimeDirHint?: string,
    checkpointDirHint?: string
  ): { runtimePath: string; checkpointPath: string } {
    const directRuntime = runtimeDirHint ? path.join(extractedRoot, runtimeDirHint) : extractedRoot;
    let runtimePath = fs.existsSync(directRuntime) ? directRuntime : extractedRoot;
    if (runtimePath === extractedRoot) {
      const entries = fs.existsSync(extractedRoot)
        ? fs.readdirSync(extractedRoot, { withFileTypes: true })
        : [];
      const subdirs = entries.filter(entry => entry.isDirectory());
      const files = entries.filter(entry => entry.isFile());
      if (subdirs.length === 1 && files.length === 0) {
        runtimePath = path.join(extractedRoot, subdirs[0].name);
      }
    }
    const checkpointPath = checkpointDirHint
      ? path.join(runtimePath, checkpointDirHint)
      : path.join(runtimePath, 'checkpoints');
    return { runtimePath, checkpointPath };
  }

  private isAceStepCheckpointRoot(checkpointPath: string): boolean {
    const required = ['music_dcae_f8c8', 'music_vocoder', 'ace_step_transformer', 'umt5-base'];
    return required.every(dir => fs.existsSync(path.join(checkpointPath, dir)));
  }

  private resolveAceStepCheckpointRoot(checkpointPath: string): string {
    // ACE-Step's pipeline expects the checkpoint dir to contain model subfolders directly.
    // If `checkpointPath` is a HuggingFace Hub cache root (models--*/snapshots/*), the pipeline
    // will attempt a (possibly huge) download. Prefer a local snapshot directory when present.
    try {
      if (this.isAceStepCheckpointRoot(checkpointPath)) {
        return checkpointPath;
      }

      const candidates: string[] = [];

      // Most common: checkpoints/models--ACE-Step--ACE-Step-v1-3.5B/snapshots/<hash>/
      const directSnapshots = path.join(
        checkpointPath,
        'models--ACE-Step--ACE-Step-v1-3.5B',
        'snapshots'
      );
      if (fs.existsSync(directSnapshots)) {
        for (const entry of fs.readdirSync(directSnapshots, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          candidates.push(path.join(directSnapshots, entry.name));
        }
      }

      // Generic fallback: any models--*/snapshots/<hash> under this checkpoint dir.
      for (const entry of fs.existsSync(checkpointPath)
        ? fs.readdirSync(checkpointPath, { withFileTypes: true })
        : []) {
        if (!entry.isDirectory()) continue;
        if (!entry.name.startsWith('models--')) continue;
        const snapshotsDir = path.join(checkpointPath, entry.name, 'snapshots');
        if (!fs.existsSync(snapshotsDir)) continue;
        for (const snap of fs.readdirSync(snapshotsDir, { withFileTypes: true })) {
          if (!snap.isDirectory()) continue;
          candidates.push(path.join(snapshotsDir, snap.name));
        }
      }

      // Prefer the newest snapshot that looks complete.
      const usable = candidates
        .filter(p => this.isAceStepCheckpointRoot(p))
        .map(p => ({ path: p, mtimeMs: fs.statSync(p).mtimeMs }))
        .sort((a, b) => b.mtimeMs - a.mtimeMs);

      if (usable.length > 0) {
        return usable[0].path;
      }
    } catch {
      // Ignore and fall back to original.
    }
    return checkpointPath;
  }

  private getBundledPythonExecutable(): string | null {
    const pythonHome = PathManager.getBundledPythonHomePath();
    if (!pythonHome) return null;
    const exe =
      process.platform === 'win32'
        ? path.join(pythonHome, 'python.exe')
        : path.join(pythonHome, 'bin', 'python3.11');
    return fs.existsSync(exe) ? exe : null;
  }

  private resolvePythonBinary(runtimePath: string, explicitPythonPath?: string): string {
    const candidates = this.resolvePythonBinaryCandidates(runtimePath, explicitPythonPath);
    if (candidates.length > 0) {
      return candidates[0];
    }

    throw new Error(
      'No usable base Python found for p1_music. Provide install.python_path, or ensure bundled Python is present.'
    );
  }

  private resolvePythonBinaryCandidates(
    runtimePath: string,
    explicitPythonPath?: string
  ): string[] {
    // IMPORTANT: do not fall back to unrelated tool venvs (e.g. whisper) or to system python.
    // p1_music must use a predictable base interpreter to create a runtime-local venv.
    const candidates: string[] = [];
    const seen = new Set<string>();

    const addCandidate = (candidate?: string): void => {
      if (!candidate) return;
      const normalized =
        process.platform === 'win32' ? path.normalize(candidate).toLowerCase() : candidate;
      if (seen.has(normalized)) return;
      seen.add(normalized);
      candidates.push(candidate);
    };

    if (explicitPythonPath) {
      addCandidate(explicitPythonPath);
    }

    const bundledPython = this.getBundledPythonExecutable();
    if (bundledPython) {
      addCandidate(bundledPython);
    }

    if (process.platform === 'win32') {
      addCandidate(path.join(runtimePath, 'python_embeded', 'python.exe'));
    } else {
      addCandidate(path.join(runtimePath, 'python_embeded', 'python', 'bin', 'python3.11'));
    }

    const usable: string[] = [];
    for (const candidate of candidates) {
      if (!candidate) continue;
      if (!fs.existsSync(candidate)) continue;
      const probe = this.probePythonBinaryAuto(candidate, ['-c', 'import encodings, sys']);
      if (probe.ok) {
        usable.push(candidate);
      }
    }

    return usable;
  }

  private getRuntimeVenvPython(runtimePath: string): string {
    const venvDir = path.join(runtimePath, '.venv');
    return process.platform === 'win32'
      ? path.join(venvDir, 'Scripts', 'python.exe')
      : path.join(venvDir, 'bin', 'python3');
  }

  private probePythonBinary(
    pythonPath: string,
    args: string[],
    env: NodeJS.ProcessEnv
  ): PythonProbeResult {
    try {
      const probe = spawnSync(pythonPath, args, {
        encoding: 'utf8',
        timeout: 15000,
        env,
        shell: process.platform === 'win32' && (pythonPath === 'python' || pythonPath === 'py'),
      });
      if (probe.status === 0) {
        return { ok: true };
      }
      const errText = (probe.stderr || probe.stdout || '').trim();
      return { ok: false, error: errText || `python exited with code ${probe.status}` };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  private probePythonBinaryAuto(pythonPath: string, args: string[]): PythonProbeResult {
    const noHome = this.probePythonBinary(pythonPath, args, this.getPythonEnv('no_home'));
    if (noHome.ok) return { ok: true, mode: 'no_home' };
    const withHome = this.probePythonBinary(pythonPath, args, this.getPythonEnv('with_home'));
    if (withHome.ok) return { ok: true, mode: 'with_home' };
    return { ok: false, error: withHome.error || noHome.error };
  }

  private resolvePythonEnvMode(pythonPath: string): 'with_home' | 'no_home' {
    // `ModuleNotFoundError: No module named 'encodings'` is often caused by a mismatched PYTHONHOME.
    // Detect whether the interpreter needs PYTHONHOME (bundled python-build-standalone) or not
    // (normal system/venv python), and spawn with the matching env consistently.
    const probe = this.probePythonBinaryAuto(pythonPath, ['-c', 'import encodings, sys']);
    if (probe.ok) {
      return probe.mode === 'with_home' ? 'with_home' : 'no_home';
    }
    // Default to no_home; callers will surface the underlying probe error.
    return 'no_home';
  }

  private resolvePythonExecEnv(pythonPath: string): NodeJS.ProcessEnv {
    const mode = this.resolvePythonEnvMode(pythonPath);
    const env = this.getPythonEnv(mode);

    // Keep heavyweight model caches under userData by default to avoid silently
    // filling up ~/.cache across multiple tools.
    // Respect explicit user overrides if they set HF_* already.
    try {
      const hfRoot = path.join(PathManager.getUserDataPath(), 'hf-cache');
      fs.mkdirSync(hfRoot, { recursive: true });
      env.HF_HOME = env.HF_HOME || hfRoot;
      env.XDG_CACHE_HOME = env.XDG_CACHE_HOME || hfRoot;
      env.HUGGINGFACE_HUB_CACHE = env.HUGGINGFACE_HUB_CACHE || path.join(hfRoot, 'hub');
      env.TRANSFORMERS_CACHE = env.TRANSFORMERS_CACHE || path.join(hfRoot, 'transformers');
    } catch {
      // best-effort
    }

    return env;
  }

  private async ensureRuntimeVenvPython(
    runtimePath: string,
    explicitPythonPath?: string
  ): Promise<string> {
    const venvPython = this.getRuntimeVenvPython(runtimePath);

    // If the venv python exists and can import encodings, it's usable.
    if (fs.existsSync(venvPython)) {
      const probe = this.probePythonBinaryAuto(venvPython, ['-c', 'import encodings, sys']);
      if (probe.ok) {
        return venvPython;
      }
    }

    const baseCandidates: string[] = [];
    const seen = new Set<string>();
    const addCandidate = (candidate?: string): void => {
      if (!candidate) return;
      const normalized =
        process.platform === 'win32' ? path.normalize(candidate).toLowerCase() : candidate;
      if (seen.has(normalized)) return;
      seen.add(normalized);
      baseCandidates.push(candidate);
    };

    if (explicitPythonPath && fs.existsSync(explicitPythonPath)) {
      addCandidate(explicitPythonPath);
    }
    for (const candidate of this.resolvePythonBinaryCandidates(runtimePath, undefined)) {
      addCandidate(candidate);
    }
    if (baseCandidates.length === 0) {
      // Preserve current behavior/error text when no candidate is usable.
      this.resolvePythonBinary(runtimePath, explicitPythonPath);
    }

    const attemptErrors: string[] = [];
    const venvDir = path.join(runtimePath, '.venv');
    for (const basePython of baseCandidates) {
      const venvProbe = this.probePythonBinaryAuto(basePython, ['-c', 'import encodings, venv']);
      if (!venvProbe.ok) {
        attemptErrors.push(
          `${basePython}: interpreter cannot create venv (${venvProbe.error || 'unknown error'})`
        );
        continue;
      }

      try {
        if (fs.existsSync(venvDir)) {
          fs.rmSync(venvDir, { recursive: true, force: true });
        }
      } catch {
        // Ignore; venv creation will fail loudly if we can't remove it.
      }

      // In dev, bundled Python can live under a temp "runtime emulation" directory. If a venv
      // is created with symlinks to that ephemeral interpreter, the venv will break after restart.
      // Prefer copying the interpreter when the base Python path looks transient.
      const shouldCopyInterpreter =
        process.platform !== 'win32' &&
        (basePython.startsWith(os.tmpdir()) ||
          basePython.includes(`${path.sep}var${path.sep}folders${path.sep}`) ||
          basePython.toLowerCase().includes('runtime-emulation'));

      const venvArgs = ['-m', 'venv', ...(shouldCopyInterpreter ? ['--copies'] : []), venvDir];
      const baseEnvMode = this.resolvePythonEnvMode(basePython);
      const create = spawnSync(basePython, venvArgs, {
        encoding: 'utf8',
        timeout: 5 * 60 * 1000,
        cwd: runtimePath,
        env: this.getPythonEnv(baseEnvMode),
        shell: process.platform === 'win32' && (basePython === 'python' || basePython === 'py'),
      });
      if (create.status !== 0) {
        const errText = (create.stderr || create.stdout || '').trim();
        attemptErrors.push(
          `${basePython}: ${errText || `Failed to create venv (exit ${create.status})`}`
        );
        continue;
      }

      if (!fs.existsSync(venvPython)) {
        attemptErrors.push(`${basePython}: Venv python not found after creation: ${venvPython}`);
        continue;
      }

      const probe = this.probePythonBinaryAuto(venvPython, ['-c', 'import encodings, sys']);
      if (!probe.ok) {
        attemptErrors.push(`${basePython}: Venv python probe failed: ${probe.error}`);
        continue;
      }

      return venvPython;
    }

    throw new Error(
      `Failed to create runtime venv for p1_music. Tried: ${attemptErrors.join(' | ') || 'none'}`
    );
  }

  private getPythonEnv(mode: 'with_home' | 'no_home' = 'no_home'): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.PYTHONPATH;

    env.PYTHONUNBUFFERED = '1';
    env.PYTHONIOENCODING = 'utf-8';
    if (process.platform === 'win32') {
      env.PYTHONUTF8 = '1';
    }

    if (mode === 'with_home') {
      const pythonHome = PathManager.getBundledPythonHomePath();
      if (pythonHome) {
        env.PYTHONHOME = pythonHome;
      }
    } else {
      delete env.PYTHONHOME;
    }

    // Make pip a bit more reliable in embedded/bundled environments.
    env.PIP_DISABLE_PIP_VERSION_CHECK = '1';
    env.PIP_NO_CACHE_DIR = '1';
    env.PIP_DEFAULT_TIMEOUT = env.PIP_DEFAULT_TIMEOUT || '120';
    env.PIP_CACHE_DIR = env.PIP_CACHE_DIR || path.join(os.tmpdir(), 'aglit-pip-cache');

    return env;
  }

  private sha256String(text: string): string {
    return createHash('sha256').update(text).digest('hex');
  }

  private getRequirementsMarkerPath(runtimePath: string): string {
    return path.join(path.join(runtimePath, '.venv'), REQUIREMENTS_MARKER_FILE);
  }

  private async installRequirementsIfNeeded(
    runtimePath: string,
    pythonPath: string
  ): Promise<void> {
    const requirementsPath = path.join(runtimePath, 'requirements.txt');
    if (!fs.existsSync(requirementsPath)) {
      return;
    }

    const requirementsText = fs.readFileSync(requirementsPath, 'utf8');
    const requirementsHash = this.sha256String(requirementsText);
    const markerPath = this.getRequirementsMarkerPath(runtimePath);

    try {
      if (fs.existsSync(markerPath)) {
        const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8')) as {
          requirementsHash?: string;
        };
        if (marker.requirementsHash && marker.requirementsHash === requirementsHash) {
          return;
        }
      }
    } catch {
      // Ignore marker parse errors; we will reinstall and rewrite it.
    }

    const pythonEnv = this.resolvePythonExecEnv(pythonPath);
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        pythonPath,
        ['-m', 'pip', 'install', '--index-url', 'https://pypi.org/simple', '-r', requirementsPath],
        {
          cwd: runtimePath,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: pythonEnv,
          shell: process.platform === 'win32' && (pythonPath === 'python' || pythonPath === 'py'),
        }
      );
      let stderr = '';
      let stdout = '';
      child.stderr?.on('data', chunk => {
        stderr = appendTail(stderr, chunk.toString(), MAX_PIP_OUTPUT_CHARS);
      });
      child.stdout?.on('data', chunk => {
        stdout = appendTail(stdout, chunk.toString(), MAX_PIP_OUTPUT_CHARS);
      });
      child.on('close', code => {
        if (code === 0) {
          resolve();
          return;
        }
        reject(new Error(trimLogs(stderr || stdout || 'pip install failed')));
      });
      child.on('error', err => reject(err));
    });

    fs.writeFileSync(
      markerPath,
      JSON.stringify(
        {
          requirementsHash,
          installedAt: new Date().toISOString(),
          requirementsPath,
        },
        null,
        2
      ),
      'utf8'
    );
  }

  private async ensurePythonImports(
    pythonPath: string,
    requirements: Array<{ pip: string; importStmt: string }>
  ): Promise<void> {
    for (const req of requirements) {
      const probe = this.probePythonBinaryAuto(pythonPath, ['-c', req.importStmt]);
      if (probe.ok) continue;

      if (req.pip === 'mlx' && process.platform === 'darwin') {
        await this.installMlxOffline(pythonPath);
        const post = this.probePythonBinaryAuto(pythonPath, ['-c', req.importStmt]);
        if (post.ok) {
          continue;
        }
      }

      const pythonEnv = this.resolvePythonExecEnv(pythonPath);
      await new Promise<void>((resolve, reject) => {
        const child = spawn(
          pythonPath,
          ['-m', 'pip', 'install', '--index-url', 'https://pypi.org/simple', req.pip],
          {
            cwd: process.cwd(),
            stdio: ['ignore', 'pipe', 'pipe'],
            env: pythonEnv,
            shell: process.platform === 'win32' && (pythonPath === 'python' || pythonPath === 'py'),
          }
        );
        let stderr = '';
        let stdout = '';
        child.stderr?.on('data', chunk => {
          stderr = appendTail(stderr, chunk.toString(), MAX_PIP_OUTPUT_CHARS);
        });
        child.stdout?.on('data', chunk => {
          stdout = appendTail(stdout, chunk.toString(), MAX_PIP_OUTPUT_CHARS);
        });
        child.on('close', code => {
          if (code === 0) {
            resolve();
            return;
          }
          reject(new Error(trimLogs(stderr || stdout || `pip install failed: ${req.pip}`)));
        });
        child.on('error', err => reject(err));
      });
    }
  }

  private fetchJsonWithCurl(url: string): any {
    const result = spawnSync('curl', ['-sL', url], {
      encoding: 'utf8',
      timeout: 60_000,
    });
    if (result.status !== 0) {
      throw new Error((result.stderr || result.stdout || '').trim() || `curl failed: ${url}`);
    }
    const text = (result.stdout || '').trim();
    if (!text) {
      throw new Error(`curl returned empty response: ${url}`);
    }
    return JSON.parse(text);
  }

  private downloadWithCurl(url: string, outPath: string): void {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const tmpPath = `${outPath}.download`;
    const result = spawnSync('curl', ['-fL', url, '-o', tmpPath], {
      encoding: 'utf8',
      timeout: 15 * 60_000,
    });
    if (result.status !== 0) {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // ignore
      }
      throw new Error(
        (result.stderr || result.stdout || '').trim() || `curl download failed: ${url}`
      );
    }
    fs.renameSync(tmpPath, outPath);
  }

  private getPythonAbiTag(pythonPath: string): string {
    const pythonEnv = this.resolvePythonExecEnv(pythonPath);
    const probe = spawnSync(
      pythonPath,
      ['-c', 'import sys; print(f"cp{sys.version_info.major}{sys.version_info.minor}")'],
      { encoding: 'utf8', timeout: 15_000, env: pythonEnv }
    );
    if (probe.status !== 0) {
      throw new Error(
        (probe.stderr || probe.stdout || '').trim() || 'Failed to determine python ABI tag'
      );
    }
    return String(probe.stdout || '').trim();
  }

  private async installMlxOffline(pythonPath: string): Promise<void> {
    // Offline-ish MLX install:
    // - Fetch PyPI JSON with curl (works even when python/node DNS resolution is restricted).
    // - Download a matching macOS arm64 wheel.
    // - pip install --no-deps from local wheel (avoid pip network).
    const already = this.probePythonBinaryAuto(pythonPath, ['-c', 'import mlx.core as mx']);
    if (already.ok) return;

    const abi = this.getPythonAbiTag(pythonPath); // e.g. cp311
    const arch = process.arch; // arm64/x64
    const wantArchToken = arch === 'arm64' ? 'arm64' : 'x86_64';

    const info = this.fetchJsonWithCurl('https://pypi.org/pypi/mlx/json');
    const version = String(info?.info?.version || '').trim();
    if (!version) {
      throw new Error('Unable to resolve mlx version from PyPI JSON');
    }
    const releases = info?.releases?.[version];
    if (!Array.isArray(releases)) {
      throw new Error(`mlx release list missing for version ${version}`);
    }

    const candidates = releases
      .map((r: any) => ({ filename: String(r?.filename || ''), url: String(r?.url || '') }))
      .filter(r => r.filename.endsWith('.whl') && r.url);

    // Prefer the most compatible wheel tag.
    const preferred = candidates.find(
      r =>
        r.filename.includes(abi) &&
        r.filename.includes('macosx_14_0') &&
        r.filename.includes(wantArchToken)
    );
    const fallback = candidates.find(
      r =>
        r.filename.includes(abi) &&
        r.filename.includes('macosx') &&
        r.filename.includes(wantArchToken)
    );
    const picked = preferred || fallback;
    if (!picked) {
      throw new Error(
        `No mlx wheel found for ${abi} macos ${wantArchToken}. Available wheels: ${candidates
          .slice(0, 10)
          .map(r => r.filename)
          .join(', ')}`
      );
    }

    const wheelDir = path.join(os.tmpdir(), 'aglit-mlx-wheels');
    const wheelPath = path.join(wheelDir, picked.filename);
    if (!fs.existsSync(wheelPath)) {
      this.downloadWithCurl(picked.url, wheelPath);
    }

    const pythonEnv = this.resolvePythonExecEnv(pythonPath);
    await new Promise<void>((resolve, reject) => {
      const child = spawn(pythonPath, ['-m', 'pip', 'install', '--no-deps', wheelPath], {
        cwd: wheelDir,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: pythonEnv,
      });
      let stderr = '';
      let stdout = '';
      child.stderr?.on('data', chunk => {
        stderr = appendTail(stderr, chunk.toString(), MAX_PIP_OUTPUT_CHARS);
      });
      child.stdout?.on('data', chunk => {
        stdout = appendTail(stdout, chunk.toString(), MAX_PIP_OUTPUT_CHARS);
      });
      child.on('close', code => {
        if (code === 0) {
          resolve();
          return;
        }
        reject(new Error(trimLogs(stderr || stdout || 'pip install mlx wheel failed')));
      });
      child.on('error', err => reject(err));
    });

    const post = this.probePythonBinaryAuto(pythonPath, ['-c', 'import mlx.core as mx']);
    if (!post.ok) {
      throw new Error(
        `mlx import still failing after wheel install: ${post.error || 'unknown error'}`
      );
    }
  }

  private async installModelInternal(
    model: string,
    options?: AudioInstallOptions
  ): Promise<AudioModelState> {
    const source = options?.source;
    const force = options?.force === true;
    const installDeps = options?.install_deps !== false;
    const existing = this.readModelState(model);
    if (existing && !force) {
      return existing;
    }

    const modelDir = this.getModelDir(model);
    if (force && fs.existsSync(modelDir)) {
      fs.rmSync(modelDir, { recursive: true, force: true });
    }
    fs.mkdirSync(modelDir, { recursive: true });

    let runtimePath = '';
    let checkpointPath = String(options?.checkpoint_path || '').trim();
    let pythonPath = String(options?.python_path || '').trim();
    let runtimeVersion: string | undefined;
    let sourceUsed: AudioModelState['source'] | null = null;
    const attemptErrors: string[] = [];

    type InstallAttempt =
      | {
          source: 'local_path';
          runtimePath: string;
          runtimeVersion: string;
          label: string;
        }
      | {
          source: 'url';
          downloadUrl: string;
          assetName?: string;
          runtimeDir?: string;
          runtimeVersion?: string;
          label: string;
        }
      | {
          source: 'bundled';
          archivePath: string;
          runtimeDir?: string;
          checkpointDir?: string;
          pythonPath?: string;
          runtimeVersion?: string;
          label: string;
        };

    const attempts: InstallAttempt[] = [];

    if (source === 'local_path') {
      const runtimePathArg = String(options?.runtime_path || '').trim();
      if (!runtimePathArg || !fs.existsSync(runtimePathArg)) {
        throw new Error('runtime_path is required for source=local_path');
      }
      attempts.push({
        source: 'local_path',
        runtimePath: runtimePathArg,
        runtimeVersion: 'external-local-path',
        label: `local_path:${runtimePathArg}`,
      });
    } else if (source === 'url') {
      const downloadUrl = String(options?.download_url || '').trim();
      if (!downloadUrl) {
        throw new Error('download_url is required for source=url');
      }
      attempts.push({
        source: 'url',
        downloadUrl,
        assetName: this.resolveArchiveFileName(downloadUrl),
        runtimeDir: DEFAULT_RUNTIME_DIR,
        runtimeVersion: `download:${new URL(downloadUrl).host}`,
        label: `url:${downloadUrl}`,
      });
    } else if (source === 'bundled') {
      const bundled = this.resolveBundledArchive(model);
      if (!bundled || !fs.existsSync(bundled.archivePath)) {
        throw new Error(`No bundled runtime archive found for model "${model}".`);
      }
      attempts.push({
        source: 'bundled',
        archivePath: bundled.archivePath,
        runtimeDir: bundled.runtimeDir || DEFAULT_RUNTIME_DIR,
        checkpointDir: bundled.checkpointDir,
        pythonPath: bundled.pythonPath,
        runtimeVersion: bundled.runtimeVersion,
        label: `bundled:${path.basename(bundled.archivePath)}`,
      });
    } else {
      const github = await this.resolveGithubReleaseArchive(model);
      if (github?.downloadUrl) {
        attempts.push({
          source: 'url',
          downloadUrl: github.downloadUrl,
          assetName: github.assetName,
          runtimeDir: DEFAULT_RUNTIME_DIR,
          runtimeVersion: github.runtimeVersion,
          label: `github:${github.assetName || github.downloadUrl}`,
        });
      }

      const hardcoded = this.resolveHardcodedFallbackArchive(model);
      if (hardcoded?.downloadUrl) {
        attempts.push({
          source: 'url',
          downloadUrl: hardcoded.downloadUrl,
          assetName: hardcoded.assetName,
          runtimeDir: DEFAULT_RUNTIME_DIR,
          runtimeVersion: hardcoded.runtimeVersion,
          label: `hardcoded:${hardcoded.assetName || hardcoded.downloadUrl}`,
        });
      }

      for (const candidate of this.getLocalRuntimeCandidates(model, options?.runtime_path)) {
        if (!fs.existsSync(candidate)) {
          continue;
        }
        attempts.push({
          source: 'local_path',
          runtimePath: candidate,
          runtimeVersion: 'external-local-path',
          label: `local_path:${candidate}`,
        });
      }

      const bundled = this.resolveBundledArchive(model);
      if (bundled && fs.existsSync(bundled.archivePath)) {
        attempts.push({
          source: 'bundled',
          archivePath: bundled.archivePath,
          runtimeDir: bundled.runtimeDir || DEFAULT_RUNTIME_DIR,
          checkpointDir: bundled.checkpointDir,
          pythonPath: bundled.pythonPath,
          runtimeVersion: bundled.runtimeVersion,
          label: `bundled:${path.basename(bundled.archivePath)}`,
        });
      }
    }

    if (attempts.length === 0) {
      throw new Error(
        `No runtime source available for model "${model}". ` +
          'Set AGLIT_MUSIC_RUNTIME_URL or AGLIT_MUSIC_LOCAL_RUNTIME_PATH.'
      );
    }

    for (const attempt of attempts) {
      try {
        if (attempt.source === 'local_path') {
          runtimePath = attempt.runtimePath;
          runtimeVersion = attempt.runtimeVersion;
          sourceUsed = 'local_path';
        } else if (attempt.source === 'url') {
          const archiveName = this.resolveArchiveFileName(attempt.downloadUrl, attempt.assetName);
          const archivePath = path.join(modelDir, archiveName);
          const extractRoot = path.join(modelDir, 'runtime');
          for (const oldArchive of fs.readdirSync(modelDir)) {
            if (
              oldArchive.toLowerCase().endsWith('.tar.gz') ||
              oldArchive.toLowerCase().endsWith('.tgz') ||
              oldArchive.toLowerCase().endsWith('.7z') ||
              oldArchive.toLowerCase().includes('.7z.')
            ) {
              fs.rmSync(path.join(modelDir, oldArchive), { force: true });
            }
          }
          if (fs.existsSync(extractRoot)) {
            fs.rmSync(extractRoot, { recursive: true, force: true });
          }
          await downloadFile(attempt.downloadUrl, archivePath);
          this.extractArchive(archivePath, extractRoot);
          const normalizedExtractRoot = this.extractNestedArchiveIfPresent(extractRoot);
          const resolved = this.resolveRuntimeAndCheckpoint(
            normalizedExtractRoot,
            attempt.runtimeDir,
            undefined
          );
          runtimePath = resolved.runtimePath;
          checkpointPath = checkpointPath || resolved.checkpointPath;
          runtimeVersion =
            attempt.runtimeVersion || `download:${new URL(attempt.downloadUrl).host}`;
          sourceUsed = 'url';
        } else {
          const extractRoot = path.join(modelDir, 'runtime');
          if (fs.existsSync(extractRoot)) {
            fs.rmSync(extractRoot, { recursive: true, force: true });
          }
          this.extractArchive(attempt.archivePath, extractRoot);
          const normalizedExtractRoot = this.extractNestedArchiveIfPresent(extractRoot);
          const resolved = this.resolveRuntimeAndCheckpoint(
            normalizedExtractRoot,
            attempt.runtimeDir || DEFAULT_RUNTIME_DIR,
            attempt.checkpointDir
          );
          runtimePath = resolved.runtimePath;
          checkpointPath = checkpointPath || resolved.checkpointPath;
          if (!pythonPath && attempt.pythonPath) {
            pythonPath = path.join(runtimePath, attempt.pythonPath);
          }
          runtimeVersion = attempt.runtimeVersion;
          sourceUsed = 'bundled';
        }

        if (!runtimePath || !fs.existsSync(runtimePath)) {
          throw new Error(`Runtime path missing: ${runtimePath}`);
        }
        break;
      } catch (error) {
        attemptErrors.push(
          `${attempt.label}: ${error instanceof Error ? error.message : String(error)}`
        );
        runtimePath = '';
        sourceUsed = null;
      }
    }

    if (!runtimePath || !sourceUsed) {
      throw new Error(
        `Model install failed for "${model}". Attempts: ${attemptErrors.join(' | ') || 'none'}`
      );
    }

    if (!checkpointPath) {
      checkpointPath = path.join(runtimePath, 'checkpoints');
    }

    const resolvedPython = await this.ensureRuntimeVenvPython(runtimePath, pythonPath || undefined);
    if (installDeps) {
      await this.installRequirementsIfNeeded(runtimePath, resolvedPython);
    }

    const state: AudioModelState = {
      model,
      source: sourceUsed,
      runtimePath,
      checkpointPath,
      pythonPath: resolvedPython,
      runtimeVersion,
      installedAt: new Date().toISOString(),
    };
    this.writeModelState(model, state);
    return state;
  }

  private ensureInstallQueued(model: string, options?: AudioInstallOptions): AudioInstallJob {
    const normalizedModel = String(model || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
    const store = getAudioJobStore();
    const existingState = this.readModelState(normalizedModel);
    const force = options?.force === true;

    if (existingState && !force) {
      const completed: AudioInstallJob = {
        model: normalizedModel,
        status: 'completed',
        requestedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
        details: {
          runtime_path: existingState.runtimePath,
          checkpoint_path: existingState.checkpointPath,
          python_path: existingState.pythonPath,
          runtime_version: existingState.runtimeVersion,
          reused: true,
        },
      };
      store.installJobs.set(normalizedModel, completed);
      persistAudioJobStoreSnapshot(store);
      return completed;
    }

    const current = store.installJobs.get(normalizedModel);
    if (current?.status === 'running') {
      return current;
    }
    if (current?.status === 'queued') {
      current.options = { ...(current.options || {}), ...(options || {}) };
      persistAudioJobStoreSnapshot(store);
      return current;
    }

    const queued: AudioInstallJob = {
      model: normalizedModel,
      status: 'queued',
      requestedAt: new Date().toISOString(),
      options,
    };
    store.installJobs.set(normalizedModel, queued);
    if (!store.installQueue.includes(normalizedModel)) {
      store.installQueue.push(normalizedModel);
    }
    persistAudioJobStoreSnapshot(store);
    void this.processInstallQueue();
    return queued;
  }

  private async processInstallQueue(): Promise<void> {
    const store = getAudioJobStore();
    if (store.installRunning) {
      return;
    }
    store.installRunning = true;
    try {
      while (store.installQueue.length > 0) {
        const model = store.installQueue.shift();
        if (!model) {
          continue;
        }
        const installJob = store.installJobs.get(model);
        if (!installJob || installJob.status !== 'queued') {
          continue;
        }
        installJob.status = 'running';
        installJob.startedAt = new Date().toISOString();
        installJob.error = undefined;
        persistAudioJobStoreSnapshot(store);
        try {
          const state = await this.installModelInternal(model, installJob.options);
          installJob.status = 'completed';
          installJob.completedAt = new Date().toISOString();
          installJob.details = {
            runtime_path: state.runtimePath,
            checkpoint_path: state.checkpointPath,
            python_path: state.pythonPath,
            runtime_version: state.runtimeVersion,
            source: state.source,
          };
          persistAudioJobStoreSnapshot(store);
        } catch (error) {
          installJob.status = 'failed';
          installJob.completedAt = new Date().toISOString();
          installJob.error = error instanceof Error ? error.message : String(error);
          persistAudioJobStoreSnapshot(store);
        }
      }
    } finally {
      store.installRunning = false;
      persistAudioJobStoreSnapshot(store);
    }
  }

  private async uninstallModel(args: Record<string, any>): Promise<CallToolResult> {
    const model = String(args.model || DEFAULT_MODEL);
    const modelDir = this.getModelDir(model);
    const outputsRoot = path.join(this.getAudioOutputsRoot(), sanitizeSegment(model));
    const existed = fs.existsSync(modelDir);

    // If a warm server is running against this runtime, stop it before deleting files.
    // Otherwise we can end up with a stale server holding file handles and confusing later installs.
    try {
      const store = getAudioJobStore();
      const expectedPrefix = path.join(this.getModelDir(model), 'runtime') + path.sep;
      const shouldStop = (srv: AceStepServerState | undefined): boolean => {
        if (!srv) return false;
        return (
          srv.runtimePath.startsWith(expectedPrefix) ||
          srv.runtimePath === expectedPrefix.slice(0, -1)
        );
      };
      if (shouldStop(store.aceServer)) this.stopAceServer();
      if (shouldStop(store.mlxServer)) this.stopMlxServer();
    } catch {
      // ignore best-effort cleanup
    }

    if (existed) {
      fs.rmSync(modelDir, { recursive: true, force: true });
    }
    if (args.remove_outputs === true && fs.existsSync(outputsRoot)) {
      fs.rmSync(outputsRoot, { recursive: true, force: true });
    }

    // Also clear in-memory job/install state for this model so check_status doesn't resurrect it.
    const store = getAudioJobStore();
    store.installJobs.delete(model);
    store.installQueue = store.installQueue.filter(m => m !== model);
    for (const [id, job] of store.jobs.entries()) {
      if (job.model === model) {
        store.jobs.delete(id);
      }
    }
    store.queue = store.queue.filter(id => store.jobs.has(id));
    persistAudioJobStoreSnapshot(store);

    return this.createSuccessResult({
      success: true,
      action: 'uninstall_model',
      model,
      installed: false,
      details: {
        removed_install: existed,
        removed_outputs: args.remove_outputs === true,
      },
    });
  }

  private checkStatus(args: Record<string, any>): CallToolResult {
    const modelFilter = args.model ? String(args.model) : null;
    const jobId = args.job_id ? String(args.job_id) : null;
    const includeJobs = args.include_jobs !== false;
    const includeLogs = args.include_logs === true;
    const store = getAudioJobStore();

    // Fast path: most callers poll a single job_id. Avoid scanning the entire models dir
    // (and serializing large status payloads) while a heavyweight background job is running.
    if (jobId) {
      const found = store.jobs.get(jobId);
      if (!found) {
        return this.createSuccessResult({
          success: false,
          action: 'check_status',
          status: 'not_found',
          error: `job_id not found: ${jobId}`,
        });
      }
      const srvAce = store.aceServer;
      const srvMlx = store.mlxServer;
      return this.createSuccessResult({
        success: true,
        action: 'check_status',
        model: found.model,
        job_id: found.id,
        status: found.status,
        output_path: found.outputPath,
        error: found.error,
        // Keep runner details at the top level for easy telemetry/debugging in clients.
        details: found.runnerDetails,
        ace_server: srvAce
          ? {
              pid: srvAce.pid,
              is_running: isPidRunning(srvAce.pid),
              uptime_ms: Date.now() - srvAce.startedAt,
              runtime_path: srvAce.runtimePath,
              python_path: srvAce.pythonPath,
              stderr_tail: trimLogs(srvAce.stderrTail || ''),
            }
          : null,
        mlx_server: srvMlx
          ? {
              pid: srvMlx.pid,
              is_running: isPidRunning(srvMlx.pid),
              uptime_ms: Date.now() - srvMlx.startedAt,
              runtime_path: srvMlx.runtimePath,
              python_path: srvMlx.pythonPath,
              stderr_tail: trimLogs(srvMlx.stderrTail || ''),
            }
          : null,
        ...(includeLogs ? { logs: found.logs } : {}),
      });
    }

    const modelStates: Array<Record<string, unknown>> = [];
    const modelsRoot = this.getAudioModelsRoot();
    if (fs.existsSync(modelsRoot)) {
      const dirs = fs
        .readdirSync(modelsRoot, { withFileTypes: true })
        .filter(entry => entry.isDirectory());
      for (const dir of dirs) {
        const model = dir.name;
        if (modelFilter && model !== sanitizeSegment(modelFilter) && model !== modelFilter) {
          continue;
        }
        const statePath = path.join(modelsRoot, dir.name, MODEL_STATE_FILE);
        if (!fs.existsSync(statePath)) {
          continue;
        }
        try {
          const state = JSON.parse(fs.readFileSync(statePath, 'utf8')) as AudioModelState;
          modelStates.push({
            model: state.model,
            installed: true,
            install_path: path.join(modelsRoot, dir.name),
            runtime_path: state.runtimePath,
            checkpoint_path: state.checkpointPath,
            runtime_version: state.runtimeVersion,
            installed_at: state.installedAt,
          });
        } catch {
          continue;
        }
      }
    }

    const installs = Array.from(store.installJobs.values())
      .filter(entry => !modelFilter || entry.model === modelFilter)
      .map(entry => ({
        model: entry.model,
        status: entry.status,
        requested_at: entry.requestedAt,
        started_at: entry.startedAt,
        completed_at: entry.completedAt,
        error: entry.error,
        details: entry.details,
      }));

    const jobs: Array<Record<string, unknown>> = [];
    if (includeJobs) {
      const allJobs = Array.from(store.jobs.values())
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, MAX_STATUS_JOBS);
      for (const job of allJobs) {
        if (jobId && job.id !== jobId) {
          continue;
        }
        if (modelFilter && job.model !== modelFilter) {
          continue;
        }
        jobs.push({
          job_id: job.id,
          action: job.action,
          model: job.model,
          status: job.status,
          duration_seconds: job.durationSeconds,
          config: job.config,
          created_at: job.createdAt,
          started_at: job.startedAt,
          completed_at: job.completedAt,
          output_path: job.outputPath,
          error: job.error,
          runner_details: job.runnerDetails,
          ...(includeLogs ? { logs: job.logs } : {}),
        });
      }
    }

    return this.createSuccessResult({
      success: true,
      action: 'check_status',
      details: {
        installed_models: modelStates,
        installs,
        jobs,
        queue_depth: store.queue.length,
        is_running: store.running,
        install_queue_depth: store.installQueue.length,
        is_install_running: store.installRunning,
      },
    });
  }

  private queueJob(action: AudioJobAction, args: Record<string, any>): CallToolResult {
    const model = String(args.model || DEFAULT_MODEL).trim();
    const install = this.normalizeInstallOptions(args.install);
    // `install.force` should mean "force reinstall once before this job runs", not "reinstall on every
    // queue retry". We keep `force` for the install job, but strip it from the job's own install
    // options so the job can proceed once the model is installed.
    const jobInstall =
      install?.force === true
        ? ({
            ...install,
            force: false,
          } satisfies AudioInstallOptions)
        : install;

    const prompt = String(args.prompt || '').trim();
    if (!prompt) {
      return this.createErrorResult('prompt is required');
    }

    const assets = this.normalizeAssets(args.assets);
    if (action === 'edit') {
      if (!assets.source_audio_path) {
        return this.createErrorResult('assets.source_audio_path is required for edit');
      }
      if (!fs.existsSync(assets.source_audio_path)) {
        return this.createErrorResult(
          `assets.source_audio_path does not exist: ${assets.source_audio_path}`
        );
      }
      if (assets.mask && assets.mask.end_sec <= assets.mask.start_sec) {
        return this.createErrorResult(
          'assets.mask.end_sec must be greater than assets.mask.start_sec'
        );
      }
    }

    // Safe defaults: avoid "30s @ 40 steps on CPU" which is effectively unusable and can OOM.
    // Callers can override by explicitly passing duration_seconds and config.*.
    const config = { ...this.normalizeConfig(args.config) } as Record<string, unknown>;
    const has = (key: string): boolean => Object.prototype.hasOwnProperty.call(config, key);
    const isAceLegacy = model === 'ace_step_legacy_edit';
    if (!has('device')) config.device = 'auto';
    // On macOS, CPU fallback can make p1_music unusably slow. Default to strict GPU-only so
    // failures are explicit instead of silently running on CPU for minutes.
    if (!has('strict_device') && process.platform === 'darwin') config.strict_device = true;
    // ACE-Step's published M2 Max benchmarks often use `torch_compile=true`, but in practice this
    // can be extremely slow or unstable on some macOS + PyTorch builds. Default to false so jobs
    // reliably complete; callers can opt-in per request.
    if (!has('torch_compile') && process.platform === 'darwin') config.torch_compile = false;
    // Some Torch builds have a pathological MPS SDPA implementation (minutes per step).
    // Default to "auto" so the runner/server can switch to a matmul fallback when needed.
    if (!has('mps_sdpa') && process.platform === 'darwin') config.mps_sdpa = 'auto';
    // Prefer fp16 on MPS (bf16 frequently triggers slow paths on macOS).
    if (!has('fp16') && process.platform === 'darwin') config.fp16 = true;
    if (!has('bf16') && process.platform === 'darwin') config.bf16 = false;
    // Best-effort MPS allocator tuning to reduce OS-level OOM/Jetsam on unified memory systems.
    // These are passed through to the python runner which sets the relevant env vars early.
    if (!has('mps_high_watermark_ratio') && process.platform === 'darwin')
      config.mps_high_watermark_ratio = 0.85;
    if (!has('mps_low_watermark_ratio') && process.platform === 'darwin')
      config.mps_low_watermark_ratio = 0.7;

    // Legacy parity: the "good" Windows legacy edit recipe is fairly conservative. Using
    // higher guidance/omega tends to over-edit (mangled vocals + less preservation).
    // Keep safe defaults for other models, but match the legacy recipe here so the only
    // difference across platforms/backends is the runtime (MLX/MPS/CUDA), not the knobs.
    if (!has('steps')) config.steps = isAceLegacy ? 28 : 2;
    if (!has('guidance_scale')) config.guidance_scale = isAceLegacy ? 7.0 : 7.0;
    if (!has('omega_scale')) config.omega_scale = isAceLegacy ? 8.0 : 8.0;
    if (!has('cfg_type')) config.cfg_type = 'apg';
    if (!has('scheduler_type')) config.scheduler_type = 'euler';
    if (!has('overlapped_decode')) config.overlapped_decode = true;
    // Keep legacy edit behavior consistent unless callers override explicitly.
    if (action === 'edit' && !has('edit_n_min')) config.edit_n_min = 0.7;

    const durationSeconds = Number.isFinite(Number(args.duration_seconds))
      ? Number(args.duration_seconds)
      : 1;

    const job: AudioJob = {
      id: randomUUID(),
      action,
      model,
      prompt,
      lyrics: typeof args.lyrics === 'string' ? args.lyrics : undefined,
      durationSeconds,
      assets,
      config,
      status: 'queued',
      createdAt: new Date().toISOString(),
      logs: [],
      install: jobInstall,
    };

    const store = getAudioJobStore();
    const state = this.readModelState(model);
    let installState: AudioInstallJob | null = null;
    if (!state || install?.force === true) {
      installState = this.ensureInstallQueued(model, install);
    }
    store.jobs.set(job.id, job);
    persistAudioJobStoreSnapshot(store);
    store.queue.push(job.id);
    void this.processQueue();

    return this.createSuccessResult({
      success: true,
      action,
      model,
      job_id: job.id,
      status: 'queued',
      details: installState
        ? {
            model_install_status: installState.status,
            model_install_error: installState.error,
          }
        : undefined,
    });
  }

  private normalizeAssets(value: unknown): AudioAssets {
    if (!value || typeof value !== 'object') {
      return {};
    }
    const raw = value as Record<string, unknown>;
    const sourceAudio =
      typeof raw.source_audio_path === 'string' ? raw.source_audio_path.trim() : undefined;
    const referenceAudio =
      typeof raw.reference_audio_path === 'string' ? raw.reference_audio_path.trim() : undefined;

    let mask: AudioMask | undefined;
    if (raw.mask && typeof raw.mask === 'object') {
      const maskRaw = raw.mask as Record<string, unknown>;
      const start = Number(maskRaw.start_sec);
      const end = Number(maskRaw.end_sec);
      if (Number.isFinite(start) && Number.isFinite(end)) {
        mask = { start_sec: start, end_sec: end };
      }
    }

    return {
      source_audio_path: sourceAudio,
      reference_audio_path: referenceAudio,
      mask,
    };
  }

  private normalizeConfig(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return {};
    }
    return value as Record<string, unknown>;
  }

  private normalizeInstallOptions(value: unknown): AudioInstallOptions | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return undefined;
    }
    const raw = value as Record<string, unknown>;
    const sourceValue = typeof raw.source === 'string' ? raw.source.trim() : '';
    const source: AudioModelState['source'] | undefined =
      sourceValue === 'bundled' || sourceValue === 'local_path' || sourceValue === 'url'
        ? sourceValue
        : undefined;
    const runtimePath = typeof raw.runtime_path === 'string' ? raw.runtime_path.trim() : undefined;
    const downloadUrl = typeof raw.download_url === 'string' ? raw.download_url.trim() : undefined;
    const checkpointPath =
      typeof raw.checkpoint_path === 'string' ? raw.checkpoint_path.trim() : undefined;
    const pythonPath = typeof raw.python_path === 'string' ? raw.python_path.trim() : undefined;
    const installOptions: AudioInstallOptions = {
      ...(source ? { source } : {}),
      ...(runtimePath ? { runtime_path: runtimePath } : {}),
      ...(downloadUrl ? { download_url: downloadUrl } : {}),
      ...(checkpointPath ? { checkpoint_path: checkpointPath } : {}),
      ...(pythonPath ? { python_path: pythonPath } : {}),
      ...(typeof raw.force === 'boolean' ? { force: raw.force } : {}),
      ...(typeof raw.install_deps === 'boolean' ? { install_deps: raw.install_deps } : {}),
    };
    return Object.keys(installOptions).length > 0 ? installOptions : undefined;
  }

  private async processQueue(): Promise<void> {
    const store = getAudioJobStore();
    if (store.running) {
      return;
    }
    store.running = true;
    try {
      while (store.queue.length > 0) {
        const jobId = store.queue.shift();
        if (!jobId) {
          continue;
        }
        const job = store.jobs.get(jobId);
        if (!job) {
          continue;
        }
        if (job.status !== 'queued') {
          continue;
        }

        const modelState = this.readModelState(job.model);
        const installState = store.installJobs.get(job.model);
        const shouldWaitForInstall = !modelState || Boolean(job.install?.force);
        if (shouldWaitForInstall) {
          if (installState?.status === 'failed') {
            job.status = 'failed';
            job.completedAt = new Date().toISOString();
            job.error =
              installState.error || `Model install failed for "${job.model}" before job run`;
            persistAudioJobStoreSnapshot(store);
            continue;
          }
          const ensuredInstall = this.ensureInstallQueued(job.model, job.install);
          if (ensuredInstall.status === 'failed') {
            job.status = 'failed';
            job.completedAt = new Date().toISOString();
            job.error =
              ensuredInstall.error || `Model install failed for "${job.model}" before job run`;
            persistAudioJobStoreSnapshot(store);
            continue;
          }
          store.queue.push(job.id);
          if (installState?.status === 'running' || ensuredInstall.status === 'running') {
            await sleep(INSTALL_QUEUE_WAIT_MS);
          }
          continue;
        }

        job.status = 'running';
        job.startedAt = new Date().toISOString();
        persistAudioJobStoreSnapshot(store);
        try {
          const result = await this.runJob(job);
          job.status = 'completed';
          job.completedAt = new Date().toISOString();
          job.outputPath = result.output_path;
          job.runnerDetails = result.details || undefined;
          if (result.details) {
            job.logs.push(`details: ${JSON.stringify(result.details)}`);
          }
          persistAudioJobStoreSnapshot(store);
        } catch (error) {
          job.status = 'failed';
          job.completedAt = new Date().toISOString();
          job.error = error instanceof Error ? error.message : String(error);
          persistAudioJobStoreSnapshot(store);
        }
      }
    } finally {
      store.running = false;
      persistAudioJobStoreSnapshot(store);
    }
  }

  private resolveRunnerScript(): string {
    const appPath = PathManager.getAppInstallationPath();
    const cwd = process.cwd();
    const normalizedAppPath = appPath.replace(
      /([\\/]+packages[\\/]+desktop-app)[\\/]+packages[\\/]+desktop-app/i,
      '$1'
    );
    const candidates = [
      // Prefer repo-local runner in dev so fixes land immediately without needing
      // to rebuild any packaged artifacts.
      // Running from repo root
      path.resolve(cwd, 'packages', 'desktop-app', 'api', 'scripts', 'p1_music_ace_runner.py'),
      // Running from packages/desktop-app
      path.resolve(cwd, 'api', 'scripts', 'p1_music_ace_runner.py'),
      path.resolve(cwd, '..', 'api', 'scripts', 'p1_music_ace_runner.py'),
      path.resolve(cwd, '..', '..', 'api', 'scripts', 'p1_music_ace_runner.py'),

      path.join(
        appPath,
        'app.asar.unpacked',
        'dist-electron',
        'desktop-app',
        'scripts',
        'p1_music_ace_runner.py'
      ),
      path.join(appPath, 'dist-electron', 'desktop-app', 'scripts', 'p1_music_ace_runner.py'),
      path.join(appPath, 'api', 'scripts', 'p1_music_ace_runner.py'),
      path.join(normalizedAppPath, 'api', 'scripts', 'p1_music_ace_runner.py'),
      path.resolve(__dirname, '../../../../../../scripts', 'p1_music_ace_runner.py'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return '';
  }

  private resolveMlxRunnerScript(): string {
    const appPath = PathManager.getAppInstallationPath();
    const cwd = process.cwd();
    const normalizedAppPath = appPath.replace(
      /([\\/]+packages[\\/]+desktop-app)[\\/]+packages[\\/]+desktop-app/i,
      '$1'
    );
    const candidates = [
      // Dev: prefer repo-local runner.
      path.resolve(cwd, 'packages', 'desktop-app', 'api', 'scripts', 'p1_music_mlx_runner.py'),
      path.resolve(cwd, 'api', 'scripts', 'p1_music_mlx_runner.py'),
      path.resolve(cwd, '..', 'api', 'scripts', 'p1_music_mlx_runner.py'),
      path.resolve(cwd, '..', '..', 'api', 'scripts', 'p1_music_mlx_runner.py'),

      path.join(
        appPath,
        'app.asar.unpacked',
        'dist-electron',
        'desktop-app',
        'scripts',
        'p1_music_mlx_runner.py'
      ),
      path.join(appPath, 'dist-electron', 'desktop-app', 'scripts', 'p1_music_mlx_runner.py'),
      path.join(appPath, 'api', 'scripts', 'p1_music_mlx_runner.py'),
      path.join(normalizedAppPath, 'api', 'scripts', 'p1_music_mlx_runner.py'),
      path.resolve(__dirname, '../../../../../../scripts', 'p1_music_mlx_runner.py'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return '';
  }

  private resolveMlxServerScript(): string {
    const appPath = PathManager.getAppInstallationPath();
    const cwd = process.cwd();
    const normalizedAppPath = appPath.replace(
      /([\\/]+packages[\\/]+desktop-app)[\\/]+packages[\\/]+desktop-app/i,
      '$1'
    );
    const candidates = [
      path.resolve(cwd, 'packages', 'desktop-app', 'api', 'scripts', 'p1_music_mlx_server.py'),
      path.resolve(cwd, 'api', 'scripts', 'p1_music_mlx_server.py'),
      path.resolve(cwd, '..', 'api', 'scripts', 'p1_music_mlx_server.py'),
      path.resolve(cwd, '..', '..', 'api', 'scripts', 'p1_music_mlx_server.py'),
      path.join(
        appPath,
        'app.asar.unpacked',
        'dist-electron',
        'desktop-app',
        'scripts',
        'p1_music_mlx_server.py'
      ),
      path.join(appPath, 'dist-electron', 'desktop-app', 'scripts', 'p1_music_mlx_server.py'),
      path.join(appPath, 'api', 'scripts', 'p1_music_mlx_server.py'),
      path.join(normalizedAppPath, 'api', 'scripts', 'p1_music_mlx_server.py'),
      path.resolve(__dirname, '../../../../../../scripts', 'p1_music_mlx_server.py'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return '';
  }

  private resolveAceServerScript(): string {
    const appPath = PathManager.getAppInstallationPath();
    const cwd = process.cwd();
    const normalizedAppPath = appPath.replace(
      /([\\/]+packages[\\/]+desktop-app)[\\/]+packages[\\/]+desktop-app/i,
      '$1'
    );
    const candidates = [
      path.resolve(cwd, 'packages', 'desktop-app', 'api', 'scripts', 'p1_music_ace_server.py'),
      path.resolve(cwd, 'api', 'scripts', 'p1_music_ace_server.py'),
      path.resolve(cwd, '..', 'api', 'scripts', 'p1_music_ace_server.py'),
      path.resolve(cwd, '..', '..', 'api', 'scripts', 'p1_music_ace_server.py'),
      path.join(
        appPath,
        'app.asar.unpacked',
        'dist-electron',
        'desktop-app',
        'scripts',
        'p1_music_ace_server.py'
      ),
      path.join(appPath, 'dist-electron', 'desktop-app', 'scripts', 'p1_music_ace_server.py'),
      path.join(appPath, 'api', 'scripts', 'p1_music_ace_server.py'),
      path.join(normalizedAppPath, 'api', 'scripts', 'p1_music_ace_server.py'),
      path.resolve(__dirname, '../../../../../../scripts', 'p1_music_ace_server.py'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return '';
  }

  private stopAceServer(): void {
    const store = getAudioJobStore();
    const srv = store.aceServer;
    if (!srv) return;
    store.aceServer = undefined;
    try {
      srv.rl.close();
    } catch {
      // ignore
    }
    try {
      if (isPidRunning(srv.pid)) {
        srv.child.kill('SIGTERM');
      }
    } catch {
      // ignore
    }
  }

  private stopMlxServer(): void {
    const store = getAudioJobStore();
    const srv = store.mlxServer;
    if (!srv) return;
    store.mlxServer = undefined;
    try {
      srv.rl.close();
    } catch {
      // ignore
    }
    try {
      if (isPidRunning(srv.pid)) {
        srv.child.kill('SIGTERM');
      }
    } catch {
      // ignore
    }
  }

  private getOrStartAceServer(params: {
    pythonPath: string;
    runtimePath: string;
    pythonEnv: NodeJS.ProcessEnv;
  }): AceStepServerState {
    const { pythonPath, runtimePath, pythonEnv } = params;
    const store = getAudioJobStore();
    const serverScript = this.resolveAceServerScript();
    if (!fileExists(serverScript)) {
      throw new Error(
        `ACE-Step server script not found (cwd=${process.cwd()}, appPath=${PathManager.getAppInstallationPath()})`
      );
    }

    // Include script mtime in the server key so dev edits restart the warm server automatically.
    let scriptMtimeMs = 0;
    try {
      scriptMtimeMs = fs.statSync(serverScript).mtimeMs;
    } catch {
      scriptMtimeMs = 0;
    }

    const key = `${pythonPath}::${runtimePath}::${serverScript}::${scriptMtimeMs}`;

    const existing = store.aceServer;
    if (existing && existing.key === key && isPidRunning(existing.pid)) {
      // If the runtime folder was deleted/reinstalled, do not reuse a stale warm server.
      try {
        if (fs.existsSync(runtimePath)) {
          return existing;
        }
      } catch {
        // fall through and restart
      }
    }

    this.stopAceServer();

    const child = spawn(pythonPath, [serverScript, '--runtime-path', runtimePath], {
      cwd: runtimePath,
      env: { ...pythonEnv, PYTHONUNBUFFERED: '1' },
      shell: process.platform === 'win32' && (pythonPath === 'python' || pythonPath === 'py'),
      stdio: ['pipe', 'pipe', 'pipe'],
    }) as any;

    const rl = readline.createInterface({ input: child.stdout });
    const srv: AceStepServerState = {
      key,
      pythonPath,
      runtimePath,
      pid: child.pid || -1,
      child,
      rl,
      stderrTail: '',
      startedAt: Date.now(),
    };

    const appendTail = (prev: string, next: string): string => {
      const combined = prev + next;
      if (combined.length <= MAX_JOB_LOG_CHARS) return combined;
      return combined.slice(combined.length - MAX_JOB_LOG_CHARS);
    };

    child.stderr?.on('data', (chunk: Buffer) => {
      srv.stderrTail = appendTail(srv.stderrTail, chunk.toString());
    });

    child.on('close', () => {
      // Ensure pending `runRequestViaAceServer()` calls see a close signal.
      // On some Node/readline combinations, we don't always get a readline "close"
      // when the underlying stream ends unless we close the interface explicitly.
      try {
        srv.rl.close();
      } catch {
        // ignore
      }

      // Mark dead so next call restarts.
      const store2 = getAudioJobStore();
      if (store2.aceServer && store2.aceServer.key === key) {
        store2.aceServer = undefined;
      }
    });

    store.aceServer = srv;
    return srv;
  }

  private async runRequestViaAceServer(params: {
    pythonPath: string;
    runtimePath: string;
    requestPath: string;
    pythonEnv: NodeJS.ProcessEnv;
    timeoutMs: number;
  }): Promise<any> {
    const { pythonPath, runtimePath, requestPath, pythonEnv, timeoutMs } = params;
    const srv = this.getOrStartAceServer({ pythonPath, runtimePath, pythonEnv });
    const msg = JSON.stringify({ request: requestPath });

    const linePromise = new Promise<string>((resolve, reject) => {
      const onLine = (line: string) => {
        cleanup();
        resolve(line);
      };
      const onClose = () => {
        cleanup();
        reject(
          new Error(`ACE-Step server exited unexpectedly. stderr=${trimLogs(srv.stderrTail || '')}`)
        );
      };
      const cleanup = () => {
        srv.rl.off('line', onLine);
        srv.rl.off('close', onClose);
      };

      srv.rl.once('line', onLine);
      srv.rl.once('close', onClose);
    });

    (srv.child.stdin as any).write(msg + '\n');

    let timeoutHandle: NodeJS.Timeout | null = null;
    const timeoutPromise = new Promise<string>((_resolve, reject) => {
      timeoutHandle = setTimeout(() => {
        // A hung warm server blocks the whole queue. Restart it on timeout so
        // follow-up jobs can make progress immediately.
        this.stopAceServer();
        reject(new Error(`ACE-Step server timeout after ${timeoutMs}ms (server restarted)`));
      }, timeoutMs);
    });

    let line: string;
    try {
      line = await Promise.race([linePromise, timeoutPromise]);
    } finally {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
      }
    }

    return JSON.parse(line);
  }

  private getOrStartMlxServer(params: {
    pythonPath: string;
    runtimePath: string;
    pythonEnv: NodeJS.ProcessEnv;
  }): AceStepServerState {
    const { pythonPath, runtimePath, pythonEnv } = params;
    const store = getAudioJobStore();
    const serverScript = this.resolveMlxServerScript();
    if (!fileExists(serverScript)) {
      throw new Error(
        `MLX server script not found (cwd=${process.cwd()}, appPath=${PathManager.getAppInstallationPath()})`
      );
    }

    let scriptMtimeMs = 0;
    try {
      scriptMtimeMs = fs.statSync(serverScript).mtimeMs;
    } catch {
      scriptMtimeMs = 0;
    }

    const key = `${pythonPath}::${runtimePath}::${serverScript}::${scriptMtimeMs}`;

    const existing = store.mlxServer;
    if (existing && existing.key === key && isPidRunning(existing.pid)) {
      try {
        if (fs.existsSync(runtimePath)) {
          return existing;
        }
      } catch {
        // fall through and restart
      }
    }

    this.stopMlxServer();

    const child = spawn(pythonPath, [serverScript, '--runtime-path', runtimePath], {
      cwd: runtimePath,
      env: { ...pythonEnv, PYTHONUNBUFFERED: '1' },
      shell: process.platform === 'win32' && (pythonPath === 'python' || pythonPath === 'py'),
      stdio: ['pipe', 'pipe', 'pipe'],
    }) as any;

    const rl = readline.createInterface({ input: child.stdout });
    const srv: AceStepServerState = {
      key,
      pythonPath,
      runtimePath,
      pid: child.pid || -1,
      child,
      rl,
      stderrTail: '',
      startedAt: Date.now(),
    };

    const appendTail = (prev: string, next: string): string => {
      const combined = prev + next;
      if (combined.length <= MAX_JOB_LOG_CHARS) return combined;
      return combined.slice(combined.length - MAX_JOB_LOG_CHARS);
    };

    child.stderr?.on('data', (chunk: Buffer) => {
      srv.stderrTail = appendTail(srv.stderrTail, chunk.toString());
    });

    child.on('close', () => {
      try {
        srv.rl.close();
      } catch {
        // ignore
      }
      const store2 = getAudioJobStore();
      if (store2.mlxServer && store2.mlxServer.key === key) {
        store2.mlxServer = undefined;
      }
    });

    store.mlxServer = srv;
    return srv;
  }

  private async runRequestViaMlxServer(params: {
    pythonPath: string;
    runtimePath: string;
    requestPath: string;
    pythonEnv: NodeJS.ProcessEnv;
    timeoutMs: number;
  }): Promise<any> {
    const { pythonPath, runtimePath, requestPath, pythonEnv, timeoutMs } = params;
    const srv = this.getOrStartMlxServer({ pythonPath, runtimePath, pythonEnv });
    const msg = JSON.stringify({ request: requestPath });

    const linePromise = new Promise<string>((resolve, reject) => {
      const onLine = (line: string) => {
        cleanup();
        resolve(line);
      };
      const onClose = () => {
        cleanup();
        reject(
          new Error(`MLX server exited unexpectedly. stderr=${trimLogs(srv.stderrTail || '')}`)
        );
      };
      const cleanup = () => {
        srv.rl.off('line', onLine);
        srv.rl.off('close', onClose);
      };

      srv.rl.once('line', onLine);
      srv.rl.once('close', onClose);
    });

    (srv.child.stdin as any).write(msg + '\n');

    let timeoutHandle: NodeJS.Timeout | null = null;
    const timeoutPromise = new Promise<string>((_resolve, reject) => {
      timeoutHandle = setTimeout(() => {
        // A hung warm server blocks the whole queue. Restart it on timeout so
        // follow-up jobs can make progress immediately.
        this.stopMlxServer();
        reject(new Error(`MLX server timeout after ${timeoutMs}ms (server restarted)`));
      }, timeoutMs);
    });

    let line: string;
    try {
      line = await Promise.race([linePromise, timeoutPromise]);
    } finally {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
      }
    }

    return JSON.parse(line);
  }

  private async runJob(job: AudioJob): Promise<RunnerResult> {
    const state = this.readModelState(job.model);
    if (!state) {
      throw new Error(`Model state missing for ${job.model}`);
    }
    if (!fileExists(state.runtimePath)) {
      throw new Error(`Runtime path missing: ${state.runtimePath}`);
    }
    const rawCheckpointPath = state.checkpointPath || path.join(state.runtimePath, 'checkpoints');
    if (!fileExists(rawCheckpointPath)) {
      fs.mkdirSync(rawCheckpointPath, { recursive: true });
      job.logs.push(
        `checkpoint_path_missing_created: ${rawCheckpointPath} (model will auto-download if supported)`
      );
    }
    const checkpointPath = this.resolveAceStepCheckpointRoot(rawCheckpointPath);
    if (checkpointPath !== rawCheckpointPath) {
      job.logs.push(`checkpoint_path_resolved: ${rawCheckpointPath} -> ${checkpointPath}`);
    }
    let pythonPath = state.pythonPath || this.getRuntimeVenvPython(state.runtimePath);
    const pythonProbe = this.probePythonBinaryAuto(pythonPath, ['-c', 'import encodings, sys']);
    if (!pythonProbe.ok) {
      job.logs.push(
        `python_probe_failed: ${pythonPath} (${pythonProbe.error || 'unknown error'}) - recreating venv`
      );
      pythonPath = await this.ensureRuntimeVenvPython(state.runtimePath, state.pythonPath);
    }

    const configAny = (job.config as any) || {};
    const requestedBackend = String(configAny.backend || '')
      .trim()
      .toLowerCase();
    const backendForcesTorch = requestedBackend === 'torch' || requestedBackend === 'pytorch';
    let useMlx =
      process.platform === 'darwin' &&
      !backendForcesTorch &&
      configAny.use_mlx !== false &&
      (process.env.P1_MUSIC_USE_MLX === '1' ||
        configAny.use_mlx === true ||
        requestedBackend === 'mlx' ||
        // Default legacy edit to MLX on macOS for speed unless explicitly forced to torch.
        job.model === DEFAULT_MODEL);

    const mlxUnsupportedReasons: string[] = [];
    const referenceAudioPath =
      job.assets && typeof (job.assets as any).reference_audio_path === 'string'
        ? String((job.assets as any).reference_audio_path || '').trim()
        : '';
    const refAudioInput = String(configAny.ref_audio_input || '').trim();
    const loraPath = String(configAny.lora_name_or_path || '').trim();

    if (job.action !== 'edit') {
      if (referenceAudioPath) mlxUnsupportedReasons.push('assets.reference_audio_path');
      if (configAny.audio2audio_enable === true)
        mlxUnsupportedReasons.push('config.audio2audio_enable');
      if (refAudioInput) mlxUnsupportedReasons.push('config.ref_audio_input');
      if (Object.prototype.hasOwnProperty.call(configAny, 'ref_audio_strength')) {
        mlxUnsupportedReasons.push('config.ref_audio_strength');
      }
      if (
        Object.prototype.hasOwnProperty.call(configAny, 'use_erg_tag') &&
        configAny.use_erg_tag !== true
      ) {
        mlxUnsupportedReasons.push('config.use_erg_tag');
      }
      if (
        Object.prototype.hasOwnProperty.call(configAny, 'use_erg_lyric') &&
        configAny.use_erg_lyric !== true
      ) {
        mlxUnsupportedReasons.push('config.use_erg_lyric');
      }
      if (
        Object.prototype.hasOwnProperty.call(configAny, 'use_erg_diffusion') &&
        configAny.use_erg_diffusion !== true
      ) {
        mlxUnsupportedReasons.push('config.use_erg_diffusion');
      }
      const ossSteps = configAny.oss_steps;
      if (typeof ossSteps === 'string' ? ossSteps.trim().length > 0 : Array.isArray(ossSteps)) {
        mlxUnsupportedReasons.push('config.oss_steps');
      }
      if (loraPath && loraPath.toLowerCase() !== 'none') {
        mlxUnsupportedReasons.push('config.lora_name_or_path');
      }
      if (Object.prototype.hasOwnProperty.call(configAny, 'retake_seeds')) {
        mlxUnsupportedReasons.push('config.retake_seeds');
      }
    }

    if (useMlx && mlxUnsupportedReasons.length > 0) {
      useMlx = false;
      job.logs.push(
        `runner_backend_fallback=torch reason=mlx_missing_feature(${mlxUnsupportedReasons.join(',')})`
      );
    }

    if (useMlx) {
      // Make MLX a best-effort dependency on macOS. (On other platforms MLX isn't supported.)
      await this.ensurePythonImports(pythonPath, [
        { pip: 'mlx', importStmt: 'import mlx.core as mx' },
      ]);
    }

    const runnerScript = useMlx ? this.resolveMlxRunnerScript() : this.resolveRunnerScript();
    if (!fileExists(runnerScript)) {
      throw new Error(
        `Audio runner script not found (cwd=${process.cwd()}, appPath=${PathManager.getAppInstallationPath()})`
      );
    }
    job.logs.push(`runner_script=${runnerScript}`);
    job.logs.push(`runner_python=${pythonPath}`);
    job.logs.push(`runner_backend=${useMlx ? 'mlx' : 'torch'}`);

    const outputsDir = path.join(this.getAudioOutputsRoot(), sanitizeSegment(job.model));
    fs.mkdirSync(outputsDir, { recursive: true });
    const outputPath = path.join(outputsDir, `${job.id}.wav`);

    const requestPayload = {
      action: job.action,
      model: job.model,
      runtime_path: state.runtimePath,
      checkpoint_path: checkpointPath,
      output_path: outputPath,
      prompt: job.prompt,
      lyrics: job.lyrics || '',
      duration_seconds: job.durationSeconds,
      assets: job.assets || {},
      config: job.config || {},
      // Diagnostic only. Runner ignores unknown keys.
      _aglit_debug: {
        runner_script: runnerScript,
        runner_python: pythonPath,
      },
    };
    const requestPath = path.join(outputsDir, `${job.id}.json`);
    fs.writeFileSync(requestPath, JSON.stringify(requestPayload, null, 2), 'utf8');

    const args = [runnerScript, '--request', requestPath];
    const stdoutPath = path.join(outputsDir, `${job.id}.stdout.log`);
    const stderrPath = path.join(outputsDir, `${job.id}.stderr.log`);
    const stdoutStream = fs.createWriteStream(stdoutPath, { flags: 'w' });
    const stderrStream = fs.createWriteStream(stderrPath, { flags: 'w' });
    let stdoutTail = '';
    let stderrTail = '';
    let exitCode: number | null = null;
    let exitSignal: NodeJS.Signals | null = null;
    const appendTail = (prev: string, next: string): string => {
      const combined = prev + next;
      if (combined.length <= MAX_JOB_LOG_CHARS) return combined;
      return combined.slice(combined.length - MAX_JOB_LOG_CHARS);
    };

    const lockPath = path.join(this.getAudioModelsRoot(), '__p1_music_job.lock');
    const releaseLock = await acquireFileLock(lockPath);
    try {
      try {
        const pythonEnv = this.resolvePythonExecEnv(pythonPath);

        const configUseServer =
          job.config && typeof (job.config as any).use_server === 'boolean'
            ? Boolean((job.config as any).use_server)
            : null;
        // Torch warm server is opt-in. MLX warm server is default-on because otherwise we pay the
        // multi-GB load cost every call and won't hit the "< 1 minute" target in practice.
        const useServer =
          process.platform === 'darwin' &&
          (process.env.P1_MUSIC_USE_SERVER === '1' ||
            (configUseServer !== null ? configUseServer : useMlx));
        const requestedTimeoutMs = Number((job.config as any)?.timeout_ms);
        const timeoutMs = Number.isFinite(requestedTimeoutMs)
          ? Math.min(30 * 60 * 1000, Math.max(30 * 1000, requestedTimeoutMs))
          : useMlx
            ? 12 * 60 * 1000
            : 30 * 60 * 1000;

        if (useServer) {
          const startedAt = Date.now();
          const parsedAny = useMlx
            ? await this.runRequestViaMlxServer({
                pythonPath,
                runtimePath: state.runtimePath,
                requestPath,
                pythonEnv,
                timeoutMs,
              })
            : await this.runRequestViaAceServer({
                pythonPath,
                runtimePath: state.runtimePath,
                requestPath,
                pythonEnv,
                timeoutMs,
              });

          const text = JSON.stringify(parsedAny);
          stdoutStream.write(text + '\n');
          stdoutTail = appendTail(stdoutTail, text + '\n');
          stdoutStream.end();

          stderrStream.write('');
          stderrStream.end();

          job.logs.push(`${useMlx ? 'mlx' : 'ace'}_server_wall_ms=${Date.now() - startedAt}`);

          if (!parsedAny || typeof parsedAny !== 'object') {
            throw new Error(`${useMlx ? 'MLX' : 'ACE-Step'} server returned non-object: ${text}`);
          }
          if (parsedAny.success === false) {
            const store = getAudioJobStore();
            const srv = useMlx ? store.mlxServer : store.aceServer;
            const hint = srv?.stderrTail ? `\nserver_stderr_tail=${trimLogs(srv.stderrTail)}` : '';
            throw new Error(
              trimLogs(
                `${useMlx ? 'MLX' : 'ACE-Step'} server error: ${parsedAny.error || 'unknown'}${hint}`
              )
            );
          }

          exitCode = 0;
          exitSignal = null;
        } else {
          await new Promise<void>((resolve, reject) => {
            const child = spawn(pythonPath, args, {
              cwd: state.runtimePath,
              env: { ...pythonEnv, PYTHONUNBUFFERED: '1' },
              shell:
                process.platform === 'win32' && (pythonPath === 'python' || pythonPath === 'py'),
            });

            child.stdout?.on('data', chunk => {
              const text = chunk.toString();
              stdoutStream.write(text);
              stdoutTail = appendTail(stdoutTail, text);
            });
            child.stderr?.on('data', chunk => {
              const text = chunk.toString();
              stderrStream.write(text);
              stderrTail = appendTail(stderrTail, text);
            });
            child.on('error', err => reject(err));
            child.on('close', (code, signal) => {
              exitCode = typeof code === 'number' ? code : null;
              exitSignal = signal || null;
              stdoutStream.end();
              stderrStream.end();
              if (code === 0) {
                resolve();
                return;
              }
              const exitLabel =
                signal && signal !== 'SIGTERM'
                  ? `signal ${signal}`
                  : typeof code === 'number'
                    ? `code ${code}`
                    : 'unknown exit';
              const likelyOom =
                signal === 'SIGKILL' || code === 137 || /killed\\s*:\\s*9/i.test(stderrTail);
              const oomHint = likelyOom
                ? '\\nThis looks like the OS killed the Python process (often out-of-memory / Jetsam on macOS). Try fewer steps/duration, enable config.overlapped_decode, or close other memory-heavy apps.'
                : '';
              reject(
                new Error(
                  trimLogs(
                    `Audio job failed (${exitLabel}).\\n${stderrTail || stdoutTail || 'No logs.'}${oomHint}\\nstdout_log=${stdoutPath}\\nstderr_log=${stderrPath}`
                  )
                )
              );
            });
          });
        }
      } catch (err) {
        job.logs = [
          stdoutTail ? trimLogs(stdoutTail) : '',
          stderrTail ? trimLogs(stderrTail) : '',
          `stdout_log=${stdoutPath}`,
          `stderr_log=${stderrPath}`,
          ...(exitSignal ? [`exit_signal=${exitSignal}`] : []),
          ...(exitCode !== null ? [`exit_code=${exitCode}`] : []),
        ].filter(Boolean);
        throw err;
      }
    } finally {
      releaseLock();
    }

    const parsed = this.parseRunnerJson(stdoutTail);
    job.logs = [
      stdoutTail ? trimLogs(stdoutTail) : '',
      stderrTail ? trimLogs(stderrTail) : '',
      `stdout_log=${stdoutPath}`,
      `stderr_log=${stderrPath}`,
    ].filter(Boolean);

    if (!parsed.output_path || !fs.existsSync(parsed.output_path)) {
      throw new Error(
        trimLogs(
          `Runner completed without output_path. stdout=${stdoutTail || '(empty)'} stderr=${stderrTail || '(empty)'}\nstdout_log=${stdoutPath}\nstderr_log=${stderrPath}`
        )
      );
    }
    return parsed;
  }

  private parseRunnerJson(stdoutText: string): RunnerResult {
    const lines = stdoutText
      .split(/\r?\n/g)
      .map(line => line.trim())
      .filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        const parsed = JSON.parse(lines[i]) as RunnerResult;
        if (parsed && typeof parsed === 'object') {
          return parsed;
        }
      } catch {
        continue;
      }
    }
    return {};
  }
}
