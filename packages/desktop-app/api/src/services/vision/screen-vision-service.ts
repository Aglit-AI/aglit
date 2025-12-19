import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execFile, spawn } from 'child_process';
import * as readline from 'readline';
import { promisify } from 'util';

import { singleton } from 'tsyringe';

import { PathManager } from '../../utils/path-manager';
import { ensureVisionRuntimeInstall } from './vision-runtime-manager';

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
  private prewarmTriggered = false;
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
  private static readonly dependencyErrorMessage =
    'Screen Vision dependency is not available yet. The app will install it automatically; retry once setup finishes or check logs if it keeps failing.';

  async analyzeScreenshot(params: {
    imagePath: string;
    outputDir: string;
    metadata?: Record<string, unknown>;
  }): Promise<ScreenVisionResult> {
    const analyzeStart = performance.now();
    console.log(
      `[Vision] analyzeScreenshot start (image=${params.imagePath}, outputDir=${params.outputDir})`
    );
    const originalSize = await this.getImageSize(params.imagePath);
    const downscaleTarget =
      Number(process.env.AGLIT_VISION_DOWNSCALE_WIDTH ?? '') || 1280;
    const { sourceImagePath, resizedSize } = await this.prepareSourceImage(
      params.imagePath,
      params.outputDir,
      originalSize,
      downscaleTarget > 0 ? downscaleTarget : null
    );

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
      console.log(`[Perf] Vision cache hit for hash ${hash.substring(0, 8)}`);
      const merged = this.mergeMetadata(cached, params.metadata);
      // If cached payload has bboxes in resized coordinates (which it should, as cache key is resized image hash),
      // we might need to rescaling again if we want correct output?
      // Actually, if we cache the RESIZED payload, we should rescale it before returning every time,
      // OR we cache the rescaled payload if the hash key included the original dimensions (it doesn't).
      // The hash is of the RESIZED image. So the cached payload matches the RESIZED image.
      // So we MUST rescale it to match the ORIGINAL image requested in this call.
      if (originalSize && resizedSize && originalSize.width !== resizedSize.width) {
        this.rescalePayload(merged, originalSize, resizedSize);
      }
      const indexPath = path.join(params.outputDir, 'index.json');
      await fs.promises.writeFile(indexPath, JSON.stringify(merged, null, 2), 'utf8');
      return { indexPath, payload: merged };
    }

    const detectorStart = performance.now();
    const detectorPayload = await this.runVisionWorker({
      imagePath: sourceImagePath,
      outputDir: params.outputDir,
      metadata: params.metadata,
    });
    console.log(`[Perf] Vision detector took ${(performance.now() - detectorStart).toFixed(2)}ms`);

    const payloadForCache = this.stripMetadata(detectorPayload);
    // Cache the raw (unscaled) payload for the resized image
    this.cache.set(hash, JSON.parse(JSON.stringify(payloadForCache))); 

    const merged = this.mergeMetadata(payloadForCache, params.metadata);
    
    if (originalSize && resizedSize && originalSize.width !== resizedSize.width) {
      this.rescalePayload(merged, originalSize, resizedSize);
    }

    const detectorIndexPath = path.join(params.outputDir, 'index.json');
    await fs.promises.writeFile(detectorIndexPath, JSON.stringify(merged, null, 2), 'utf8');
    console.log(
      `[Vision] analyzeScreenshot completed in ${(performance.now() - analyzeStart).toFixed(2)}ms`
    );
    return { indexPath: detectorIndexPath, payload: merged };
  }

  prewarmWorker(): void {
    if (this.prewarmTriggered) {
      return;
    }
    this.prewarmTriggered = true;
    this.ensureWorker()
      .then(() => console.log('[Vision] Worker prewarmed and ready'))
      .catch(error => {
        this.prewarmTriggered = false;
        console.warn('[Vision] Failed to prewarm worker:', error);
      });
  }

  private async ensureRuntimeReady(reason: string): Promise<void> {
    const ready = await ensureVisionRuntimeInstall({ reason: `screen-vision-${reason}` });
    if (!ready) {
      throw new Error(ScreenVisionService.dependencyErrorMessage);
    }
  }

  private async getImageSize(imagePath: string): Promise<{ width: number; height: number } | null> {
    try {
      const { stdout } = await execFileAsync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', imagePath]);
      const widthMatch = stdout.match(/pixelWidth: (\d+)/);
      const heightMatch = stdout.match(/pixelHeight: (\d+)/);
      if (widthMatch && heightMatch) {
        return {
          width: parseInt(widthMatch[1], 10),
          height: parseInt(heightMatch[1], 10),
        };
      }
    } catch {
      return null;
    }
    return null;
  }

  private async prepareSourceImage(
    imagePath: string,
    outputDir: string,
    originalSize: { width: number; height: number } | null,
    targetWidth: number | null
  ): Promise<{ sourceImagePath: string; resizedSize: { width: number; height: number } | null }> {
    if (!originalSize || !targetWidth || originalSize.width <= targetWidth) {
      return { sourceImagePath: imagePath, resizedSize: originalSize };
    }

    const scale = targetWidth / originalSize.width;
    const targetHeight = Math.max(1, Math.round(originalSize.height * scale));
    const baseName = path.basename(imagePath, path.extname(imagePath));
    const originalFormat = path.extname(imagePath).replace('.', '').toLowerCase();
    const resizedFormat = ['png', 'jpg', 'jpeg'].includes(originalFormat)
      ? originalFormat
      : 'jpeg';
    const resizedPath = path.join(
      outputDir,
      `resized-${baseName}.${resizedFormat}`
    );

    try {
      const args = [
        '-s',
        'format',
        resizedFormat,
        '-Z',
        String(targetWidth),
        '--out',
        resizedPath,
        imagePath,
      ];
      await execFileAsync('sips', args);
      return {
        sourceImagePath: resizedPath,
        resizedSize: { width: targetWidth, height: targetHeight },
      };
    } catch (error) {
      console.warn('[Vision] Failed to downscale screenshot, falling back to original:', error);
      return { sourceImagePath: imagePath, resizedSize: originalSize };
    }
  }

  private rescalePayload(
    payload: ScreenVisionPayload,
    original: { width: number; height: number },
    resized: { width: number; height: number }
  ): void {
    if (resized.width === 0 || resized.height === 0) return;
    const scaleX = original.width / resized.width;
    const scaleY = original.height / resized.height;

    payload.imageSize = { width: original.width, height: original.height };
    for (const element of payload.elements) {
      if (element.bbox) {
        element.bbox.x = Math.round(element.bbox.x * scaleX);
        element.bbox.y = Math.round(element.bbox.y * scaleY);
        element.bbox.width = Math.round(element.bbox.width * scaleX);
        element.bbox.height = Math.round(element.bbox.height * scaleY);
      }
      // normalizedBBox should be resolution-independent, so no change needed
    }
  }

  private async runVisionWorker(params: {
    imagePath: string;
    outputDir: string;
    metadata?: Record<string, unknown>;
  }): Promise<ScreenVisionPayload> {
    await this.ensureRuntimeReady('service');

    // Prefer persistent worker to avoid cold-start latency
    const workerPayload = await this.runWithPersistentWorker(params).catch(err => {
      console.warn('[ScreenVision] Persistent worker failed, falling back to CLI:', err);
      return null;
    });
    if (workerPayload) {
      console.log('[Perf] Used persistent vision worker');
      return workerPayload;
    }
    console.log('[Perf] Falling back to CLI vision execution (slow)');

    const scriptOverride = process.env.AGLIT_VISION_SCRIPT;
    let scriptPath: string;
    try {
      scriptPath = scriptOverride
        ? path.resolve(scriptOverride)
        : PathManager.getDesktopResourcesPath('vision', 'detector.py');
    } catch (error) {
      throw new Error(
        `Vision detector script not found. The app should auto-install Screen Vision; retry after setup. Error: ${
          error instanceof Error ? error.message : error
        }`
      );
    }

    if (!fs.existsSync(scriptPath)) {
      throw new Error(
        `Vision detector script not found at ${scriptPath}. Screen Vision should auto-install; retry after setup completes.`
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
        `Vision Python environment not found at ${venvPythonPath}. Screen Vision should auto-install; retry after setup completes.`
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
      const tinyModelPath = path.join(venvModelsDir, 'yolov8n.pt');
      const dekiModelPath = path.join(venvModelsDir, 'deki-yolo.pt');
      if (fs.existsSync(tinyModelPath)) {
        modelPath = tinyModelPath;
      } else if (fs.existsSync(dekiModelPath)) {
        modelPath = dekiModelPath;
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
        `Vision detector failed: ${errorMessage}. Screen Vision should auto-install automatically; check logs if this keeps happening.`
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
    await this.ensureRuntimeReady('worker');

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
      const tinyModelPath = path.join(venvModelsDir, 'yolov8n.pt');
      const dekiModelPath = path.join(venvModelsDir, 'deki-yolo.pt');
      if (fs.existsSync(tinyModelPath)) {
        modelArgs = ['--model', tinyModelPath];
      } else if (fs.existsSync(dekiModelPath)) {
        modelArgs = ['--model', dekiModelPath];
      }
    }

    const spawnStart = performance.now();
    console.log(`[Vision] Spawning worker using ${pythonExec} ${scriptPath}`);
    const child = spawn(pythonExec, [scriptPath, '--server', ...modelArgs], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    console.log(`[Perf] Vision worker spawn call took ${(performance.now() - spawnStart).toFixed(0)}ms`);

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
    const workerStartTime = performance.now();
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
            console.log(`[Perf] Vision worker cold start (model load) took ${(performance.now() - workerStartTime).toFixed(0)}ms`);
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
          console.log(`[Vision] Worker response received for ${requestId}`);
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
      const ensureStart = performance.now();
      const worker = await this.ensureWorker();
      console.log(
        `[Vision] ensureWorker took ${(performance.now() - ensureStart).toFixed(2)}ms (pending=${worker.pending.size})`
      );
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
        const tinyModelPath = path.join(venvModelsDir, 'yolov8n.pt');
        const dekiModelPath = path.join(venvModelsDir, 'deki-yolo.pt');
        if (fs.existsSync(tinyModelPath)) {
          modelPath = tinyModelPath;
        } else if (fs.existsSync(dekiModelPath)) {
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
      console.log(`[Vision] Dispatching request ${requestId} to worker (image=${params.imagePath})`);

      await fs.promises.mkdir(params.outputDir, { recursive: true });

      const requestStart = performance.now();
      const promise = new Promise<ScreenVisionPayload>((resolve, reject) => {
        const timeoutMs = Number(process.env.AGLIT_VISION_TIMEOUT_MS ?? 120_000);
        const timeout = setTimeout(() => {
          worker.pending.delete(requestId);
          reject(new Error('Vision worker timeout'));
        }, timeoutMs);
        worker.pending.set(requestId, { resolve, reject, timeout });
      });

      worker.process.stdin.write(`${JSON.stringify(request)}\n`);
      const result = await promise;
      console.log(`[Perf] Vision worker inference took ${(performance.now() - requestStart).toFixed(0)}ms`);
      return result;
    } catch (error) {
      return null;
    }
  }
}
