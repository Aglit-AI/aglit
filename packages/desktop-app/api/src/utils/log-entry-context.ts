import type { LoggingContext } from './logging-context';

/** Read only the explicit logger prefix, never IDs mentioned in message prose. */
export function parseLogContext(line: string): LoggingContext {
  const match = line.match(
    /^(?:\[[^\]\r\n]*\]\s*)*?\[Context: (\{(?:[^"{}]|"(?:\\.|[^"\\])*")*\})\](?=\s|$)/
  );
  if (match) {
    try {
      const parsed = JSON.parse(match[1]);
      const context: LoggingContext = {};
      for (const key of ['sessionId', 'taskId', 'employeeId', 'userId'] as const) {
        if (typeof parsed[key] === 'string') context[key] = parsed[key];
      }
      return context;
    } catch {
      return {};
    }
  }
  const legacy = line.match(/^(?:\[[^\]\r\n]*\]\s*)*?\[Session: ([^\]\r\n]+)\]/);
  return legacy ? { sessionId: legacy[1] } : {};
}

export function matchesLogContext(entry: LoggingContext, filters: LoggingContext): boolean {
  return (['sessionId', 'taskId', 'employeeId', 'userId'] as const).every(
    key => filters[key] === undefined || entry[key] === filters[key]
  );
}
