import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as os from 'os';
import * as path from 'path';
import { spawn, spawnSync } from 'child_process';

import type { CallToolResult } from '@aglit-ai/types';

import { PathManager } from '../../../../../utils/path-manager';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';

type AudioAction = 'list_models' | 'uninstall_model' | 'check_status' | 'create' | 'edit';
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

type PythonProbeResult = { ok: true } | { ok: false; error: string };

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
      installJobs: new Map<string, AudioInstallJob>(),
      installQueue: [],
      installRunning: false,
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

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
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
    return 'Run music create/edit jobs with automatic background model setup.';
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
            `Unsupported action: ${action}. Valid actions: list_models, uninstall_model, check_status, create, edit`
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
      'No usable Python found for audio runtime. Provide install.python_path in create/edit.'
    );
  }

  private getRuntimeVenvPython(runtimePath: string): string {
    const venvDir = path.join(runtimePath, '.venv');
    return process.platform === 'win32'
      ? path.join(venvDir, 'Scripts', 'python.exe')
      : path.join(venvDir, 'bin', 'python3');
  }

  private probePythonBinaryAuto(pythonPath: string, args: string[]): PythonProbeResult {
    try {
      const probe = spawnSync(pythonPath, args, {
        encoding: 'utf8',
        timeout: 15000,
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

    // (Re)create runtime-local venv. Use explicitPythonPath if provided, otherwise resolve a base python.
    const basePython = explicitPythonPath
      ? explicitPythonPath
      : this.resolvePythonBinary(runtimePath, undefined);

    const venvDir = path.join(runtimePath, '.venv');
    try {
      if (fs.existsSync(venvDir)) {
        fs.rmSync(venvDir, { recursive: true, force: true });
      }
    } catch {
      // Ignore; venv creation will fail loudly if we can't remove it.
    }

    const create = spawnSync(basePython, ['-m', 'venv', venvDir], {
      encoding: 'utf8',
      timeout: 5 * 60 * 1000,
      cwd: runtimePath,
      shell: process.platform === 'win32' && (basePython === 'python' || basePython === 'py'),
    });
    if (create.status !== 0) {
      const errText = (create.stderr || create.stdout || '').trim();
      throw new Error(errText || `Failed to create venv (exit ${create.status})`);
    }

    if (!fs.existsSync(venvPython)) {
      throw new Error(`Venv python not found after creation: ${venvPython}`);
    }

    const probe = this.probePythonBinaryAuto(venvPython, ['-c', 'import encodings, sys']);
    if (!probe.ok) {
      throw new Error(`Venv python probe failed: ${probe.error}`);
    }

    return venvPython;
  }

  private getPythonEnv(_mode: 'with_home' | 'default' = 'default'): Record<string, string> {
    // Keep this minimal: runtime-local venv python should not require PYTHONHOME.
    return {
      ...process.env,
      PYTHONUNBUFFERED: '1',
      PYTHONIOENCODING: 'utf-8',
    } as Record<string, string>;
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

  private async installRequirementsIfNeeded(
    runtimePath: string,
    pythonPath: string
  ): Promise<void> {
    // Current implementation is intentionally conservative: always attempt install if requirements.txt exists.
    // This avoids subtle runtime failures when dependencies drift, at the cost of extra install time.
    await this.installRequirements(runtimePath, pythonPath);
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
      return completed;
    }

    const current = store.installJobs.get(normalizedModel);
    if (current?.status === 'running') {
      return current;
    }
    if (current?.status === 'queued') {
      current.options = { ...(current.options || {}), ...(options || {}) };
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
        } catch (error) {
          installJob.status = 'failed';
          installJob.completedAt = new Date().toISOString();
          installJob.error = error instanceof Error ? error.message : String(error);
        }
      }
    } finally {
      store.installRunning = false;
    }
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
          details: { models: modelStates, installs, jobs },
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
        details: { models: modelStates, installs, jobs },
      });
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
      install,
    };

    const store = getAudioJobStore();
    const state = this.readModelState(model);
    let installState: AudioInstallJob | null = null;
    if (!state || install?.force === true) {
      installState = this.ensureInstallQueued(model, install);
    }
    store.jobs.set(job.id, job);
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
          const ensuredInstall = this.ensureInstallQueued(job.model, job.install);
          if (ensuredInstall.status === 'failed') {
            job.status = 'failed';
            job.completedAt = new Date().toISOString();
            job.error =
              ensuredInstall.error || `Model install failed for "${job.model}" before job run`;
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
      fs.mkdirSync(checkpointPath, { recursive: true });
      job.logs.push(
        `checkpoint_path_missing_created: ${checkpointPath} (model will auto-download if supported)`
      );
    }
    let pythonPath = state.pythonPath || this.getRuntimeVenvPython(state.runtimePath);
    const pythonProbe = this.probePythonBinaryAuto(pythonPath, ['-c', 'import encodings, sys']);
    if (!pythonProbe.ok) {
      job.logs.push(
        `python_probe_failed: ${pythonPath} (${pythonProbe.error || 'unknown error'}) - recreating venv`
      );
      pythonPath = await this.ensureRuntimeVenvPython(state.runtimePath, state.pythonPath);
    }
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
        env: this.getPythonEnv('with_home'),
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
