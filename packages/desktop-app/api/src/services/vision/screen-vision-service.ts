import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execFile } from 'child_process';
import { promisify } from 'util';

import sharp from 'sharp';
import { injectable } from 'tsyringe';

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

@injectable()
export class ScreenVisionService {
  private cache = new Map<string, ScreenVisionPayload>();

  async analyzeScreenshot(params: {
    imagePath: string;
    outputDir: string;
    metadata?: Record<string, unknown>;
  }): Promise<ScreenVisionResult | null> {
    try {
      await fs.promises.mkdir(params.outputDir, { recursive: true });
    } catch (error) {
      console.warn('⚠️ [ScreenVisionService] Failed to ensure output directory:', error);
      return null;
    }

    const buffer = await fs.promises.readFile(params.imagePath);
    const hash = crypto.createHash('sha256').update(buffer).digest('hex');

    const cached = this.cache.get(hash);
    if (cached) {
      const merged = this.mergeMetadata(cached, params.metadata);
      const indexPath = path.join(params.outputDir, 'index.json');
      await fs.promises.writeFile(indexPath, JSON.stringify(merged, null, 2), 'utf8');
      return { indexPath, payload: merged };
    }

    const detectorPayload = await this.runVisionWorker({
      imagePath: params.imagePath,
      outputDir: params.outputDir,
      metadata: params.metadata,
    });

    if (detectorPayload) {
      const payloadForCache = this.stripMetadata(detectorPayload);
      this.cache.set(hash, payloadForCache);
      const merged = this.mergeMetadata(payloadForCache, params.metadata);
      const detectorIndexPath = path.join(params.outputDir, 'index.json');
      await fs.promises.writeFile(detectorIndexPath, JSON.stringify(merged, null, 2), 'utf8');
      return { indexPath: detectorIndexPath, payload: merged };
    }

    const fallbackPayload = await this.buildFallbackPayload(
      buffer,
      params.imagePath,
      params.metadata
    );
    this.cache.set(hash, this.stripMetadata(fallbackPayload));
    const fallbackIndexPath = path.join(params.outputDir, 'index.json');
    await fs.promises.writeFile(
      fallbackIndexPath,
      JSON.stringify(fallbackPayload, null, 2),
      'utf8'
    );
    return { indexPath: fallbackIndexPath, payload: fallbackPayload };
  }

  private async runVisionWorker(params: {
    imagePath: string;
    outputDir: string;
    metadata?: Record<string, unknown>;
  }): Promise<ScreenVisionPayload | null> {
    const scriptOverride = process.env.AGLIT_VISION_SCRIPT;
    const scriptPath = scriptOverride
      ? path.resolve(scriptOverride)
      : PathManager.getDesktopResourcesPath('vision', 'detector.py');

    if (!fs.existsSync(scriptPath)) {
      console.warn(`⚠️ [ScreenVisionService] Detector script not found at ${scriptPath}`);
      return null;
    }

    // Use venv Python if available, fall back to system Python
    const venvPythonPath = path.join(
      os.homedir(),
      '.aglit-ai',
      'python-venvs',
      'vision',
      'bin',
      'python'
    );
    const pythonExec =
      process.env.AGLIT_VISION_PYTHON ??
      (fs.existsSync(venvPythonPath) ? venvPythonPath : 'python3');
    const metadataPath = path.join(params.outputDir, 'vision-metadata.json');
    const metadataPayload =
      params.metadata && Object.keys(params.metadata).length > 0 ? params.metadata : {};

    try {
      await fs.promises.writeFile(metadataPath, JSON.stringify(metadataPayload, null, 2), 'utf8');
    } catch (error) {
      console.warn('⚠️ [ScreenVisionService] Failed to write metadata stub for detector:', error);
      return null;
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

    const modelOverride = process.env.AGLIT_VISION_MODEL;
    if (modelOverride) {
      args.push('--model', modelOverride);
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
      return JSON.parse(raw) as ScreenVisionPayload;
    } catch (error) {
      console.warn('⚠️ [ScreenVisionService] Vision detector failed:', error);
      return null;
    } finally {
      fs.promises.unlink(metadataPath).catch(() => undefined);
    }
  }

  private async buildFallbackPayload(
    buffer: Buffer,
    imagePath: string,
    metadata?: Record<string, unknown>
  ): Promise<ScreenVisionPayload> {
    const { width, height } = await this.readDimensions(buffer, imagePath);
    return {
      version: 1,
      generatedAt: new Date().toISOString(),
      imagePath,
      imageSize: { width, height },
      elements: [],
      ocrSummary: {
        text: null,
        engine: null,
        notes: ['OCR pipeline not yet configured.'],
      },
      analysisSummary: {
        status: 'pending',
        notes: ['Vision analysis placeholder. Integrate YOLO + OCR to populate elements.'],
      },
      metadata,
    };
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

  private async readDimensions(
    buffer: Buffer,
    imagePath: string
  ): Promise<{ width: number; height: number }> {
    try {
      const meta = await sharp(buffer).metadata();
      if (typeof meta.width === 'number' && typeof meta.height === 'number') {
        return { width: meta.width, height: meta.height };
      }
    } catch (error) {
      console.warn(
        `⚠️ [ScreenVisionService] Failed to read image metadata for ${imagePath}:`,
        error
      );
    }
    return { width: 0, height: 0 };
  }
}
