type RuntimeMode = 'development' | 'bundled';

const RUNTIME_MODE_KEY = 'AGLIT_RUNTIME_MODE';

const BUNDLED_SUFFIX = '_BUNDLED';

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

export const getRuntimeMode = (): RuntimeMode => {
  const explicit = process.env[RUNTIME_MODE_KEY];
  if (isNonEmptyString(explicit)) {
    const normalized = explicit.toLowerCase();
    if (normalized === 'bundled') {
      return 'bundled';
    }
  }

  return 'development';
};

export const setRuntimeMode = (mode: RuntimeMode) => {
  process.env[RUNTIME_MODE_KEY] = mode;
};

export const isBundledRuntime = (): boolean => getRuntimeMode() === 'bundled';

export const resolveRuntimeEnvValue = (key: string, fallback?: string): string | undefined => {
  if (isBundledRuntime()) {
    const bundledKey = `${key}${BUNDLED_SUFFIX}`;
    if (isNonEmptyString(process.env[bundledKey])) {
      return process.env[bundledKey];
    }
  }

  if (isNonEmptyString(process.env[key])) {
    return process.env[key];
  }

  return fallback;
};

export const resolveRuntimePort = (key: string, fallback: string): number => {
  const value = resolveRuntimeEnvValue(key, fallback);
  const parsed = value ? Number.parseInt(value, 10) : Number.NaN;

  if (!Number.isNaN(parsed) && parsed > 0) {
    return parsed;
  }

  const fallbackParsed = Number.parseInt(fallback, 10);
  return Number.isNaN(fallbackParsed) ? parsed : fallbackParsed;
};

export const applyBundledRuntimeOverrides = (keys: string[]) => {
  if (!isBundledRuntime()) {
    return;
  }

  for (const key of keys) {
    const resolved = resolveRuntimeEnvValue(key);
    if (isNonEmptyString(resolved)) {
      process.env[key] = resolved;
    }
  }
};
