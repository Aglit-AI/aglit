import * as fs from 'fs';
import * as path from 'path';

import sharp from 'sharp';

export interface NormalizedProofBoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

const isFiniteUnitValue = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;

export const normalizeProofBoundingBox = (
  value: unknown
): NormalizedProofBoundingBox | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }

  const candidate = value as Record<string, unknown>;
  if (
    !isFiniteUnitValue(candidate.x) ||
    !isFiniteUnitValue(candidate.y) ||
    !isFiniteUnitValue(candidate.width) ||
    !isFiniteUnitValue(candidate.height) ||
    candidate.width <= 0 ||
    candidate.height <= 0 ||
    candidate.x + candidate.width > 1 ||
    candidate.y + candidate.height > 1
  ) {
    return undefined;
  }

  return {
    x: candidate.x,
    y: candidate.y,
    width: candidate.width,
    height: candidate.height,
  };
};

// libvips needs the extended Windows path for long session asset names.
// Keep normal paths for asset URIs and for callers outside Sharp.
const openProofImage = (imagePath: string) => sharp(path.toNamespacedPath(imagePath));

/**
 * Reject frames that are effectively solid black. A dark terminal with visible
 * text still has enough channel variance to pass this check.
 */
export const isEffectivelyBlackProofImage = async (imagePath: string): Promise<boolean> => {
  const stats = await openProofImage(imagePath).stats();
  const colorChannels = stats.channels.slice(0, 3);
  if (colorChannels.length === 0) {
    return true;
  }

  const brightestMean = Math.max(...colorChannels.map(channel => channel.mean));
  const highestDeviation = Math.max(...colorChannels.map(channel => channel.stdev));
  return brightestMean < 8 && highestDeviation < 8;
};

/**
 * Reject frames with no meaningful visual variation, regardless of their
 * background color. This is stricter than the black-frame guard because an
 * all-white or single-color image is also unusable as approval context.
 */
export const isEffectivelyBlankProofImage = async (imagePath: string): Promise<boolean> => {
  const stats = await openProofImage(imagePath).stats();
  const colorChannels = stats.channels.slice(0, 3);
  if (colorChannels.length === 0) {
    return true;
  }

  return Math.max(...colorChannels.map(channel => channel.stdev)) < 2;
};

export const cropProofImage = async (options: {
  sourcePath: string;
  sessionPath: string;
  boundingBox: NormalizedProofBoundingBox;
}): Promise<string> => {
  const metadata = await openProofImage(options.sourcePath).metadata();
  if (!metadata.width || !metadata.height) {
    throw new Error('Proof image dimensions are unavailable.');
  }

  const left = Math.min(metadata.width - 1, Math.floor(options.boundingBox.x * metadata.width));
  const top = Math.min(metadata.height - 1, Math.floor(options.boundingBox.y * metadata.height));
  const right = Math.min(
    metadata.width,
    Math.ceil((options.boundingBox.x + options.boundingBox.width) * metadata.width)
  );
  const bottom = Math.min(
    metadata.height,
    Math.ceil((options.boundingBox.y + options.boundingBox.height) * metadata.height)
  );

  const cropDirectory = path.join(options.sessionPath, 'proof-crops');
  await fs.promises.mkdir(cropDirectory, { recursive: true });
  const sourceName = path.basename(options.sourcePath, path.extname(options.sourcePath));
  const coordinateKey = [
    options.boundingBox.x,
    options.boundingBox.y,
    options.boundingBox.width,
    options.boundingBox.height,
  ]
    .map(value => Math.round(value * 10_000))
    .join('-');
  const outputPath = path.join(cropDirectory, `${sourceName}-${coordinateKey}.png`);

  await openProofImage(options.sourcePath)
    .extract({
      left,
      top,
      width: Math.max(1, right - left),
      height: Math.max(1, bottom - top),
    })
    .png()
    .toFile(path.toNamespacedPath(outputPath));

  return outputPath;
};
