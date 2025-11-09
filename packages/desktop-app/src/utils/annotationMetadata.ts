export interface BoundingBoxCorner {
  x: number;
  y: number;
  [key: string]: unknown;
}

export interface NormalizedBoundingBoxRecord {
  topLeft?: BoundingBoxCorner;
  topRight?: BoundingBoxCorner;
  bottomRight?: BoundingBoxCorner;
  bottomLeft?: BoundingBoxCorner;
  [key: string]: unknown;
}

export interface AnnotationMetadataRecord {
  annotation?: AnnotationMetadataRecord;
  normalizedBoundingBox?: unknown;
  boundingBox?: unknown;
  label?: unknown;
  text?: unknown;
  annotationId?: unknown;
  statusMessage?: unknown;
  reason?: unknown;
  [key: string]: unknown;
}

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
  const candidate = value as Record<string, unknown>;
  return typeof candidate.x === 'number' && typeof candidate.y === 'number';
};

export const isNormalizedBoundingBox = (
  value: unknown
): value is NormalizedBoundingBoxRecord => {
  if (!isRecord(value)) {
    return false;
  }
  const candidate = value as NormalizedBoundingBoxRecord;
  return (
    isBoundingBoxCorner(candidate.topLeft) &&
    isBoundingBoxCorner(candidate.topRight) &&
    isBoundingBoxCorner(candidate.bottomRight) &&
    isBoundingBoxCorner(candidate.bottomLeft)
  );
};

export const extractAnnotationMetadata = (
  value: unknown
): AnnotationMetadataRecord | null => {
  if (!isRecord(value)) {
    return null;
  }

  const candidate = value as AnnotationMetadataRecord;
  if (candidate.annotation && isRecord(candidate.annotation)) {
    return candidate.annotation;
  }

  if (
    'normalizedBoundingBox' in candidate ||
    'boundingBox' in candidate ||
    'label' in candidate ||
    'text' in candidate
  ) {
    return candidate;
  }

  return null;
};

export const computeNormalizedAnnotationBox = (
  metadata: AnnotationMetadataRecord | null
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
