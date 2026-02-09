import * as fs from 'fs';
import * as path from 'path';

export const compositeEditedWithMask = async (params: {
  sourcePath: string;
  editedPath: string;
  maskPath: string;
  outputPath: string;
  maskFeatherPx?: number;
  maskThreshold?: number;
}): Promise<void> => {
  // Apply mask as alpha to edited image and composite over source. This gives us
  // a "mask inpaint" UX even when the backend only supports full-frame edits.
  const sharp = require('sharp');
  const sourceMeta = await sharp(path.resolve(params.sourcePath)).metadata();
  const width = Number.isFinite(sourceMeta?.width) ? (sourceMeta.width as number) : 0;
  const height = Number.isFinite(sourceMeta?.height) ? (sourceMeta.height as number) : 0;
  if (!width || !height) {
    throw new Error('Failed reading source image dimensions for mask composite.');
  }

  let maskPipeline = sharp(path.resolve(params.maskPath))
    // Nearest keeps hard masks hard; avoids subtle background blending.
    .resize(width, height, { fit: 'fill', kernel: 'nearest' })
    .removeAlpha()
    .greyscale();
  const feather = Number(params.maskFeatherPx ?? 0);
  if (Number.isFinite(feather) && feather > 0) {
    maskPipeline = maskPipeline.blur(Math.min(64, feather));
  }
  const alpha = await maskPipeline.raw().toBuffer({ resolveWithObject: false });

  const threshold = Number(params.maskThreshold ?? NaN);
  if (Number.isFinite(threshold)) {
    const t = Math.max(0, Math.min(255, Math.round(threshold)));
    for (let i = 0; i < alpha.length; i++) {
      alpha[i] = alpha[i] >= t ? 255 : 0;
    }
  }

  const editedWithAlpha = await sharp(path.resolve(params.editedPath))
    .resize(width, height, { fit: 'fill', kernel: 'lanczos3' })
    .removeAlpha()
    .joinChannel(alpha, { raw: { width, height, channels: 1 } })
    .png()
    .toBuffer();

  fs.mkdirSync(path.dirname(path.resolve(params.outputPath)), { recursive: true });
  // Don't resize the source image. Resampling can change pixels even in fully
  // preserved regions.
  await sharp(path.resolve(params.sourcePath))
    .composite([{ input: editedWithAlpha }])
    .png()
    .toFile(path.resolve(params.outputPath));
};
