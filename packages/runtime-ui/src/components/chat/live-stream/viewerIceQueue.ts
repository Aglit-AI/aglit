// One queue per peer. The offer carries the initial burst on the existing
// signaling channel. Only candidates missing from that media section trickle.
export function createViewerIceQueue(options: {
  current: () => boolean;
  connected: () => boolean;
  send: (candidate: RTCIceCandidateInit) => Promise<unknown>;
  transient: (error: unknown) => boolean;
  retryLimit: number;
  retryDelayMs: number;
}) {
  const pending: RTCIceCandidateInit[] = [];
  const seen = new Set<string>();
  let ready = false;
  let stopped = false;
  let inFlight = 0;
  let failures = 0;
  let cooling = false;

  function drain() {
    if (!ready || stopped || cooling || !options.current()) return;
    while (inFlight < 2 && pending.length) {
      const candidate = pending.shift()!;
      inFlight++;
      void options.send(candidate).then(() => {
        failures = 0;
      }).catch(error => {
        if (stopped || !options.current()) return;
        // A broken relay affects the entire session. Never start a separate
        // retry loop (or a new connection) for every network interface.
        if (!options.transient(error) || options.connected() || ++failures >= options.retryLimit) {
          stopped = true;
          pending.length = 0;
          console.warn('[WebRTCLiveStreamWindow] Viewer ICE submission stopped:', error);
          return;
        }
        pending.unshift(candidate);
        if (!cooling) {
          cooling = true;
          setTimeout(() => {
            cooling = false;
            drain();
          }, options.retryDelayMs * failures);
        }
      }).finally(() => {
        inFlight--;
        drain();
      });
    }
  }

  let media: { mid?: string; ufrag?: string }[] = [];
  function key(candidate: RTCIceCandidateInit) {
    const section = candidate.sdpMid != null
      ? media.findIndex(item => item.mid === candidate.sdpMid)
      : candidate.sdpMLineIndex ?? -1;
    // Chrome may put the same ICE username fragment on the SDP media
    // section and inline on the event. Keep distinct ICE generations apart.
    const raw = candidate.candidate?.trim() ?? '';
    const ufrag = raw.match(/\sufrag\s+(\S+)/)?.[1] ?? candidate.usernameFragment ?? media[section]?.ufrag;
    return JSON.stringify([section, section < 0 ? candidate.sdpMid : null, ufrag,
      raw.replace(/\sufrag\s+\S+/, '')]);
  }

  function add(candidate: RTCIceCandidateInit) {
    if (stopped || !options.current()) return;
    if (ready) {
      const id = key(candidate);
      if (seen.has(id)) return;
      seen.add(id);
    }
    pending.push(candidate);
    drain();
  }

  function start(sdp: string) {
    if (ready || !options.current()) return;
    const [session, ...sections] = sdp.split(/\r?\nm=/);
    const fragment = (block: string) => block.match(/^a=ice-ufrag:(\S+)/m)?.[1];
    media = sections.map(block => ({
      mid: block.match(/^a=mid:(\S+)/m)?.[1],
      ufrag: fragment(block) ?? fragment(session),
    }));
    sections.forEach((block, sdpMLineIndex) => {
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith('a=candidate:')) seen.add(key({ sdpMLineIndex, candidate: line.slice(2) }));
      }
    });
    ready = true;
    pending.splice(0).forEach(add);
  }
  return { add, start };
}
