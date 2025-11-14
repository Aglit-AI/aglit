import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

import sharp from 'sharp';
import { injectable } from 'tsyringe';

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

    try {
      const payload = await this.buildPayload(params);
      const indexPath = path.join(params.outputDir, 'index.json');
      await fs.promises.writeFile(indexPath, JSON.stringify(payload, null, 2), 'utf8');
      return { indexPath, payload };
    } catch (error) {
      console.warn('⚠️ [ScreenVisionService] Failed to analyze screenshot:', error);
      return null;
    }
  }

  private async buildPayload(params: {
    imagePath: string;
    metadata?: Record<string, unknown>;
  }): Promise<ScreenVisionPayload> {
    const buffer = await fs.promises.readFile(params.imagePath);
    const hash = crypto.createHash('sha256').update(buffer).digest('hex');

    const cached = this.cache.get(hash);
    if (cached) {
      return {
        ...cached,
        metadata: {
          ...(cached.metadata ?? {}),
          ...(params.metadata ?? {}),
        },
      };
    }

    const { width, height } = await this.readDimensions(buffer, params.imagePath);
    const payload: ScreenVisionPayload = {
      version: 1,
      generatedAt: new Date().toISOString(),
      imagePath: params.imagePath,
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
      metadata: params.metadata,
    };

    this.cache.set(hash, payload);
    return payload;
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
