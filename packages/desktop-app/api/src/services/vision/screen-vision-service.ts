import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execFile, spawn } from 'child_process';
import * as readline from 'readline';
import { promisify } from 'util';

import { singleton } from 'tsyringe';

import { PathManager } from '../../utils/path-manager';

export interface ScreenVisionElement {
  id: string;
  type: string;
  bbox: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  normalizedBBox: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  confidence?: number;
  text?: string | null;
  iconLabel?: string | null;
  source: 'detector' | 'ocr' | 'placeholder';
}

export interface ScreenVisionPayload {
  version: number;
  generatedAt: string;
  imagePath: string;
  imageSize: {
    width: number;
    height: number;
  };
  elements: ScreenVisionElement[];
  ocrSummary?: {
    text?: string | null;
    engine?: string | null;
    notes?: string[];
  };
  analysisSummary: {
    status: 'pending' | 'complete' | 'error';
    notes: string[];
  };
  metadata?: Record<string, unknown>;
}

export interface ScreenVisionResult {
  indexPath: string;
  payload: ScreenVisionPayload;
}

const execFileAsync = promisify(execFile);

@singleton()
export class ScreenVisionService {
  private cache = new Map<string, ScreenVisionPayload>();
  private worker: {
    process: import('child_process').ChildProcessWithoutNullStreams;
    reader: readline.Interface;
    pending: Map<
      string,
      {
        resolve: (value: ScreenVisionPayload) => void;
        reject: (error: Error) => void;
        timeout: NodeJS.Timeout;
      }
    >;
  } | null = null;

  /**
   * Downscale very large screenshots before vision to reduce latency.
   * Falls back to the original image if resizing fails.
   */
  private async prepareVisionImage(imagePath: string): Promise<string> {
    try {
      const stat = await fs.promises.stat(imagePath);
      // Skip resize for small images (<1MB) to avoid extra work
      if (stat.size < 1_000_000) {
        return imagePath;
      }

      const resizedPath = path.join(
        os.tmpdir(),
        `aglit-vision-${Date.now()}-${path.basename(imagePath)}`
      );

      // Use macOS `sips` if available for a quick downscale to max 1000px
      await execFileAsync('sips', ['-Z', '1000', imagePath, '--out', resizedPath], {
        timeout: 5_000,
      });

      const resizedStat = await fs.promises.stat(resizedPath).catch(() => null);
      if (resizedStat && resizedStat.size > 0) {
        return resizedPath;
      }
    } catch (error) {
      console.warn('⚠️ [ScreenVision] Image resizing failed, falling back to original:', error);
      // fall back to original
    }
    return imagePath;
  }

  async analyzeScreenshot(params: {
    imagePath: string;
    outputDir: string;
    metadata?: Record<string, unknown>;
  }): Promise<ScreenVisionResult> {
    const sourceImagePath = await this.prepareVisionImage(params.imagePath);

    try {
      await fs.promises.mkdir(params.outputDir, { recursive: true });
    } catch (error) {
      throw new Error(
        `Failed to create output directory ${params.outputDir}: ${error instanceof Error ? error.message : error}`
      );
    }

    const buffer = await fs.promises.readFile(sourceImagePath);
    const hash = crypto.createHash('sha256').update(buffer).digest('hex');

    const cached = this.cache.get(hash);
    if (cached) {
      const merged = this.mergeMetadata(cached, params.metadata);
      const indexPath = path.join(params.outputDir, 'index.json');
      await fs.promises.writeFile(indexPath, JSON.stringify(merged, null, 2), 'utf8');
      return { indexPath, payload: merged };
    }

    const detectorPayload = await this.runVisionWorker({
      imagePath: sourceImagePath,
      outputDir: params.outputDir,
      metadata: params.metadata,
    });

    const payloadForCache = this.stripMetadata(detectorPayload);
    this.cache.set(hash, payloadForCache);
    const merged = this.mergeMetadata(payloadForCache, params.metadata);
    const detectorIndexPath = path.join(params.outputDir, 'index.json');
    await fs.promises.writeFile(detectorIndexPath, JSON.stringify(merged, null, 2), 'utf8');
    return { indexPath: detectorIndexPath, payload: merged };
  }

