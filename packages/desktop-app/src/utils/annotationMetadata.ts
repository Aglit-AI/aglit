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

  const minX = Math.min(topLeft.x, bottomLeft.x);
  const maxX = Math.max(topRight.x, bottomRight.x);
  const minY = Math.min(topLeft.y, topRight.y);
  const maxY = Math.max(bottomLeft.y, bottomRight.y);
  const width = Math.max(maxX - minX, 0);
  const height = Math.max(maxY - minY, 0);

  if (width <= 0 || height <= 0) {
    return null;
  }

  return { minX, minY, width, height };
};
