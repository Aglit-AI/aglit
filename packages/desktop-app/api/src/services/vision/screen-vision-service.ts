import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execFile, spawn } from 'child_process';
import * as readline from 'readline';
import { promisify } from 'util';

import { singleton } from 'tsyringe';

import { PathManager } from '../../utils/path-manager';
import { perfLog } from '../../utils/perf-log';
import { getPythonEnv } from '../../utils/python-env';
import { withWindowsHideExecFile, withWindowsHideSpawn } from '../../utils/subprocess';
import { ensureVisionRuntimeInstall } from './vision-runtime-manager';

/**
 * Compact vision element format:
 * - k: kind (optional - if t exists, kind is implicitly "text")
 * - b: bbox as [x, y, width, height] array
 * - t: text content
 * - l: label (for icons/buttons)
 * - c: confidence score for label (optional)
 * - o: original label before analysis (optional)
 * - v: label source/backend (optional)
 */
export interface ScreenVisionElement {
  /** k=kind (optional - if t exists, kind is implicitly "text") */
  k?: string;
  /** b=bbox [x, y, width, height] in pixels */
  b: [number, number, number, number];
  /** t=text content */
  t?: string;
  /** l=label (for icons/buttons) */
  l?: string;
  /** c=confidence score */
  c?: number;
  /** o=original label */
  o?: string;
  /** v=label source/backend */
  v?: string;
}

/**
 * Compact vision payload format:
 * - s: size as [width, height] array
 * - e: elements array
 */
export interface ScreenVisionPayload {
  /** s=size [width, height] in pixels */
  s: [number, number];
  /** e=elements */
  e: ScreenVisionElement[];
}

export interface ScreenVisionResult {
  indexPath: string;
  payload: ScreenVisionPayload;
}

const execFileAsync = promisify(execFile);

function normalizeOcrLang(input?: string): string | undefined {
  if (!input) {
    return undefined;
  }
  const trimmed = input.trim();
  if (!trimmed) {
    return undefined;
  }
  if (trimmed.includes(',')) {
    return trimmed
      .split(',')
      .map(part => part.trim())
      .filter(Boolean)
      .map(part => part.split(/[-_]/)[0])
      .filter(Boolean)
      .join(',');
  }
  const base = trimmed.split(/[-_]/)[0];
  return base || undefined;
}

