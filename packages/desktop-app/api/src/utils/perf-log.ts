const PERF_LOGS_ENABLED =
  process.env.AGLIT_PERF_LOGS === '1' ||
  (process.env.NODE_ENV !== 'production' && process.env.AGLIT_PERF_LOGS !== '0');

export function perfLog(message: string): void {
  if (!PERF_LOGS_ENABLED) {
    return;
  }
  console.log(message);
}

export function perfWarn(message: string): void {
  if (!PERF_LOGS_ENABLED) {
    return;
  }
  console.warn(message);
}
