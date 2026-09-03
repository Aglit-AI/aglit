export const formatToolUseFileTimestamp = (isoTimestamp: string): string =>
  isoTimestamp.replace(/[:.]/g, '-');

export const buildToolUseFileName = (isoTimestamp: string, toolExecutionId: string): string =>
  `${formatToolUseFileTimestamp(isoTimestamp)}_${toolExecutionId}.json`;
