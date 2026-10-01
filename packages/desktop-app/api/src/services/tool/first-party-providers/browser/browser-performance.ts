import { createHash } from 'node:crypto';
import type { CallToolResult } from '@aglit-ai/types';
interface Metric {
  calls: number;
  errors: number;
  elapsed_ms: number;
}
interface State {
  touched: number;
  actions: Record<string, Metric>;
  failures: Map<string, { count: number; at: number }>;
}
const sessions = new Map<string, State>();
function state(key: string): State {
  const now = Date.now();
  for (const [id, value] of sessions) if (now - value.touched > 3_600_000) sessions.delete(id);
  let value = sessions.get(key);
  if (!value) {
    if (sessions.size >= 128) sessions.delete(sessions.keys().next().value!);
    value = { touched: now, actions: {}, failures: new Map() };
    sessions.set(key, value);
  }
  value.touched = now;
  return value;
}
export const getBrowserPerformance = (key: string) => ({ actions: { ...state(key).actions } });
export async function measureBrowserCall(
  key: string,
  args: Record<string, unknown>,
  run: () => Promise<CallToolResult>
): Promise<CallToolResult> {
  const action = String(args.action || 'unknown');
  const s = state(key);
  // Hash inputs only in memory. Never retain typed values, selectors or credentials in metrics.
  const fingerprint = createHash('sha256').update(JSON.stringify(args)).digest('hex');
  const previous = s.failures.get(fingerprint);
  const diagnostic = [
    'get_state',
    'list_tabs',
    'view',
    'view_logs',
    'attach_debugger',
    'diagnostics',
  ].includes(action);
  if (!diagnostic && previous && previous.count >= 2 && Date.now() - previous.at < 60_000) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: 'This exact browser action failed twice without progress. It was not executed again. Inspect get_state or diagnostics, recover the existing tab, then retry after recovery. Do not repeatedly fetch credentials for a browser transport error.',
        },
      ],
      _meta: { action, recoveryRequired: true },
    };
  }
  const started = Date.now();
  const result = await run();
  const elapsed = Date.now() - started;
  const metric = s.actions[action] ?? { calls: 0, errors: 0, elapsed_ms: 0 };
  metric.calls++;
  metric.elapsed_ms += elapsed;
  metric.errors += result.isError ? 1 : 0;
  s.actions[action] = metric;
  if (result.isError) {
    s.failures.set(fingerprint, { count: (previous?.count ?? 0) + 1, at: Date.now() });
    if (s.failures.size > 64) s.failures.delete(s.failures.keys().next().value!);
  } else if (action !== 'list_tabs' && action !== 'view_logs') s.failures.clear();
  return {
    ...result,
    _meta: { ...result._meta, performance: { action, ...metric, call_elapsed_ms: elapsed } },
  };
}
