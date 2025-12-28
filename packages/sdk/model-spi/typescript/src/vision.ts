/**
 * Vision Analysis SPI types
 */

import type { ImageInput, ImageFormat, VisionTask } from './types';

// =============================================================================
// Vision Request/Response Types
// =============================================================================

/**
 * Vision analysis request (POST /v1/vision/analyze)
 */
export interface VisionAnalyzeRequest {
  /** Images to analyze */
  images: ImageInput[];
  /** Vision model to use */
  modelId?: string;
  /** Analysis task type */
  task?: VisionTask;
  /** Custom prompt for analysis */
  prompt?: string;
  /** Output language */
  language?: string;
  /** Level of detail in analysis */
  detailLevel?: 'low' | 'medium' | 'high';
  /** Output format */
  outputFormat?: 'text' | 'json' | 'structured';
}

/**
 * Vision analysis response
 */
export interface VisionAnalyzeResponse {
  results: VisionResult[];
}

/**
 * Individual image analysis result
 */
export interface VisionResult {
  /** Index of the analyzed image */
  imageIndex?: number;
  /** Image description (for describe task) */
  description?: string;
  /** Extracted text (for OCR task) */
  text?: string;
  /** Detected objects (for detect task) */
  objects?: DetectedObject[];
  /** Classification labels (for classify task) */
  labels?: ClassificationLabel[];
  /** Structured output (for custom prompts) */
  structured?: Record<string, unknown>;
}

/**
 * Detected object with bounding box
 */
export interface DetectedObject {
  label: string;
  confidence: number;
  boundingBox: BoundingBox;
}

/**
 * Normalized bounding box (0-1 coordinates)
 */
export interface BoundingBox {
  /** Left coordinate (0-1) */
  x: number;
  /** Top coordinate (0-1) */
  y: number;
  /** Width (0-1) */
  width: number;
  /** Height (0-1) */
  height: number;
}

/**
 * Classification label with confidence
 */
export interface ClassificationLabel {
  label: string;
  confidence: number;
}

// =============================================================================
// Vision Provider Interface
// =============================================================================

/**
 * Interface that Vision providers must implement
 */
export interface VisionProvider {
  /**
   * Analyze images
   * @param request - Vision analysis request
   * @returns Analysis results
   */
  analyze(request: VisionAnalyzeRequest): Promise<VisionAnalyzeResponse>;

  /**
   * Analyze a single image from buffer
   * @param image - Image buffer
   * @param mimeType - Image MIME type
   * @param options - Analysis options
   * @returns Analysis result
   */
  analyzeBuffer(
    image: Buffer,
    mimeType: string,
    options?: Partial<Omit<VisionAnalyzeRequest, 'images'>>
  ): Promise<VisionResult>;

  /**
   * Describe image content
   * @param image - Image input
   * @param prompt - Optional custom prompt
   * @returns Description text
   */
  describe(image: ImageInput, prompt?: string): Promise<string>;

  /**
   * Extract text from image (OCR)
   * @param image - Image input
   * @returns Extracted text
   */
  extractText(image: ImageInput): Promise<string>;

  /**
   * Detect objects in image
   * @param image - Image input
   * @returns Detected objects with bounding boxes
   */
  detectObjects(image: ImageInput): Promise<DetectedObject[]>;

  /**
   * Classify image
   * @param image - Image input
   * @returns Classification labels
   */
  classify(image: ImageInput): Promise<ClassificationLabel[]>;
}

// =============================================================================
// Vision Utility Types
// =============================================================================

/**
 * Common MIME types for images
 */
export const IMAGE_MIME_TYPES = {
  JPEG: 'image/jpeg',
  PNG: 'image/png',
  GIF: 'image/gif',
  WEBP: 'image/webp',
  BMP: 'image/bmp',
} as const;

/**
 * Default vision configuration
 */
export const DEFAULT_VISION_CONFIG = {
  task: 'describe' as VisionTask,
  detailLevel: 'medium' as const,
  outputFormat: 'text' as const,
};

/**
 * Helper to create ImageInput from URL
 */
export function imageFromUrl(url: string, mimeType?: string): ImageInput {
  return { url, mimeType };
}

/**
 * Helper to create ImageInput from base64
 */
export function imageFromBase64(base64: string, mimeType: string): ImageInput {
  return { base64, mimeType };
}

/**
 * Helper to create ImageInput from file path
 */
export function imageFromPath(path: string, mimeType?: string): ImageInput {
  return { path, mimeType };
}
