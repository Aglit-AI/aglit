// The packaged gateway never emits application console payloads: upstream errors
// and session diagnostics can contain credentials or private account metadata.
// The only exception is a single-string line that starts with one of the markers
// the supervisor (orange-server.cjs) parses and re-validates field by field before
// it logs anything. Silencing those too left every Staging relay refusal without a
// readable reason (a computer refused with 403 device_forbidden for a day, 2026-12-14).
const forwardedMarkers = ['[remote-auth] Device bootstrap denied ', '[remote-auth] Signed peer request denied ',
  '[WebRTC signaling] Authorization refused ', '[LocalKvUsage] '];
const emit = console.log.bind(console);
for (const method of ['assert','debug','dir','dirxml','error','group','groupCollapsed','groupEnd','info','log','table','time','timeEnd','timeLog','trace','warn'] as const) {
  console[method] = () => {};
}
console.log = (...values: unknown[]) => {
  const [line] = values;
  if (values.length === 1 && typeof line === 'string' && line.length <= 16384 && !/[\r\n]/.test(line) &&
      forwardedMarkers.some(marker => line.startsWith(marker))) emit(line);
};
