export interface ClickAnnotationInput {
  frameWidth: number;
  frameHeight: number;
  pointX: number;
  pointY: number;
  radiusPx?: number;
  label?: string;
  text?: string;
}

export interface ClickAnnotationMetadata {
  normalizedBoundingBox: {
    topLeft: { x: number; y: number };
    topRight: { x: number; y: number };
    bottomRight: { x: number; y: number };
    bottomLeft: { x: number; y: number };
  };
  label?: string;
  text?: string;
}

export type ClickPhase = 'before' | 'after' | 'during';

export interface ClickResourceMetaInput {
  uri: string;
  sessionAssetUri?: string | null;
  screenshotPath?: string | null;
  clickPhase?: ClickPhase;
  coordinateSystem?: string;
  screenCoordinates?: { x: number; y: number } | null;
  windowCoordinates?: { x: number; y: number } | null;
  windowBounds?: { x: number; y: number; width: number; height: number } | null;
  displayCoordinates?: { x: number; y: number; displayId?: number | string | null } | null;
  bundleId?: string | null;
  windowId?: number | string | null;
  displayId?: number | string | null;
  annotationInput?: ClickAnnotationInput | null;
  annotationLabel?: string;
  annotationText?: string;
  annotationId?: string;
  metadata?: Record<string, unknown>;
}

export interface ClickResourceLinkParams extends ClickResourceMetaInput {
  name: string;
  description?: string;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), max);

export const createClickAnnotationMetadata = (
  input: ClickAnnotationInput
): ClickAnnotationMetadata | null => {
  const { frameWidth, frameHeight, pointX, pointY, label = 'Click Target', text } = input;
  if (!Number.isFinite(frameWidth) || !Number.isFinite(frameHeight) || frameWidth <= 0 || frameHeight <= 0) {
    return null;
  }

  const radiusPx = Number.isFinite(input.radiusPx) && input.radiusPx! > 0 ? input.radiusPx! : 40;
  const normalizedRadiusX = radiusPx / frameWidth;
  const normalizedRadiusY = radiusPx / frameHeight;

  const normalizedCenterX = clamp(pointX / frameWidth, 0, 1);
  const normalizedCenterY = clamp(pointY / frameHeight, 0, 1);

  const minX = clamp(normalizedCenterX - normalizedRadiusX, 0, 1);
  const minY = clamp(normalizedCenterY - normalizedRadiusY, 0, 1);
  const width = clamp(normalizedRadiusX * 2, 0.005, 1 - minX);
  const height = clamp(normalizedRadiusY * 2, 0.005, 1 - minY);

  const boundingBox = {
    topLeft: { x: minX, y: minY },
    topRight: { x: minX + width, y: minY },
    bottomRight: { x: minX + width, y: minY + height },
    bottomLeft: { x: minX, y: minY + height },
  } as const;

  return {
    normalizedBoundingBox: boundingBox,
    label,
    text,
  };
};

const normalizeValue = <T>(value: T | undefined | null): T | undefined =>
  value === null || value === undefined ? undefined : value;

const sanitizeMeta = (meta: Record<string, unknown>): Record<string, unknown> => {
  const cleanedEntries = Object.entries(meta).filter(([, value]) => value !== undefined);
  return cleanedEntries.reduce<Record<string, unknown>>((acc, [key, value]) => {
    acc[key] = value;
    return acc;
  }, {});
};

export const buildClickResourceMeta = (
  input: ClickResourceMetaInput
): Record<string, unknown> => {
  const annotationBase = input.annotationInput
    ? createClickAnnotationMetadata({
        ...input.annotationInput,
        label: input.annotationLabel ?? input.annotationInput.label,
        text: input.annotationText ?? input.annotationInput.text,
      })
    : null;

  const primaryPath =
    input.sessionAssetUri && input.sessionAssetUri.trim().length > 0
      ? input.sessionAssetUri
      : input.screenshotPath && input.screenshotPath.trim().length > 0
        ? input.screenshotPath
        : input.uri;

  const meta: Record<string, unknown> = {
    'x-type-subtype': 'image',
    sessionAssetUri: normalizeValue(primaryPath),
    screenshotPath: normalizeValue(input.screenshotPath ?? input.sessionAssetUri ?? input.uri),
    clickPhase: normalizeValue(input.clickPhase),
    coordinateSystem: normalizeValue(input.coordinateSystem),
    screenCoordinates: normalizeValue(input.screenCoordinates ?? undefined),
    windowCoordinates: normalizeValue(input.windowCoordinates ?? undefined),
    windowBounds: normalizeValue(input.windowBounds ?? undefined),
    displayCoordinates: normalizeValue(input.displayCoordinates ?? undefined),
    desktopAppleBundleId: normalizeValue(input.bundleId ?? undefined),
    bundleId: normalizeValue(input.bundleId ?? undefined),
    windowId: normalizeValue(input.windowId ?? undefined),
    displayId: normalizeValue(input.displayId ?? input.displayCoordinates?.displayId ?? undefined),
    annotation: annotationBase ?? undefined,
    annotationId: normalizeValue(input.annotationId),
    annotationLabel: normalizeValue(input.annotationLabel),
    annotationText: normalizeValue(input.annotationText),
    ...((input.metadata ?? {}) as Record<string, unknown>),
  };

  return sanitizeMeta(meta);
};

export const buildClickResourceLink = (
  params: ClickResourceLinkParams
): {
  type: 'resource_link';
  name: string;
  description: string;
  uri: string;
  _meta: Record<string, unknown>;
} => {
  const description = params.description?.trim().length
    ? params.description.trim()
    : params.name;

  return {
    type: 'resource_link',
    name: params.name,
    description,
    uri: params.uri,
    _meta: buildClickResourceMeta(params),
  };
};