  private async runVisionWorker(params: {
    imagePath: string;
    outputDir: string;
    metadata?: Record<string, unknown>;
  }): Promise<ScreenVisionPayload> {
    // Prefer persistent worker to avoid cold-start latency
    const workerPayload = await this.runWithPersistentWorker(params).catch(() => null);
    if (workerPayload) {
      return workerPayload;
    }

    const scriptOverride = process.env.AGLIT_VISION_SCRIPT;
    let scriptPath: string;
    try {
      scriptPath = scriptOverride
        ? path.resolve(scriptOverride)
        : PathManager.getDesktopResourcesPath('vision', 'detector.py');
    } catch (error) {
      throw new Error(
        `Vision detector script not found. Please install the Screen Vision dependency from Settings → Dependencies. Error: ${error instanceof Error ? error.message : error}`
      );
    }

    if (!fs.existsSync(scriptPath)) {
      throw new Error(
        `Vision detector script not found at ${scriptPath}. Please install the Screen Vision dependency from Settings → Dependencies.`
      );
    }

    // Use venv Python - require it to be installed
    const venvPythonPath = path.join(
      os.homedir(),
      '.aglit-ai',
      'python-venvs',
      'vision',
      'bin',
      'python'
    );

    if (!fs.existsSync(venvPythonPath)) {
      throw new Error(
        `Vision Python environment not found at ${venvPythonPath}. Please install the Screen Vision dependency from Settings → Dependencies.`
      );
    }

    const pythonExec = process.env.AGLIT_VISION_PYTHON ?? venvPythonPath;
    const metadataPath = path.join(params.outputDir, 'vision-metadata.json');
    const metadataPayload =
      params.metadata && Object.keys(params.metadata).length > 0 ? params.metadata : {};

    try {
      await fs.promises.writeFile(metadataPath, JSON.stringify(metadataPayload, null, 2), 'utf8');
    } catch (error) {
      throw new Error(
        `Failed to write metadata for vision detector: ${error instanceof Error ? error.message : error}`
      );
    }

    const args = [
      scriptPath,
      '--image',
      params.imagePath,
      '--output',
      params.outputDir,
      '--metadata',
      metadataPath,
    ];

    // Prefer the trained UI detector model packaged with the vision venv
    const venvModelsDir = path.join(os.homedir(), '.aglit-ai', 'python-venvs', 'vision', 'models');
    const modelOverride = process.env.AGLIT_VISION_MODEL;
    let modelPath: string | undefined;
    if (modelOverride) {
      modelPath = modelOverride;
    } else {
      // Look for deki-yolo.pt first (trained UI detector), then fallback to yolov8n.pt
      const dekiModelPath = path.join(venvModelsDir, 'deki-yolo.pt');
      const yoloModelPath = path.join(venvModelsDir, 'yolov8n.pt');
      if (fs.existsSync(dekiModelPath)) {
        modelPath = dekiModelPath;
      } else if (fs.existsSync(yoloModelPath)) {
        modelPath = yoloModelPath;
      }
    }
    if (modelPath) {
      args.push('--model', modelPath);
    }

    const ocrLang = process.env.AGLIT_VISION_OCR_LANG;
    if (ocrLang) {
      args.push('--ocr-lang', ocrLang);
    }

    const confidence = process.env.AGLIT_VISION_CONFIDENCE;
    if (confidence) {
      args.push('--confidence', confidence);
    }

    const timeoutMs = Number(process.env.AGLIT_VISION_TIMEOUT_MS ?? 120_000);

    try {
      await execFileAsync(pythonExec, args, { timeout: timeoutMs });
      const indexPath = path.join(params.outputDir, 'index.json');
      const raw = await fs.promises.readFile(indexPath, 'utf8');
      const payload = JSON.parse(raw) as ScreenVisionPayload;

      // Verify the payload has actual elements (not just placeholders)
      if (payload.analysisSummary?.status === 'error') {
        throw new Error(
          `Vision analysis failed: ${payload.analysisSummary.notes?.join(', ') || 'Unknown error'}`
        );
      }

      return payload;
    } catch (error) {
      // Clean up metadata file on error
      fs.promises.unlink(metadataPath).catch(() => undefined);

      if (error instanceof Error && error.message.includes('Vision analysis failed')) {
        throw error;
      }

      const errorMessage = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Vision detector failed: ${errorMessage}. Ensure the Screen Vision dependency is installed from Settings → Dependencies.`
      );
    } finally {
      fs.promises.unlink(metadataPath).catch(() => undefined);
    }
  }

  private mergeMetadata(
    payload: ScreenVisionPayload,
    metadata?: Record<string, unknown>
  ): ScreenVisionPayload {
    if (!metadata || Object.keys(metadata).length === 0) {
      return payload;
    }
    return {
      ...payload,
      metadata: {
        ...(payload.metadata ?? {}),
        ...metadata,
      },
    };
  }

  private stripMetadata(payload: ScreenVisionPayload): ScreenVisionPayload {
    if (!payload.metadata || Object.keys(payload.metadata).length === 0) {
      return payload;
    }
    return {
      ...payload,
      metadata: undefined,
    };
  }

  private async ensureWorker(): Promise<NonNullable<typeof this.worker>> {
    if (this.worker && !this.worker.process.killed) {
      return this.worker;
    }

    const scriptOverride = process.env.AGLIT_VISION_SCRIPT;
    const scriptPath = scriptOverride
      ? path.resolve(scriptOverride)
      : PathManager.getDesktopResourcesPath('vision', 'detector.py');

    const venvPythonPath = path.join(
      os.homedir(),
      '.aglit-ai',
      'python-venvs',
      'vision',
      'bin',
      'python'
    );
    const pythonExec = process.env.AGLIT_VISION_PYTHON ?? venvPythonPath;

    // Determine model path for the server startup
    let modelArgs: string[] = [];
    const modelOverride = process.env.AGLIT_VISION_MODEL;
    if (modelOverride) {
      modelArgs = ['--model', modelOverride];
    } else {
      const venvModelsDir = path.join(
        os.homedir(),
        '.aglit-ai',
        'python-venvs',
        'vision',
        'models'
      );
      const dekiModelPath = path.join(venvModelsDir, 'deki-yolo.pt');
      if (fs.existsSync(dekiModelPath)) {
        modelArgs = ['--model', dekiModelPath];
      }
    }

    const child = spawn(pythonExec, [scriptPath, '--server', ...modelArgs], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const rl = readline.createInterface({ input: child.stdout });
    const pending = new Map<
      string,
      {
        resolve: (value: ScreenVisionPayload) => void;
        reject: (error: Error) => void;
        timeout: NodeJS.Timeout;
      }
    >();

    // Wait for the "ready" signal before considering the worker available
    const readyPromise = new Promise<void>((resolve, reject) => {
      const readyTimeout = setTimeout(() => {
        reject(new Error('Vision worker startup timeout (models failed to load)'));
      }, 60_000); // 60s timeout for model loading

      const onLine = (line: string) => {
        try {
          const parsed = JSON.parse(line);
          if (parsed.status === 'ready') {
            clearTimeout(readyTimeout);
            rl.off('line', onLine);
            resolve();
          }
        } catch {
          // Ignore non-JSON lines during startup
        }
      };
      rl.on('line', onLine);

      child.on('exit', code => {
        clearTimeout(readyTimeout);
        reject(new Error(`Vision worker exited during startup with code ${code}`));
      });
    });

    // After ready, set up the normal line handler for requests
    readyPromise.then(() => {
      rl.on('line', line => {
        try {
          const parsed = JSON.parse(line);
          const requestId = parsed.id as string | undefined;
          if (!requestId || !pending.has(requestId)) {
            return;
          }
          const entry = pending.get(requestId)!;
          pending.delete(requestId);
          clearTimeout(entry.timeout);
          if (parsed.status === 'error') {
            entry.reject(new Error(parsed.error || 'Vision worker error'));
            return;
          }
          const indexPath = parsed.indexPath as string | undefined;
          if (!indexPath) {
            entry.reject(new Error('Vision worker response missing indexPath'));
            return;
          }
          fs.readFile(indexPath, 'utf8', (err, data) => {
            if (err) {
              entry.reject(err);
              return;
            }
            try {
              const payload = JSON.parse(data) as ScreenVisionPayload;
              entry.resolve(payload);
            } catch (parseErr: any) {
              entry.reject(parseErr);
            }
          });
        } catch {
          // Ignore malformed lines
        }
      });
    });

    child.on('exit', () => {
      for (const [, entry] of pending) {
        clearTimeout(entry.timeout);
        entry.reject(new Error('Vision worker exited'));
      }
      pending.clear();
      this.worker = null;
    });

    // Wait for the worker to be ready before returning
    await readyPromise;

    this.worker = { process: child, reader: rl, pending };
    return this.worker;
  }

  private async runWithPersistentWorker(params: {
    imagePath: string;
    outputDir: string;
    metadata?: Record<string, unknown>;
  }): Promise<ScreenVisionPayload | null> {
    try {
      const worker = await this.ensureWorker();
      const requestId = crypto.randomUUID();

      // Determine model path - prefer deki-yolo.pt if available
      let modelPath = process.env.AGLIT_VISION_MODEL;
      if (!modelPath) {
        const venvModelsDir = path.join(
          os.homedir(),
          '.aglit-ai',
          'python-venvs',
          'vision',
          'models'
        );
        const dekiModelPath = path.join(venvModelsDir, 'deki-yolo.pt');
        if (fs.existsSync(dekiModelPath)) {
          modelPath = dekiModelPath;
        }
      }

      const request = {
        id: requestId,
        image: params.imagePath,
        output: params.outputDir,
        metadata: params.metadata ?? {},
        confidence: process.env.AGLIT_VISION_CONFIDENCE,
        ocr_lang: process.env.AGLIT_VISION_OCR_LANG,
        model: modelPath,
      };

      await fs.promises.mkdir(params.outputDir, { recursive: true });

      const promise = new Promise<ScreenVisionPayload>((resolve, reject) => {
        const timeoutMs = Number(process.env.AGLIT_VISION_TIMEOUT_MS ?? 120_000);
        const timeout = setTimeout(() => {
          worker.pending.delete(requestId);
          reject(new Error('Vision worker timeout'));
        }, timeoutMs);
        worker.pending.set(requestId, { resolve, reject, timeout });
      });

      worker.process.stdin.write(`${JSON.stringify(request)}\n`);
      return await promise;
    } catch (error) {
      return null;
    }
  }
}
