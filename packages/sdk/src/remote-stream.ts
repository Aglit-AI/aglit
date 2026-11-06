/** The transport must bind this target through the existing authorized direct peer. */
export type RemoteStreamTarget =
  | { streamType: 'app'; appId: string; windowId: string }
  | { streamType: 'desktop'; displayId: number };

export type RemoteStreamBinding = {
  employeeId: string;
  deviceId: string;
  sessionId: string;
  streamId: string;
  target: RemoteStreamTarget;
};

export type RemoteStreamState = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'closed';

export type RemoteStreamInput =
  | { type: 'move' | 'click'; x: number; y: number; coordinateSystem: 'display' | 'window'; clickType?: 'left' | 'right' }
  | { type: 'drag'; fromX: number; fromY: number; toX: number; toY: number; coordinateSystem: 'display' | 'window' }
  | { type: 'key'; key: string; modifiers: { shift: boolean; control: boolean; option: boolean; command: boolean } } &
    ({ keyEvent: 'press'; keyHoldId?: never; keyHoldRenew?: never } |
     { keyEvent: 'down'; keyHoldId: string; keyHoldRenew?: true } |
     { keyEvent: 'up'; keyHoldId: string; keyHoldRenew?: never });

export type RemoteStreamHandlers = {
  onStream(stream: MediaStream | null): void;
  onStateChange(state: RemoteStreamState): void;
  onInputStateChange(ready: boolean): void;
  onControlChange(state: { hasControl: boolean }): void;
  onError(error: unknown): void;
};

export type RemoteStreamConnection = {
  /** Confirmed by the actual native helper, never inferred from an SDK version. */
  heldKeys?: { readonly leaseTimeoutMs: 2000; readonly renewIntervalMs: 250 };
  /** Already scoped to binding; this UI never supplies or overrides routing fields. */
  sendInput?(input: RemoteStreamInput): void;
  requestControl?(): void;
  /** Release this viewer's held keys and stream lease, never the device publisher. */
  close(): Promise<void>;
};

/**
 * Supply the existing authenticated, encrypted direct ICE/TURN integration.
 * A site cookie is not a device credential or a substitute for runtime authorization.
 */
export type RemoteStreamTransport = {
  readonly binding: Readonly<RemoteStreamBinding>;
  connect(handlers: RemoteStreamHandlers, signal: AbortSignal): Promise<RemoteStreamConnection>;
};

export type RemoteStreamOptions = {
  transport: RemoteStreamTransport;
  title?: string;
  /** App streams only; read-only by default. Desktop input is unsupported. */
  interactive?: boolean;
  /** App-only; requires native renewable ownership. Defaults to complete presses. */
  keyboardMode?: 'press' | 'hold';
  onStateChange?: (state: RemoteStreamState) => void;
  onControlChange?: (state: { hasControl: boolean }) => void;
  onError?: (error: unknown) => void;
};

export type RemoteStreamSurface = {
  element: HTMLDivElement;
  video: HTMLVideoElement;
  connect(): Promise<void>;
  requestControl(): void;
  /** Closes this viewer, never the device publisher or another viewer. */
  destroy(): Promise<void>;
};

/**
 * Framework-neutral app/desktop viewer using the same realtime transport as Aglit.
 * No app launch, capture start, credentials or account grants are created here.
 */
