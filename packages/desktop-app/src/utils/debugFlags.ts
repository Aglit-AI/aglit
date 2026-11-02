const resolveWindowDebugFlag = (key: string): string | undefined => {
  if (typeof window === 'undefined') {
    return undefined;
  }
  const flags = (window as any).__AGLIT_DEBUG_FLAGS__;
  if (!flags || typeof flags !== 'object') {
    return undefined;
  }
  if (key === 'VITE_SESSION_DEBUG_LOGS') {
    return flags.sessionDebugLogs === true
      ? '1'
      : flags.sessionDebugLogs === false
        ? '0'
        : undefined;
  }
  if (key === 'VITE_PROVIDER_AUTH_DEBUG_LOGS') {
    return flags.providerAuthDebugLogs === true
      ? '1'
      : flags.providerAuthDebugLogs === false
        ? '0'
        : undefined;
  }
  if (key === 'VITE_QUEUE_BUTTON_DEBUG_LOGS') {
    return flags.queueButtonDebugLogs === true
      ? '1'
      : flags.queueButtonDebugLogs === false
        ? '0'
        : undefined;
  }
  if (key === 'VITE_TOOL_APPROVAL_DEBUG_LOGS') {
    return flags.toolApprovalDebugLogs === true
      ? '1'
      : flags.toolApprovalDebugLogs === false
        ? '0'
        : undefined;
  }
  return undefined;
};

const resolveEnvFlag = (key: string): string | undefined => {
  const windowValue = resolveWindowDebugFlag(key);
  if (typeof windowValue === 'string') {
    return windowValue;
  }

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
export const ENABLE_VOICE_SERVER_LOOP = resolveEnvFlag('VITE_VOICE_SERVER_LOOP') !== '0';
export const ENABLE_PROVIDER_AUTH_DEBUG_LOGS =
  resolveEnvFlag('VITE_PROVIDER_AUTH_DEBUG_LOGS') === '1';
export const ENABLE_QUEUE_BUTTON_DEBUG_LOGS =
  resolveEnvFlag('VITE_QUEUE_BUTTON_DEBUG_LOGS') === '1';
export const ENABLE_TOOL_APPROVAL_DEBUG_LOGS =
  resolveEnvFlag('VITE_TOOL_APPROVAL_DEBUG_LOGS') === '1';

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

export const providerAuthDebugLog = (...args: unknown[]): void => {
  if (!ENABLE_PROVIDER_AUTH_DEBUG_LOGS) {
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
      console.error('providerAuthDebugLog factory threw:', error);
    }
    return;
  }

  // eslint-disable-next-line no-console
  console.log(...args);
};
