const PUBLISHER_ORCHESTRATION_PATH = '/__aglit/deploy/publisher/orchestrate';

export const buildPersistentPublisherSupervisorUrl = (
  host: string | undefined,
  port: number
): string => {
  const resolvedHost = host?.trim() || '127.0.0.1';
  return 'http://' + resolvedHost + ':' + port + PUBLISHER_ORCHESTRATION_PATH;
};
