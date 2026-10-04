import { appendFileSync, mkdirSync } from 'fs';
import path from 'path';
import { PathManager } from '../../utils/path-manager';

export function logWorkspaceServiceTrace(event: string, details?: Record<string, unknown>): void {
  const configuredPath =
    typeof process.env.AGLIT_WORKSPACE_TRACE_LOG_PATH === 'string'
      ? process.env.AGLIT_WORKSPACE_TRACE_LOG_PATH.trim()
      : '';
  const traceEnabled =
    process.env.AGLIT_WORKSPACE_SERVICE_TRACE === '1' || configuredPath.length > 0;
  if (!traceEnabled) {
    return;
  }

  const payload = {
    ts: new Date().toISOString(),
    source: 'service',
    event,
    ...(details ?? {}),
  };
  console.info(`[WorkspaceServiceTrace] ${event}`, payload);
  try {
    const homeDir = process.env.HOME || process.env.USERPROFILE || process.cwd();
    const logPath =
      configuredPath ||
      path.join(
        homeDir,
        'Library',
        'Application Support',
        'Aglit AI',
        'logs',
        'workspace-route-trace.log'
      );
    mkdirSync(path.dirname(logPath), { recursive: true });
    const line = `${JSON.stringify(payload)}\n`;
    // Traces are optional diagnostics. Do not let repeated events retain an
    // unlimited file, or duplicate an already oversized legacy trace.
    PathManager.rotateInPlaceLogIfOversized(logPath);
    appendFileSync(logPath, line, 'utf8');
  } catch {
    // Best-effort diagnostics only.
  }
}

