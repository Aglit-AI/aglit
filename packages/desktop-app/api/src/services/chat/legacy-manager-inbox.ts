/** Only legacy remote inboxes may lose an obsolete task ticket during migration. */
export const isLegacyManagerInboxTask = (config: Record<string, unknown> | null): boolean =>
  config?.context === 'remote-desktop' &&
  config.remotelyInitiated === true &&
  typeof config.taskId === 'string' &&
  config.taskId.trim().length > 0 &&
  !(typeof config.taskRunId === 'string' && config.taskRunId.trim().length > 0);
