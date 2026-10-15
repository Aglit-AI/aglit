type StatusArgs = {
  uiUrl: string;
  port: number;
  timeoutMs: number;
  fetchWithTimeout: (url: string, timeoutMs: number) => Promise<{ ok: boolean; status: number }>;
};

export const runStatusAction = async ({ uiUrl, port, timeoutMs, fetchWithTimeout }: StatusArgs) => {
  const statsUrl = `${uiUrl}/system_stats`;
  const response = await fetchWithTimeout(statsUrl, timeoutMs);
  if (!response.ok) {
    return {
      success: false,
      error: `HTTP ${response.status} from ${statsUrl}`,
      result: { healthy: false, url: uiUrl, port },
    };
  }

  return {
    success: true,
    message: `ComfyUI appears to be running: ${uiUrl}`,
    result: { healthy: true, url: uiUrl, port },
  };
};