function isLocalScreenVisionRuntimeEnabled(): boolean {
  return String(process.env.AGLIT_ENABLE_LOCAL_SCREEN_VISION || '').trim() === '1';
}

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
  private workerInitPromise: Promise<NonNullable<typeof this.worker>> | null = null;
  private static readonly dependencyErrorMessage =
    'Screen Vision dependency is not available yet. The app will install it automatically; retry once setup finishes or check logs if it keeps failing.';

  async analyzeScreenshot(params: {
    imagePath: string;
    outputDir: string;
    metadata?: Record<string, unknown>;
    downscaleWidth?: number | null;
  }): Promise<ScreenVisionResult> {
    const analyzeStart = performance.now();
    console.log(
      `[Vision] analyzeScreenshot start (image=${params.imagePath}, outputDir=${params.outputDir})`
    );
    try {
      await fs.promises.mkdir(params.outputDir, { recursive: true });
    } catch (error) {
      throw new Error(
        `Failed to create output directory ${params.outputDir}: ${error instanceof Error ? error.message : error}`
      );
    }

    const originalSize = await this.getImageSize(params.imagePath);
    if (!isLocalScreenVisionRuntimeEnabled()) {
      return await this.writeDisabledPayload(params.outputDir, originalSize);
    }
    const envDownscale = Number(process.env.AGLIT_VISION_DOWNSCALE_WIDTH ?? '');
    const downscaleTarget =
      typeof params.downscaleWidth === 'number'
        ? params.downscaleWidth
        : Number.isFinite(envDownscale) && envDownscale > 0
          ? envDownscale
          : 1280;
    let { sourceImagePath, resizedSize } = await this.prepareSourceImage(
      params.imagePath,
      params.outputDir,
      originalSize,
      downscaleTarget > 0 ? downscaleTarget : null
    );
    if (!fs.existsSync(sourceImagePath)) {
      if (sourceImagePath !== params.imagePath && fs.existsSync(params.imagePath)) {
        console.warn(
          `[Vision] Resized image missing (${sourceImagePath}); falling back to original image.`
        );
        sourceImagePath = params.imagePath;
        resizedSize = originalSize;
      } else {
        throw new Error(`Vision source image missing at ${sourceImagePath}`);
      }
    }

    const buffer = await fs.promises.readFile(sourceImagePath);
    const hash = crypto.createHash('sha256').update(buffer).digest('hex');

    const cached = this.cache.get(hash);
    if (cached) {
      perfLog(`[Perf] Vision cache hit for hash ${hash.substring(0, 8)}`);
      // Deep clone to avoid mutating cache
      const payload: ScreenVisionPayload = JSON.parse(JSON.stringify(cached));
      // Rescale to original coordinates if image was downscaled
      if (originalSize && resizedSize && originalSize.width !== resizedSize.width) {
        this.rescalePayload(payload, originalSize, resizedSize);
      }
      const indexPath = path.join(params.outputDir, 'index.json');
      await fs.promises.writeFile(indexPath, JSON.stringify(payload), 'utf8');
      return { indexPath, payload };
    }

    const detectorStart = performance.now();
    const detectorPayload = await this.runVisionWorker({
      imagePath: sourceImagePath,
      outputDir: params.outputDir,
    });
    perfLog(`[Perf] Vision detector took ${(performance.now() - detectorStart).toFixed(2)}ms`);

    // Cache the raw (unscaled) payload for the resized image
    this.cache.set(hash, JSON.parse(JSON.stringify(detectorPayload)));

    // Rescale to original coordinates if image was downscaled
    if (originalSize && resizedSize && originalSize.width !== resizedSize.width) {
      this.rescalePayload(detectorPayload, originalSize, resizedSize);
    }

    const detectorIndexPath = path.join(params.outputDir, 'index.json');
    await fs.promises.writeFile(detectorIndexPath, JSON.stringify(detectorPayload), 'utf8');
    console.log(
      `[Vision] analyzeScreenshot completed in ${(performance.now() - analyzeStart).toFixed(2)}ms`
    );
    return { indexPath: detectorIndexPath, payload: detectorPayload };
  }

  prewarmWorker(): void {
    if (!isLocalScreenVisionRuntimeEnabled()) {
      return;
    }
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
    if (!isLocalScreenVisionRuntimeEnabled()) {
      throw new Error('Local Screen Vision runtime is disabled.');
    }
    const ready = await ensureVisionRuntimeInstall({ reason: `screen-vision-${reason}` });
    if (!ready) {
      throw new Error(ScreenVisionService.dependencyErrorMessage);
    }
  }

  private async writeDisabledPayload(
    outputDir: string,
    originalSize: { width: number; height: number } | null
  ): Promise<ScreenVisionResult> {
    const payload: ScreenVisionPayload = {
      s: [originalSize?.width ?? 0, originalSize?.height ?? 0],
      e: [],
    };
    const indexPath = path.join(outputDir, 'index.json');
    await fs.promises.writeFile(indexPath, JSON.stringify(payload), 'utf8');
    return { indexPath, payload };
  }

  private async getImageSize(imagePath: string): Promise<{ width: number; height: number } | null> {
    try {
      const { stdout } = await execFileAsync(
        'sips',
        ['-g', 'pixelWidth', '-g', 'pixelHeight', imagePath],
        withWindowsHideExecFile({ encoding: 'utf8' })
      );
      const stdoutText = typeof stdout === 'string' ? stdout : stdout.toString('utf8');
      const widthMatch = stdoutText.match(/pixelWidth: (\d+)/);
      const heightMatch = stdoutText.match(/pixelHeight: (\d+)/);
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
    const resizedFormat = ['png', 'jpg', 'jpeg'].includes(originalFormat) ? originalFormat : 'jpeg';
    const resizedPath = path.join(outputDir, `resized-${baseName}.${resizedFormat}`);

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
      await execFileAsync('sips', args, withWindowsHideExecFile());
      if (!fs.existsSync(resizedPath)) {
        console.warn(
          `[Vision] Downscale output missing (${resizedPath}); falling back to original image.`
        );
        return { sourceImagePath: imagePath, resizedSize: originalSize };
      }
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

    // s = size [width, height]
    payload.s = [original.width, original.height];
    // e = elements
    for (const element of payload.e) {
      if (element.b) {
        // b = bbox [x, y, width, height]
        element.b[0] = Math.round(element.b[0] * scaleX);
        element.b[1] = Math.round(element.b[1] * scaleY);
        element.b[2] = Math.round(element.b[2] * scaleX);
        element.b[3] = Math.round(element.b[3] * scaleY);
      }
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
      const ocrRequested =
        normalizeOcrLang(process.env.AGLIT_VISION_OCR_LANG) ??
        (process.platform === 'win32' ? 'en' : undefined);
      const hasText = workerPayload.e?.some(element => Boolean(element.t));
      if (ocrRequested && !hasText) {
        console.warn('[ScreenVision] OCR requested but worker returned no text; retrying via CLI.');
      } else {
        perfLog('[Perf] Used persistent vision worker');
        return workerPayload;
      }
    }
    perfLog('[Perf] Falling back to CLI vision execution (slow)');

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
    const binDir = process.platform === 'win32' ? 'Scripts' : 'bin';
    const pythonExecutable = process.platform === 'win32' ? 'python.exe' : 'python';
    const venvPythonPath = path.join(
      PathManager.getPythonVenvsPath(),
      'vision',
      binDir,
      pythonExecutable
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
    const venvModelsDir = path.join(PathManager.getPythonVenvsPath(), 'vision', 'models');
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

    const ocrLang =
      normalizeOcrLang(process.env.AGLIT_VISION_OCR_LANG) ??
      (process.platform === 'win32' ? 'en' : undefined);
    if (ocrLang) {
      args.push('--ocr-lang', ocrLang);
    }

    const confidence = process.env.AGLIT_VISION_CONFIDENCE;
    if (confidence) {
      args.push('--confidence', confidence);
    }

    const timeoutMs = Number(process.env.AGLIT_VISION_TIMEOUT_MS ?? 120_000);

    try {
      await execFileAsync(
        pythonExec,
        args,
        withWindowsHideExecFile({
          timeout: timeoutMs,
          env: getPythonEnv(),
        })
      );
      const indexPath = path.join(params.outputDir, 'index.json');
      const raw = await fs.promises.readFile(indexPath, 'utf8');
      const payload = JSON.parse(raw) as ScreenVisionPayload;

      // Verify the payload has elements (e = elements)
      if (!payload.e || payload.e.length === 0) {
        throw new Error('Vision analysis returned no elements');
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

  private async ensureWorker(): Promise<NonNullable<typeof this.worker>> {
    await this.ensureRuntimeReady('worker');

    if (this.worker && !this.worker.process.killed) {
      return this.worker;
    }
    if (this.workerInitPromise) {
      return await this.workerInitPromise;
    }

    this.workerInitPromise = (async () => {
      const scriptOverride = process.env.AGLIT_VISION_SCRIPT;
      const scriptPath = scriptOverride
        ? path.resolve(scriptOverride)
        : PathManager.getDesktopResourcesPath('vision', 'detector.py');

      const binDir = process.platform === 'win32' ? 'Scripts' : 'bin';
      const pythonExecutable = process.platform === 'win32' ? 'python.exe' : 'python';
      const venvPythonPath = path.join(
        PathManager.getPythonVenvsPath(),
        'vision',
        binDir,
        pythonExecutable
      );
      const pythonExec = process.env.AGLIT_VISION_PYTHON ?? venvPythonPath;

      // Determine model path for the server startup
      let modelArgs: string[] = [];
      const modelOverride = process.env.AGLIT_VISION_MODEL;
      if (modelOverride) {
        modelArgs = ['--model', modelOverride];
      } else {
        const venvModelsDir = path.join(PathManager.getPythonVenvsPath(), 'vision', 'models');
        const tinyModelPath = path.join(venvModelsDir, 'yolov8n.pt');
        const dekiModelPath = path.join(venvModelsDir, 'deki-yolo.pt');
        if (fs.existsSync(tinyModelPath)) {
          modelArgs = ['--model', tinyModelPath];
        } else if (fs.existsSync(dekiModelPath)) {
          modelArgs = ['--model', dekiModelPath];
        }
      }

      const spawnStart = performance.now();
      const workerOcrLang =
        normalizeOcrLang(process.env.AGLIT_VISION_OCR_LANG) ??
        (process.platform === 'win32' ? 'en' : undefined);
      const workerArgs = [scriptPath, '--server', ...modelArgs];
      if (workerOcrLang) {
        workerArgs.push('--ocr-lang', workerOcrLang);
      }
      console.log(`[Vision] Spawning worker using ${pythonExec} ${scriptPath}`);
      const child = spawn(
        pythonExec,
        workerArgs,
        withWindowsHideSpawn({
          env: getPythonEnv(),
          stdio: ['pipe', 'pipe', 'pipe'],
        })
      );
      perfLog(
        `[Perf] Vision worker spawn call took ${(performance.now() - spawnStart).toFixed(0)}ms`
      );

      const stdoutStream = child.stdout;
      const stderrStream = child.stderr;
      if (!stdoutStream || !stderrStream) {
        throw new Error('Vision worker streams unavailable');
      }

      // Capture stderr for debugging - Python errors would otherwise be silent
      stderrStream.on('data', (data: Buffer) => {
        const msg = data.toString().trim();
        if (msg) {
          console.log(`[Vision:stderr] ${msg}`);
        }
      });

      const rl = readline.createInterface({ input: stdoutStream });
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
        }, 120_000); // 120s timeout for cold starts (PyTorch + EasyOCR imports can take 60s+)

        const onLine = (line: string) => {
          try {
            const parsed = JSON.parse(line);
            if (parsed.status === 'ready') {
              clearTimeout(readyTimeout);
              rl.off('line', onLine);
              console.log(
                `[Vision] Worker ready (detector_loaded=${Boolean(
                  parsed.detector_loaded
                )}, ocr_loaded=${Boolean(parsed.ocr_loaded)})`
              );
              perfLog(
                `[Perf] Vision worker cold start (model load) took ${(performance.now() - workerStartTime).toFixed(0)}ms`
              );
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

      const workerHandle = {
        process: child as import('child_process').ChildProcessWithoutNullStreams,
        reader: rl,
        pending,
      };
      this.worker = workerHandle;
      return workerHandle;
    })();

    try {
      return await this.workerInitPromise;
    } finally {
      this.workerInitPromise = null;
    }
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
        const venvModelsDir = path.join(PathManager.getPythonVenvsPath(), 'vision', 'models');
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
        ocr_lang:
          normalizeOcrLang(process.env.AGLIT_VISION_OCR_LANG) ??
          (process.platform === 'win32' ? 'en' : undefined),
        model: modelPath,
      };
      console.log(
        `[Vision] Dispatching request ${requestId} to worker (image=${params.imagePath})`
      );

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
      perfLog(
        `[Perf] Vision worker inference took ${(performance.now() - requestStart).toFixed(0)}ms`
      );
      return result;
    } catch (error) {
      return null;
    }
  }
}
