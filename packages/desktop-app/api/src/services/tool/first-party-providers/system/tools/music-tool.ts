import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as path from 'path';
import { spawn, spawnSync } from 'child_process';

import type { CallToolResult } from '@aglit-ai/types';

import { PathManager } from '../../../../../utils/path-manager';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';

type AudioAction =
  | 'list_models'
  | 'install_model'
  | 'uninstall_model'
  | 'check_status'
  | 'create'
  | 'edit';
type JobStatus = 'queued' | 'running' | 'completed' | 'failed';
type AudioJobAction = 'create' | 'edit';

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
  logs: string[];
};

type AudioJobStore = {
  jobs: Map<string, AudioJob>;
  queue: string[];
  running: boolean;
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
const MODEL_STATE_FILE = 'model-state.json';
const MAX_JOB_LOG_CHARS = 8000;
const MAX_STATUS_JOBS = 25;

const AUDIO_JOB_STORE_KEY = '__p1AudioJobStore';

function getAudioJobStore(): AudioJobStore {
  const globalObj = globalThis as typeof globalThis & {
    [AUDIO_JOB_STORE_KEY]?: AudioJobStore;
  };
  if (!globalObj[AUDIO_JOB_STORE_KEY]) {
    globalObj[AUDIO_JOB_STORE_KEY] = {
      jobs: new Map<string, AudioJob>(),
      queue: [],
      running: false,
    };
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

function fileExists(filePath: string | undefined): boolean {
  return Boolean(filePath && fs.existsSync(filePath));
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

export class MusicTool extends BaseTool {
  get id(): string {
    return 'p1_music';
  }

  get name(): string {
    return 'p1_music';
  }

  get shortDescription(): string {
    return 'Install music models and run create/edit jobs.';
  }

  get categories(): string[] {
    return ['System', 'App'];
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const action = String(args.action || '').trim() as AudioAction;
    if (!action) {
      return this.createErrorResult('action is required');
    }

    try {
      switch (action) {
        case 'list_models':
          return this.listModels(args);
        case 'install_model':
          return await this.installModel(args);
        case 'uninstall_model':
          return await this.uninstallModel(args);
        case 'check_status':
          return this.checkStatus(args);
        case 'create':
          return this.queueJob('create', args);
        case 'edit':
          return this.queueJob('edit', args);
        default:
          return this.createErrorResult(
            `Unsupported action: ${action}. Valid actions: list_models, install_model, uninstall_model, check_status, create, edit`
          );
      }
    } catch (error) {
      return this.createErrorResult(error instanceof Error ? error.message : String(error));
    }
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

  private listModels(args: Record<string, any>): CallToolResult {
    const includeBundled = args.include_bundled !== false;
    const includeInstalled = args.include_installed !== false;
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
          models.push({
            model: id,
            bundled: true,
            installed: Boolean(installedState),
            runtime_version: entry.runtimeVersion,
            source: installedState?.source || 'bundled',
            install_path: installedState ? this.getModelDir(id) : undefined,
          });
        }
      } else {
        const fallback = this.resolveBundledArchive(DEFAULT_MODEL);
        if (fallback && !seen.has(DEFAULT_MODEL)) {
          seen.add(DEFAULT_MODEL);
          const installedState = this.readModelState(DEFAULT_MODEL);
          models.push({
            model: DEFAULT_MODEL,
            bundled: true,
            installed: Boolean(installedState),
            runtime_version: fallback.runtimeVersion,
            source: installedState?.source || 'bundled',
            install_path: installedState ? this.getModelDir(DEFAULT_MODEL) : undefined,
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
            models.push({
              model: state.model,
              bundled: false,
              installed: true,
              source: state.source,
              runtime_version: state.runtimeVersion,
              install_path: path.join(root, entry.name),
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
    const result = spawnSync('tar', ['-xzf', archivePath, '-C', targetDir], {
      encoding: 'utf8',
      timeout: 30 * 60 * 1000,
    });
    if (result.status !== 0) {
      throw new Error(result.stderr?.trim() || `Failed to extract archive: ${archivePath}`);
    }
  }

  private resolveRuntimeAndCheckpoint(
    extractedRoot: string,
    runtimeDirHint?: string,
    checkpointDirHint?: string
  ): { runtimePath: string; checkpointPath: string } {
    const directRuntime = runtimeDirHint ? path.join(extractedRoot, runtimeDirHint) : extractedRoot;
    const runtimePath = fs.existsSync(directRuntime) ? directRuntime : extractedRoot;
    const checkpointPath = checkpointDirHint
      ? path.join(runtimePath, checkpointDirHint)
      : path.join(runtimePath, 'checkpoints');
    return { runtimePath, checkpointPath };
  }

  private resolvePythonBinary(runtimePath: string, explicitPythonPath?: string): string {
    const candidates: string[] = [];
    if (explicitPythonPath) {
      candidates.push(explicitPythonPath);
    }
    if (process.platform === 'win32') {
      candidates.push(path.join(runtimePath, 'python_embeded', 'python.exe'));
      candidates.push(path.join(runtimePath, '.venv', 'Scripts', 'python.exe'));
      candidates.push(path.join(runtimePath, 'venv', 'Scripts', 'python.exe'));
      candidates.push(
        path.join(PathManager.getPythonVenvsPath(), 'whisper', 'Scripts', 'python.exe')
      );
      candidates.push('python');
      candidates.push('py');
    } else {
      candidates.push(path.join(runtimePath, 'python_embeded', 'python', 'bin', 'python3.11'));
      candidates.push(path.join(runtimePath, '.venv', 'bin', 'python3'));
      candidates.push(path.join(runtimePath, 'venv', 'bin', 'python3'));
      candidates.push(path.join(PathManager.getPythonVenvsPath(), 'whisper', 'bin', 'python3'));
      candidates.push('python3');
      candidates.push('python');
    }

    for (const candidate of candidates) {
      if (candidate === 'python' || candidate === 'python3' || candidate === 'py') {
        const probe = spawnSync(candidate, ['--version'], {
          encoding: 'utf8',
          timeout: 5000,
          shell: process.platform === 'win32',
        });
        if (probe.status === 0) {
          return candidate;
        }
        continue;
      }
      if (!fs.existsSync(candidate)) {
        continue;
      }
      const probe = spawnSync(candidate, ['--version'], {
        encoding: 'utf8',
        timeout: 5000,
      });
      if (probe.status === 0) {
        return candidate;
      }
    }

    throw new Error(
      'No usable Python found for audio runtime. Provide python_path in install_model.'
    );
  }

  private async installRequirements(runtimePath: string, pythonPath: string): Promise<void> {
    const requirementsPath = path.join(runtimePath, 'requirements.txt');
    if (!fs.existsSync(requirementsPath)) {
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const child = spawn(pythonPath, ['-m', 'pip', 'install', '-r', requirementsPath], {
        cwd: runtimePath,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: process.platform === 'win32' && (pythonPath === 'python' || pythonPath === 'py'),
      });
      let stderr = '';
      child.stderr?.on('data', chunk => {
        stderr += chunk.toString();
      });
      child.on('close', code => {
        if (code === 0) {
          resolve();
          return;
        }
        reject(new Error(stderr.trim() || 'pip install failed'));
      });
      child.on('error', err => reject(err));
    });
  }

  private async installModel(args: Record<string, any>): Promise<CallToolResult> {
    const model = String(args.model || DEFAULT_MODEL);
    const source = String(args.source || 'bundled') as AudioModelState['source'];
    const force = args.force === true;
    const installDeps = args.install_deps !== false;
    const existing = this.readModelState(model);
    if (existing && !force) {
      return this.createSuccessResult({
        success: true,
        action: 'install_model',
        model,
        installed: true,
        install_path: this.getModelDir(model),
        details: {
          runtime_path: existing.runtimePath,
          checkpoint_path: existing.checkpointPath,
          python_path: existing.pythonPath,
          runtime_version: existing.runtimeVersion,
          reused: true,
        },
      });
    }

    const modelDir = this.getModelDir(model);
    if (force && fs.existsSync(modelDir)) {
      fs.rmSync(modelDir, { recursive: true, force: true });
    }
    fs.mkdirSync(modelDir, { recursive: true });

    let runtimePath = '';
    let checkpointPath = String(args.checkpoint_path || '').trim();
    let pythonPath = String(args.python_path || '').trim();
    let runtimeVersion: string | undefined;

    if (source === 'local_path') {
      const runtimePathArg = String(args.runtime_path || '').trim();
      if (!runtimePathArg || !fs.existsSync(runtimePathArg)) {
        return this.createErrorResult('runtime_path is required for source=local_path');
      }
      runtimePath = runtimePathArg;
      runtimeVersion = 'external-local-path';
    } else if (source === 'url') {
      const downloadUrl = String(args.download_url || '').trim();
      if (!downloadUrl) {
        return this.createErrorResult('download_url is required for source=url');
      }
      const archivePath = path.join(modelDir, 'runtime.tar.gz');
      await downloadFile(downloadUrl, archivePath);
      const extractRoot = path.join(modelDir, 'runtime');
      this.extractArchive(archivePath, extractRoot);
      const resolved = this.resolveRuntimeAndCheckpoint(
        extractRoot,
        DEFAULT_RUNTIME_DIR,
        undefined
      );
      runtimePath = resolved.runtimePath;
      checkpointPath = checkpointPath || resolved.checkpointPath;
      runtimeVersion = `download:${new URL(downloadUrl).host}`;
    } else {
      const bundled = this.resolveBundledArchive(model);
      if (!bundled || !fs.existsSync(bundled.archivePath)) {
        return this.createErrorResult(
          `No bundled runtime archive found for model "${model}". ` +
            'Use source=local_path with runtime_path or source=url with download_url.'
        );
      }
      const extractRoot = path.join(modelDir, 'runtime');
      this.extractArchive(bundled.archivePath, extractRoot);
      const resolved = this.resolveRuntimeAndCheckpoint(
        extractRoot,
        bundled.runtimeDir || DEFAULT_RUNTIME_DIR,
        bundled.checkpointDir
      );
      runtimePath = resolved.runtimePath;
      checkpointPath = checkpointPath || resolved.checkpointPath;
      if (!pythonPath && bundled.pythonPath) {
        pythonPath = path.join(runtimePath, bundled.pythonPath);
      }
      runtimeVersion = bundled.runtimeVersion;
    }

    if (!runtimePath || !fs.existsSync(runtimePath)) {
      return this.createErrorResult(`Runtime path not found after install: ${runtimePath}`);
    }
    if (!checkpointPath) {
      checkpointPath = path.join(runtimePath, 'checkpoints');
    }

    const resolvedPython = this.resolvePythonBinary(runtimePath, pythonPath || undefined);
    if (installDeps) {
      await this.installRequirements(runtimePath, resolvedPython);
    }

    const state: AudioModelState = {
      model,
      source,
      runtimePath,
      checkpointPath,
      pythonPath: resolvedPython,
      runtimeVersion,
      installedAt: new Date().toISOString(),
    };
    this.writeModelState(model, state);

    return this.createSuccessResult({
      success: true,
      action: 'install_model',
      model,
      installed: true,
      install_path: modelDir,
      details: {
        runtime_path: runtimePath,
        checkpoint_path: checkpointPath,
        python_path: resolvedPython,
        runtime_version: runtimeVersion,
      },
    });
  }

  private async uninstallModel(args: Record<string, any>): Promise<CallToolResult> {
    const model = String(args.model || DEFAULT_MODEL);
    const modelDir = this.getModelDir(model);
    const outputsRoot = path.join(this.getAudioOutputsRoot(), sanitizeSegment(model));
    const existed = fs.existsSync(modelDir);
    if (existed) {
      fs.rmSync(modelDir, { recursive: true, force: true });
    }
    if (args.remove_outputs === true && fs.existsSync(outputsRoot)) {
      fs.rmSync(outputsRoot, { recursive: true, force: true });
    }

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
          created_at: job.createdAt,
          started_at: job.startedAt,
          completed_at: job.completedAt,
          output_path: job.outputPath,
          error: job.error,
          ...(includeLogs ? { logs: job.logs } : {}),
        });
      }
    }

    if (jobId) {
      const found = store.jobs.get(jobId);
      if (!found) {
        return this.createSuccessResult({
          success: false,
          action: 'check_status',
          status: 'not_found',
          error: `job_id not found: ${jobId}`,
          details: { models: modelStates, jobs },
        });
      }
      return this.createSuccessResult({
        success: true,
        action: 'check_status',
        model: found.model,
        job_id: found.id,
        status: found.status,
        output_path: found.outputPath,
        error: found.error,
        details: { models: modelStates, jobs },
      });
    }

    return this.createSuccessResult({
      success: true,
      action: 'check_status',
      details: {
        installed_models: modelStates,
        jobs,
        queue_depth: store.queue.length,
        is_running: store.running,
      },
    });
  }

  private queueJob(action: AudioJobAction, args: Record<string, any>): CallToolResult {
    const model = String(args.model || DEFAULT_MODEL).trim();
    const state = this.readModelState(model);
    if (!state) {
      return this.createErrorResult(
        `Model "${model}" is not installed. Run p1_music with action=install_model first.`
      );
    }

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

    const job: AudioJob = {
      id: randomUUID(),
      action,
      model,
      prompt,
      lyrics: typeof args.lyrics === 'string' ? args.lyrics : undefined,
      durationSeconds: Number.isFinite(Number(args.duration_seconds))
        ? Number(args.duration_seconds)
        : undefined,
      assets,
      config: this.normalizeConfig(args.config),
      status: 'queued',
      createdAt: new Date().toISOString(),
      logs: [],
    };

    const store = getAudioJobStore();
    store.jobs.set(job.id, job);
    store.queue.push(job.id);
    void this.processQueue();

    return this.createSuccessResult({
      success: true,
      action,
      model,
      job_id: job.id,
      status: 'queued',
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
        job.status = 'running';
        job.startedAt = new Date().toISOString();
        try {
          const result = await this.runJob(job);
          job.status = 'completed';
          job.completedAt = new Date().toISOString();
          job.outputPath = result.output_path;
          if (result.details) {
            job.logs.push(`details: ${JSON.stringify(result.details)}`);
          }
        } catch (error) {
          job.status = 'failed';
          job.completedAt = new Date().toISOString();
          job.error = error instanceof Error ? error.message : String(error);
        }
      }
    } finally {
      store.running = false;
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
      // Running from repo root
      path.resolve(cwd, 'packages', 'desktop-app', 'api', 'scripts', 'p1_music_ace_runner.py'),
      // Running from packages/desktop-app
      path.resolve(cwd, 'api', 'scripts', 'p1_music_ace_runner.py'),
      path.resolve(cwd, '..', 'api', 'scripts', 'p1_music_ace_runner.py'),
      path.resolve(cwd, '..', '..', 'api', 'scripts', 'p1_music_ace_runner.py'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return '';
  }

  private async runJob(job: AudioJob): Promise<RunnerResult> {
    const state = this.readModelState(job.model);
    if (!state) {
      throw new Error(`Model state missing for ${job.model}`);
    }
    if (!fileExists(state.runtimePath)) {
      throw new Error(`Runtime path missing: ${state.runtimePath}`);
    }
    const checkpointPath = state.checkpointPath || path.join(state.runtimePath, 'checkpoints');
    if (!fileExists(checkpointPath)) {
      throw new Error(
        `Checkpoint path missing: ${checkpointPath}. Install checkpoints then retry install_model with checkpoint_path.`
      );
    }
    const pythonPath = this.resolvePythonBinary(state.runtimePath, state.pythonPath);
    const runnerScript = this.resolveRunnerScript();
    if (!fileExists(runnerScript)) {
      throw new Error(
        `Audio runner script not found (cwd=${process.cwd()}, appPath=${PathManager.getAppInstallationPath()})`
      );
    }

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
    };
    const requestPath = path.join(outputsDir, `${job.id}.json`);
    fs.writeFileSync(requestPath, JSON.stringify(requestPayload, null, 2), 'utf8');

    const args = [runnerScript, '--request', requestPath];
    const stdout: string[] = [];
    const stderr: string[] = [];

    await new Promise<void>((resolve, reject) => {
      const child = spawn(pythonPath, args, {
        cwd: state.runtimePath,
        shell: process.platform === 'win32' && (pythonPath === 'python' || pythonPath === 'py'),
      });

      child.stdout?.on('data', chunk => {
        stdout.push(chunk.toString());
      });
      child.stderr?.on('data', chunk => {
        stderr.push(chunk.toString());
      });
      child.on('error', err => reject(err));
      child.on('close', code => {
        if (code === 0) {
          resolve();
          return;
        }
        reject(
          new Error(
            trimLogs(
              `Audio job failed (code ${code}).\n${stderr.join('') || stdout.join('') || 'No logs.'}`
            )
          )
        );
      });
    });

    const stdoutText = stdout.join('');
    const stderrText = stderr.join('');
    const parsed = this.parseRunnerJson(stdoutText);
    job.logs = [trimLogs(stdoutText), trimLogs(stderrText)].filter(Boolean);

    if (!parsed.output_path || !fs.existsSync(parsed.output_path)) {
      throw new Error(
        trimLogs(
          `Runner completed without output_path. stdout=${stdoutText || '(empty)'} stderr=${stderrText || '(empty)'}`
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
