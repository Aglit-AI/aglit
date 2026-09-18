type InfoLoggingEnv = {
  ENVIRONMENT?: string;
  DEBUG?: string;
  LOG_LEVEL?: string;
};

let initialized = false;
let cachedShouldLogInfo = false;

const normalize = (value: string | undefined): string => (value || '').trim().toLowerCase();

const isTruthyFlag = (value: string | undefined): boolean => {
  const normalized = normalize(value);
  return normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on';
};

const computeShouldLogInfo = (env: InfoLoggingEnv | null | undefined): boolean => {
  if (!env) {
    return false;
  }

  if (isTruthyFlag(env.DEBUG)) {
    return true;
  }

  const logLevel = normalize(env.LOG_LEVEL);
  if (logLevel) return ['info', 'debug', 'verbose', 'trace'].includes(logLevel);

  const environment = normalize(env.ENVIRONMENT);
  if (environment === 'development' || environment === 'dev' || environment === 'local') {
    return true;
  }

  return false;
};

export const initializeInfoLogging = (env: InfoLoggingEnv | null | undefined): void => {
  cachedShouldLogInfo = computeShouldLogInfo(env);
  initialized = true;
};

export const shouldLogInfo = (env: InfoLoggingEnv | null | undefined): boolean => {
  if (!initialized) {
    cachedShouldLogInfo = computeShouldLogInfo(env);
  }
  return cachedShouldLogInfo;
};

export const infoLog = (...args: unknown[]): void => {
  if (!cachedShouldLogInfo) {
    return;
  }
  console.log(...args);
};
