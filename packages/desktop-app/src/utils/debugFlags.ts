const resolveEnvFlag = (key: string): string | undefined => {
  try {
    const metaEnv = (import.meta as any)?.env;
    if (metaEnv && typeof metaEnv[key] === 'string') {
      return metaEnv[key] as string;
    }
  } catch {
    // ignore - import.meta may not be available in some environments (SSR / tests)
  }

  if (typeof process !== 'undefined' && process.env && typeof process.env[key] === 'string') {
    return process.env[key];
  }

  return undefined;
};

export const ENABLE_SESSION_DEBUG_LOGS = resolveEnvFlag('VITE_SESSION_DEBUG_LOGS') === '1';

export const sessionDebugLog = (...args: unknown[]): void => {
  if (!ENABLE_SESSION_DEBUG_LOGS) {
    return;
  }

  if (args.length === 1 && typeof args[0] === 'function') {
    try {
      const result = (args[0] as () => unknown)();
      if (Array.isArray(result)) {
        // eslint-disable-next-line no-console
        console.log(...result);
      } else {
        // eslint-disable-next-line no-console
        console.log(result);
      }
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('sessionDebugLog factory threw:', error);
    }
    return;
  }

  // eslint-disable-next-line no-console
  console.log(...args);
};

export const sessionDebugWarn = (...args: unknown[]): void => {
  if (ENABLE_SESSION_DEBUG_LOGS) {
    // eslint-disable-next-line no-console
    console.warn(...args);
  }
};
