import type { PrivateNativeRuntimeBridge } from '../../host-setup-shared/src/contracts/private-native-runtime';

/**
 * A stand-in bridge for one host-opening attempt, so the chat document can
 * download and boot while the local host opens. It grants nothing on its own:
 * every call waits for the real bridge opened by this same attempt (same
 * computer ref) and then runs that bridge's own checks. Disposal or a failed
 * open rejects pending calls and revokes the document like a real invalidation.
 *
 * Capabilities match the opened host bridge: voice and setup are present and
 * `connect` is not, so the document's first bootstrap installs the same surface.
 */
export function createDeferredRuntimeBridge() {
  let settled: PrivateNativeRuntimeBridge | null = null;
  let failure: Error | null = null;
  let revoked = false;
  let resolveReal!: (bridge: PrivateNativeRuntimeBridge) => void, rejectReal!: (error: Error) => void;
  const real = new Promise<PrivateNativeRuntimeBridge>((resolve, reject) => { resolveReal = resolve; rejectReal = reject; });
  void real.catch(() => {});
  const listeners = new Set<() => void>();
  let releaseReal: (() => void) | undefined;
  const fire = () => {
    if (revoked) return;
    revoked = true; releaseReal?.(); releaseReal = undefined;
    for (const listener of [...listeners]) { try { listener(); } catch { /* A listener must not block revocation. */ } }
    listeners.clear();
  };
  const current = async () => {
    if (revoked) throw new Error('Native runtime disconnected');
    const bridge = await real;
    if (revoked) throw new Error('Native runtime disconnected');
    return bridge;
  };
  const setup = () => current().then(bridge => {
    if (!bridge.setup) throw new Error('Native setup is unavailable');
    return bridge.setup;
  });
  const voice = () => current().then(bridge => {
    if (!bridge.voice) throw new Error('Native voice is unavailable');
    return bridge.voice;
  });
  const bridge: PrivateNativeRuntimeBridge = {
    version: 1, kind: 'mobile',
    getConnectionState: async () => (await current()).getConnectionState(),
    request: async input => (await current()).request(input),
    openStream: async (input, listener) => (await current()).openStream(input, listener),
    onInvalidated(listener) {
      if (revoked) { queueMicrotask(listener); return () => {}; }
      listeners.add(listener); return () => { listeners.delete(listener); };
    },
    voice: {
      answerOffer: async input => (await voice()).answerOffer(input),
      stop: async callId => { if (settled?.voice) return settled.voice.stop(callId); },
      onFailure(listener) {
        let release: (() => void) | undefined, closed = false;
        void voice().then(gateway => { if (!closed) release = gateway.onFailure?.(listener); }, () => {});
        return () => { closed = true; release?.(); };
      },
    },
    setup: {
      version: 1, kind: 'mobile',
      getState: async input => (await setup()).getState(input),
      connectProvider: async input => (await setup()).connectProvider(input),
      selectAccount: async input => {
        const adapter = await setup();
        if (!adapter.selectAccount) throw new Error('Saved account selection unavailable');
        return adapter.selectAccount(input);
      },
      saveConfiguration: async input => (await setup()).saveConfiguration(input),
      resetProviderSelection: async () => {
        const adapter = await setup();
        if (!adapter.resetProviderSelection) throw new Error('Provider settings reset unavailable');
        return adapter.resetProviderSelection();
      },
      cancel: async () => (await setup()).cancel(),
    },
  };
  return {
    bridge,
    get failed() { return failure; },
    /** Bind the real host bridge opened by this same attempt. */
    resolve(value: PrivateNativeRuntimeBridge) {
      if (revoked || settled) return;
      settled = value;
      releaseReal = value.onInvalidated(fire);
      resolveReal(value);
    },
    fail(error: Error) {
      if (revoked || settled) return;
      failure = error; rejectReal(error); fire();
    },
    /** The attempt was disposed or replaced: reject pending calls and revoke. */
    revoke() {
      if (!settled && !failure) rejectReal(new Error('Native runtime disconnected'));
      fire();
    },
  };
}
export type DeferredRuntimeBridge = ReturnType<typeof createDeferredRuntimeBridge>;
