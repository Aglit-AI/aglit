import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export type ImageBackend = 'comfy' | 'mflux';

// Flux2 doesn't have a separate negative-prompt channel in our current Comfy graph.
// We still provide a default quality suffix + "avoid" clause to steer outputs.
export const DEFAULT_QUALITY_SUFFIX =
  'high quality, high detail, sharp focus, well lit, good composition, coherent anatomy';
export const DEFAULT_AVOID_SUFFIX =
  'avoid: low quality, blurry, noisy, jpeg artifacts, watermark, signature, text, logo, extra limbs, deformed, bad anatomy';

// Flux2 in ComfyUI can easily consume ~15GB+ unified memory on macOS once the
// model + text encoder are loaded. On 16GB machines this frequently causes
// runaway swap and system instability.
export const assertMacMemorySafeForFlux2 = (args: Record<string, any>): void => {
  if (process.platform !== 'darwin') return;
  if (args.allowUnsafeMemory === true || args.allow_unsafe_memory === true) return;

  const totalGiB = os.totalmem() / 1024 ** 3;
  // Conservative default: require >= 24GB unified memory unless explicitly overridden.
  if (totalGiB < 24) {
    throw new Error(
      `Refusing to run FLUX2 on macOS with ~${totalGiB.toFixed(
        1
      )}GB RAM (likely to OOM and crash the machine). ` + `Pass allowUnsafeMemory=true to override.`
    );
  }
};

export const withDefaultQuality = (prompt: string): string => {
  const p = prompt.trim();
  return `${p}, ${DEFAULT_QUALITY_SUFFIX}. ${DEFAULT_AVOID_SUFFIX}`.trim();
};

export const asBackend = (value: unknown): ImageBackend => {
  if (typeof value !== 'string') return 'comfy';
  const normalized = value.trim().toLowerCase();
  if (normalized === 'mflux' || normalized === 'mlx') return 'mflux';
  return 'comfy';
};

export const asString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

export const asNumber = (value: unknown, fallback: number): number => {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
};

export const asOptionalNumber = (value: unknown): number | undefined => {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : undefined;
};

export const randomSeed = (): number => {
  return Math.floor(Math.random() * 0x7fffffff);
};

export const ensureFileExists = (filePath: string, label: string): void => {
  const absolute = path.resolve(filePath);
  if (!fs.existsSync(absolute)) {
    throw new Error(`${label} does not exist: ${absolute}`);
  }
};