export function mountRemoteStream(container: HTMLElement, options: RemoteStreamOptions): RemoteStreamSurface {
  for (const value of [options.transport.binding.employeeId, options.transport.binding.deviceId, options.transport.binding.sessionId, options.transport.binding.streamId]) {
    if (typeof value !== 'string' || !value.trim()) throw new Error('An exact authorized stream scope is required');
  }
  const target = Object.freeze({ ...options.transport.binding.target });
  if (target.streamType === 'app') {
    if (!target.appId.trim() || !target.windowId.trim()) throw new Error('An exact app/window target is required');
  } else if (target.streamType !== 'desktop' || !Number.isSafeInteger(target.displayId) || target.displayId < 1) {
    throw new Error('An exact desktop display target is required');
  }
  if (target.streamType === 'desktop' && options.interactive) {
    throw new Error('Desktop streams are view-only until verified logical display bounds are available');
  }
  if (options.keyboardMode === 'hold' && (target.streamType !== 'app' || options.interactive !== true)) {
    throw new Error('Held keys require an interactive app stream');
  }
  const doc = container.ownerDocument;
  const root = doc.createElement('div');
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', options.title ?? (target.streamType === 'app' ? 'Remote app' : 'Remote desktop'));
  const video = doc.createElement('video');
  video.autoplay = true;
  video.playsInline = true;
  video.muted = true;
  video.tabIndex = options.interactive ? 0 : -1;
  video.style.cssText = 'display:block;width:100%;height:100%;object-fit:contain;background:#000';
  if (options.interactive) video.style.touchAction = 'none';
  const status = doc.createElement('div');
  status.setAttribute('role', 'status');
  status.textContent = 'Ready to connect';
  const control = doc.createElement('button');
  control.type = 'button';
  control.textContent = 'Take control';
  control.hidden = options.interactive !== true;
  control.disabled = true;
  root.append(video, status, control);
  container.append(root);
  let destroyed = false;
  let inputReady = false;
  let hasControl = false;
  let connecting: Promise<void> | null = null;
  let pendingPointer: { x: number; y: number } | null = null;
  let pointerTimer: ReturnType<typeof setTimeout> | null = null;
  let activePointer: number | null = null;
  let pressedAt: { x: number; y: number; clickType: 'left' | 'right' } | null = null;
  const heldKeys = new Map<string, Extract<RemoteStreamInput, { type: 'key' }> & { keyEvent: 'down'; keyHoldId: string }>();
  let keyRenewal: ReturnType<typeof setInterval> | null = null;
  const removers: Array<() => void> = [];
  const reportError = (error: unknown) => {
    if (destroyed) return;
    status.textContent = 'Stream unavailable';
    options.onError?.(error);
  };
  let connection: RemoteStreamConnection | null = null;
  const abort = new AbortController();
  const handlers: RemoteStreamHandlers = {
    onStream: stream => {
      if (destroyed) return;
      video.srcObject = stream;
      if (stream) void video.play().catch(error => {
        if (!destroyed) {
          status.textContent = 'Select the video to play';
          options.onError?.(error);
        }
      });
    },
    onStateChange: state => {
      if (destroyed) return;
      status.textContent = state === 'connected' ? 'Connected' : state;
      options.onStateChange?.(state);
    },
    onInputStateChange: ready => {
      if (destroyed) return;
      if (!ready) releaseKeys();
      inputReady = ready;
      if (!ready) { hasControl = false; releasePointer(); }
      control.disabled = !ready;
    },
    onControlChange: state => {
      if (destroyed) return;
      if (!state.hasControl) releaseKeys();
      hasControl = state.hasControl;
      control.textContent = hasControl ? 'You have control' : 'Take control';
      options.onControlChange?.(state);
    },
    onError: reportError,
  };
  const canInput = () => !destroyed && options.interactive === true && inputReady && hasControl && !!connection?.sendInput;
  const send = (packet: RemoteStreamInput) => {
    if (!canInput()) return false;
    try { connection!.sendInput!(packet); return true; } catch (error) { reportError(error); return false; }
  };
  const coordinates = (event: PointerEvent) => {
    const rect = video.getBoundingClientRect();
    if (!video.videoWidth || !video.videoHeight || !rect.width || !rect.height) return null;
    const scale = Math.min(rect.width / video.videoWidth, rect.height / video.videoHeight);
    const x = (event.clientX - rect.left - (rect.width - video.videoWidth * scale) / 2) / scale;
    const y = (event.clientY - rect.top - (rect.height - video.videoHeight * scale) / 2) / scale;
    if (x < 0 || y < 0 || x >= video.videoWidth || y >= video.videoHeight) return null;
    return {
      x: Math.min(video.videoWidth - 1, Math.round(x)),
      y: Math.min(video.videoHeight - 1, Math.round(y)),
    };
  };
  const coordinateSystem = target.streamType === 'desktop' ? 'display' : 'window';
  const listen = <K extends keyof HTMLElementEventMap>(element: HTMLElement, event: K, handler: (event: HTMLElementEventMap[K]) => void) => {
    element.addEventListener(event, handler);
    removers.push(() => element.removeEventListener(event, handler));
  };
  const releasePointer = () => {
    if (pointerTimer != null) clearTimeout(pointerTimer);
    pointerTimer = null;
    pendingPointer = null;
    pressedAt = null;
    if (activePointer != null && video.hasPointerCapture(activePointer)) video.releasePointerCapture(activePointer);
    activePointer = null;
  };
  const releaseKeys = () => {
    if (keyRenewal !== null) clearInterval(keyRenewal);
    keyRenewal = null;
    const released = [...heldKeys.values()]; heldKeys.clear();
    for (const packet of released) send({ type: 'key', key: packet.key, keyEvent: 'up', keyHoldId: packet.keyHoldId, modifiers: packet.modifiers });
  };
  const focusedForKeys = () => doc.visibilityState === 'visible' && doc.hasFocus() && doc.activeElement === video;
  const renewKeys = () => {
    if (!canInput() || !focusedForKeys()) { releaseKeys(); return; }
    for (const packet of heldKeys.values()) if (!send({ ...packet, keyHoldRenew: true })) { releaseKeys(); return; }
  };
  listen(control, 'click', () => { if (!destroyed && options.interactive) connection?.requestControl?.(); });
  listen(video, 'click', () => { void video.play().catch(reportError); });
  if (options.interactive) {
    listen(video, 'contextmenu', event => { if (canInput()) event.preventDefault(); });
    listen(video, 'pointerdown', event => {
      if (!canInput() || activePointer != null || (event.button !== 0 && event.button !== 2)) return;
      const point = coordinates(event);
      if (!point) return;
      event.preventDefault();
      video.focus();
      if (pointerTimer != null) clearTimeout(pointerTimer);
      pointerTimer = null;
      pendingPointer = null;
      activePointer = event.pointerId;
      video.setPointerCapture(event.pointerId);
      pressedAt = { ...point, clickType: event.button === 2 ? 'right' : 'left' };
    });
    listen(video, 'pointermove', event => {
      if (!canInput() || (activePointer != null && activePointer !== event.pointerId)) return;
      const point = coordinates(event);
      if (!point) return;
      // Complete drags are emitted on pointerup. Do not leave a native button
      // down if the page or connection disappears in the middle of a gesture.
      if (activePointer != null) return;
      pendingPointer = point;
      if (pointerTimer == null) pointerTimer = setTimeout(() => {
        pointerTimer = null;
        const point = pendingPointer;
        pendingPointer = null;
        if (point) send({ type: 'move', ...point, coordinateSystem });
      }, 16);
    });
    listen(video, 'pointerup', event => {
      if (event.pointerId !== activePointer) return;
      const point = coordinates(event);
      if (pressedAt && point && canInput()) {
        if (pressedAt.clickType === 'left' && Math.hypot(point.x - pressedAt.x, point.y - pressedAt.y) > 4) {
          send({ type: 'drag', fromX: pressedAt.x, fromY: pressedAt.y, toX: point.x, toY: point.y, coordinateSystem });
        } else {
          send({ type: 'click', ...point, clickType: pressedAt.clickType, coordinateSystem });
        }
      }
      releasePointer();
    });
    listen(video, 'pointercancel', releasePointer);
    listen(video, 'lostpointercapture', releasePointer);
    listen(video, 'blur', releasePointer);
    listen(video, 'blur', releaseKeys);
    const onVisibility = () => { if (doc.visibilityState !== 'visible') { releaseKeys(); releasePointer(); } };
    const onWindowBlur = () => { releaseKeys(); releasePointer(); };
    doc.addEventListener('visibilitychange', onVisibility);
    doc.defaultView?.addEventListener('blur', onWindowBlur);
    removers.push(() => { doc.removeEventListener('visibilitychange', onVisibility); doc.defaultView?.removeEventListener('blur', onWindowBlur); });
    listen(video, 'keydown', event => {
      if (!canInput() || event.isComposing || ['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return;
      event.preventDefault();
      const key = ({ ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', ' ': 'space' } as Record<string, string>)[event.key]
        ?? event.key.toLowerCase();
      const modifiers = { shift: event.shiftKey, control: event.ctrlKey, option: event.altKey, command: event.metaKey };
      if (options.keyboardMode === 'hold') {
        if (!focusedForKeys() || !connection?.heldKeys || heldKeys.has(event.code) || event.repeat) return;
        if (heldKeys.size >= 32) { reportError(new Error('Too many simultaneous app keys')); return; }
        const packet = { type: 'key' as const, key, keyEvent: 'down' as const, keyHoldId: crypto.randomUUID(), modifiers };
        if (send(packet)) {
          heldKeys.set(event.code, packet);
          if (keyRenewal === null) keyRenewal = setInterval(renewKeys, connection.heldKeys.renewIntervalMs);
        }
        return;
      }
      // Native execution owns both halves of every press. Browser key repeat
      // sends more complete presses without retaining native held-key state.
      const packet: Extract<RemoteStreamInput, { type: 'key' }> = { type: 'key', key, keyEvent: 'press', modifiers };
      send(packet);
    });
    listen(video, 'keyup', event => {
      if (canInput()) event.preventDefault();
      const packet = heldKeys.get(event.code);
      if (!packet) return;
      heldKeys.delete(event.code);
      if (!heldKeys.size && keyRenewal !== null) { clearInterval(keyRenewal); keyRenewal = null; }
      send({ type: 'key', key: packet.key, keyEvent: 'up', keyHoldId: packet.keyHoldId, modifiers: packet.modifiers });
    });
  }
  return {
    element: root,
    video,
    async connect() {
      if (destroyed) throw new Error('Remote stream surface was destroyed');
      if (connection) return;
      if (!connecting) connecting = options.transport.connect(handlers, abort.signal).then(async next => {
        if (destroyed) { await next.close(); return; }
        if (options.keyboardMode === 'hold' && !next.heldKeys) {
          await next.close();
          throw new Error('This runtime does not advertise safe app held-key support');
        }
        connection = next;
        if (!options.interactive) control.hidden = true;
      }).catch(error => {
        reportError(error);
        throw error;
      }).finally(() => { connecting = null; });
      await connecting;
    },
    requestControl() { if (!destroyed && options.interactive) connection?.requestControl?.(); },
    async destroy() {
      if (destroyed) return;
      releaseKeys();
      releasePointer();
      destroyed = true;
      if (pointerTimer != null) clearTimeout(pointerTimer);
      for (const remove of removers) remove();
      video.pause();
      video.srcObject = null;
      root.remove();
      abort.abort();
      // connect() owns cleanup if a connection arrives after this surface is removed.
      const current = connection;
      connection = null;
      if (current) await current.close();
    },
  };
}

export function mountAppStream(container: HTMLElement, options: RemoteStreamOptions): RemoteStreamSurface {
  if (options.transport.binding.target.streamType !== 'app') throw new Error('An app stream binding is required');
  return mountRemoteStream(container, options);
}

export function mountDesktopStream(container: HTMLElement, options: RemoteStreamOptions): RemoteStreamSurface {
  if (options.transport.binding.target.streamType !== 'desktop') throw new Error('A desktop stream binding is required');
  return mountRemoteStream(container, options);
}
