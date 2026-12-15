// Only an admitted desktop viewer can supply a channel for its own chat.
// A parked or unmounted viewer must not retain microphone or frame access.
type Desktop = {
  employeeId: string;
  sessionId: string;
  deviceId?: string | null;
  channel: RTCDataChannel;
  stream: MediaStream;
};
const active = new Set<Desktop & { signal: AbortSignal }>();

export function registerVoiceDesktop(desktop: Desktop) {
  const lifetime = new AbortController();
  const entry = { ...desktop, signal: lifetime.signal };
  active.add(entry);
  return () => {
    active.delete(entry);
    lifetime.abort();
  };
}

export function findVoiceDesktop(employeeId: string, sessionId: string, runtimeDeviceId?: string | null) {
  const matches = [...active].filter(entry =>
    entry.employeeId === employeeId && entry.sessionId === sessionId &&
    (!runtimeDeviceId || entry.deviceId === runtimeDeviceId) &&
    entry.channel.readyState === 'open' && entry.stream.getVideoTracks().some(track => track.readyState === 'live'));
  if (new Set(matches.map(entry => entry.deviceId)).size > 1) return undefined;
  return matches.at(-1);
}
