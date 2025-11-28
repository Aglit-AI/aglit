import type {
  BoundingBoxCorner,
  StreamAnnotationBoundingBox,
  StreamAnnotationLabel,
} from '@aglit-ai/types/dist/live-stream-types';

/**
 * Computed bounding box with min/max coordinates for rendering
 */
export interface NormalizedAnnotationBox {
  minX: number;
  minY: number;
  width: number;
  height: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const isBoundingBoxCorner = (value: unknown): value is BoundingBoxCorner => {
  if (!isRecord(value)) {
    return false;
  }
  return typeof value.x === 'number' && typeof value.y === 'number';
};

const isNormalizedBoundingBox = (value: unknown): value is StreamAnnotationBoundingBox => {
  if (!isRecord(value)) {
    return false;
  }
  const candidate = value as Partial<StreamAnnotationBoundingBox>;
  return (
    isBoundingBoxCorner(candidate.topLeft) &&
    isBoundingBoxCorner(candidate.topRight) &&
    isBoundingBoxCorner(candidate.bottomRight) &&
    isBoundingBoxCorner(candidate.bottomLeft)
  );
};

/**
 * Extracts annotation metadata from a stream metadata object.
 * Handles both direct annotation fields and nested `annotation` property.
 */
export const extractAnnotationMetadata = (value: unknown): StreamAnnotationLabel | null => {
  if (!isRecord(value)) {
    return null;
  }

  // Check for nested annotation object first
  const nested = value.annotation;
  if (nested && isRecord(nested)) {
    return nested as StreamAnnotationLabel;
  }

  // Check for direct annotation fields
  if (
    'normalizedBoundingBox' in value ||
    'boundingBox' in value ||
    'label' in value ||
    'text' in value
  ) {
    return value as StreamAnnotationLabel;
  }

  return null;
};

/**
 * Computes a normalized bounding box for rendering from annotation metadata.
 * Returns min coordinates and dimensions for CSS positioning.
 */
export const computeNormalizedAnnotationBox = (
  metadata: StreamAnnotationLabel | null
): NormalizedAnnotationBox | null => {
  if (!metadata) {
    return null;
  }

  const source = metadata.normalizedBoundingBox ?? metadata.boundingBox ?? null;
  if (!isNormalizedBoundingBox(source)) {
    return null;
  }

  const { topLeft, topRight, bottomRight, bottomLeft } = source;
  if (!topLeft || !topRight || !bottomRight || !bottomLeft) {
    return null;
  }

  const rawWidth = Number(
    (metadata as Record<string, unknown>).imageWidth ??
      (metadata as Record<string, unknown>).frameWidth
  );
  const rawHeight = Number(
    (metadata as Record<string, unknown>).imageHeight ??
      (metadata as Record<string, unknown>).frameHeight
  );
  const hasPixelCoords =
    topLeft.x > 1 ||
    topLeft.y > 1 ||
    topRight.x > 1 ||
    topRight.y > 1 ||
    bottomRight.x > 1 ||
    bottomRight.y > 1 ||
    bottomLeft.x > 1 ||
    bottomLeft.y > 1;

  const validWidth = Number.isFinite(rawWidth) && rawWidth > 0 ? rawWidth : null;
  const validHeight = Number.isFinite(rawHeight) && rawHeight > 0 ? rawHeight : null;
  const clamp01 = (value: number) => Math.min(Math.max(value, 0), 1);

  const normalizeCorner = (corner: BoundingBoxCorner): BoundingBoxCorner => {
    if (!hasPixelCoords || !validWidth || !validHeight) {
      return { x: clamp01(corner.x), y: clamp01(corner.y) };
    }
    return {
      x: clamp01(corner.x / validWidth),
      y: clamp01(corner.y / validHeight),
    };
  };

  const normalizedTopLeft = normalizeCorner(topLeft);
  const normalizedTopRight = normalizeCorner(topRight);
  const normalizedBottomRight = normalizeCorner(bottomRight);
  const normalizedBottomLeft = normalizeCorner(bottomLeft);

  const minX = Math.min(normalizedTopLeft.x, normalizedBottomLeft.x);
  const maxX = Math.max(normalizedTopRight.x, normalizedBottomRight.x);
  const minY = Math.min(normalizedTopLeft.y, normalizedTopRight.y);
  const maxY = Math.max(normalizedBottomLeft.y, normalizedBottomRight.y);
  const width = Math.max(maxX - minX, 0);
  const height = Math.max(maxY - minY, 0);

  if (width <= 0 || height <= 0) {
    return null;
  }

  return { minX, minY, width, height };
};
