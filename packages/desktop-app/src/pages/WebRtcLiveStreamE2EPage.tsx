import { useEffect, useMemo, useRef, useState } from 'react';

import type { LiveStream } from '@aglit-ai/types';
import { RuntimeApiEndpoint } from '@aglit-ai/types';

import { apiClient } from '../api/api-client';
import { getRuntimeAPI } from '../api/runtime-api';
import { RemoteDesktopWebRtcHostProvider } from '../components/chat/RemoteDesktopWebRtcHost';
import { WebRTCLiveStreamWindow } from '../components/chat/live-stream/WebRTCLiveStreamWindow';
import { p1_browserTools, p1_desktopTools } from '../generated/tool-client';

type RecordedCall = {
  tool: 'browser' | 'desktop';
  reason?: string;
  args: Record<string, unknown>;
};

type RecordedMessage = Record<string, unknown>;

type HarnessState = {
  ready: boolean;
  reliableMessages: RecordedMessage[];
  volatileMessages: RecordedMessage[];
  fallbackCalls: RecordedCall[];
  signalingLog: Array<{ method: string; path: string }>;
  reset: () => void;
  getSnapshot: () => {
    ready: boolean;
    reliableMessages: RecordedMessage[];
    volatileMessages: RecordedMessage[];
    fallbackCalls: RecordedCall[];
    signalingLog: Array<{ method: string; path: string }>;
  };
};

declare global {
  interface Window {
    __AGLIT_WEBRTC_E2E__?: HarnessState;
  }
}

const STREAM_SESSION_ID = 'webrtc-e2e-session';
const STREAM_ID = 'webrtc-e2e-stream';
const STREAM_WINDOW_ID = '644956165';
const STREAM_TAB_ID = '644956165';

const TEST_STREAM: LiveStream = {
  streamId: STREAM_ID,
  appId: 'com.google.Chrome',
  appName: 'Google Chrome',
  windowId: STREAM_WINDOW_ID,
  tabId: STREAM_TAB_ID,
  tabName: 'WebRTC E2E Harness',
  windowName: 'WebRTC E2E Harness',
  timestamp: Date.now(),
  createdAt: Date.now(),
  updatedAt: Date.now(),
  status: 'running',
  sessionId: STREAM_SESSION_ID,
  agentId: 'root-agent',
  frames: [
    {
      type: 'visual',
      path: 'aglit-ai://session/webrtc-e2e/frame.png',
      timestamp: Date.now(),
      captureWidth: 320,
      captureHeight: 180,
      viewportWidth: 320,
      viewportHeight: 180,
    },
  ],
  annotations: [],
};

class FakeDataChannel {
  binaryType: BinaryType = 'blob';
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  id = 1;
  label: string;
  maxPacketLifeTime: number | null = null;
  maxRetransmits: number | null = null;
  negotiated = false;
  ordered = true;
  protocol = '';
  readyState: RTCDataChannelState = 'connecting';
  onbufferedamountlow: ((this: RTCDataChannel, ev: Event) => any) | null = null;
  onclose: ((this: RTCDataChannel, ev: Event) => any) | null = null;
  onclosing: ((this: RTCDataChannel, ev: Event) => any) | null = null;
  onerror: ((this: RTCDataChannel, ev: Event) => any) | null = null;
  onmessage: ((this: RTCDataChannel, ev: MessageEvent) => any) | null = null;
  onopen: ((this: RTCDataChannel, ev: Event) => any) | null = null;
  private readonly bucket: RecordedMessage[];

  constructor(label: string, bucket: RecordedMessage[]) {
    this.label = label;
    this.bucket = bucket;
  }

  close(): void {
    this.readyState = 'closed';
    this.onclose?.call(this as unknown as RTCDataChannel, new Event('close'));
  }

  send(data: string | Blob | ArrayBuffer | ArrayBufferView): void {
    if (typeof data === 'string') {
      try {
        this.bucket.push(JSON.parse(data) as RecordedMessage);
      } catch {
        this.bucket.push({ raw: data });
      }
      return;
    }
    this.bucket.push({ raw: String(data) });
  }

  open(): void {
    this.readyState = 'open';
    this.onopen?.call(this as unknown as RTCDataChannel, new Event('open'));
  }

  addEventListener(): void {}
  removeEventListener(): void {}
  dispatchEvent(): boolean {
    return true;
  }
}

class FakeRTCPeerConnection {
  canTrickleIceCandidates: boolean | null = true;
  connectionState: RTCPeerConnectionState = 'new';
  currentLocalDescription: RTCSessionDescription | null = null;
  currentRemoteDescription: RTCSessionDescription | null = null;
  iceConnectionState: RTCIceConnectionState = 'new';
  iceGatheringState: RTCIceGatheringState = 'new';
  localDescription: RTCSessionDescription | null = null;
  onconnectionstatechange: ((ev: Event) => any) | null = null;
  ondatachannel: ((ev: RTCDataChannelEvent) => any) | null = null;
  onicecandidate: ((ev: RTCPeerConnectionIceEvent) => any) | null = null;
  onicecandidateerror: ((ev: RTCPeerConnectionIceErrorEvent) => any) | null = null;
  oniceconnectionstatechange: ((ev: Event) => any) | null = null;
  onicegatheringstatechange: ((ev: Event) => any) | null = null;
  onnegotiationneeded: ((ev: Event) => any) | null = null;
  onsignalingstatechange: ((ev: Event) => any) | null = null;
  ontrack: ((ev: RTCTrackEvent) => any) | null = null;
  pendingLocalDescription: RTCSessionDescription | null = null;
  pendingRemoteDescription: RTCSessionDescription | null = null;
  remoteDescription: RTCSessionDescription | null = null;
  sctp: RTCSctpTransport | null = null;
  signalingState: RTCSignalingState = 'stable';
  private readonly reliableMessages: RecordedMessage[];
  private readonly volatileMessages: RecordedMessage[];
  private readonly channels: FakeDataChannel[] = [];

  constructor(reliableMessages: RecordedMessage[], volatileMessages: RecordedMessage[]) {
    this.reliableMessages = reliableMessages;
    this.volatileMessages = volatileMessages;
  }

  createDataChannel(label: string) {
    const bucket = label.includes('volatile') ? this.volatileMessages : this.reliableMessages;
    const channel = new FakeDataChannel(label, bucket);
    this.channels.push(channel);
    return channel;
  }

  async createOffer() {
    return { type: 'offer', sdp: 'fake-viewer-offer' };
  }

  async setLocalDescription(description: RTCLocalSessionDescriptionInit | undefined) {
    this.localDescription = {
      type: description?.type ?? 'offer',
      sdp: description?.sdp ?? 'fake-viewer-offer',
      toJSON: () => ({
        type: description?.type ?? 'offer',
        sdp: description?.sdp ?? 'fake-viewer-offer',
      }),
    } as RTCSessionDescription;
    this.iceGatheringState = 'complete';
    this.onicegatheringstatechange?.(new Event('icegatheringstatechange'));
    queueMicrotask(() => {
      this.onicecandidate?.({ candidate: null } as RTCPeerConnectionIceEvent);
    });
  }

  async setRemoteDescription(description: RTCSessionDescriptionInit) {
    this.remoteDescription = {
      type: description.type,
      sdp: description.sdp ?? 'fake-answer',
      toJSON: () => ({ type: description.type, sdp: description.sdp ?? 'fake-answer' }),
    } as RTCSessionDescription;
    this.connectionState = 'connected';
    this.iceConnectionState = 'connected';
    this.onconnectionstatechange?.(new Event('connectionstatechange'));
    this.oniceconnectionstatechange?.(new Event('iceconnectionstatechange'));
    queueMicrotask(() => {
      for (const channel of this.channels) {
        channel.open();
      }
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 360;
      const context = canvas.getContext('2d');
      let frame = 0;
      let animationTimer: number | null = null;
      const drawFrame = () => {
        if (!context) {
          return;
        }
        frame += 1;
        context.fillStyle = '#020617';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.fillStyle = '#38bdf8';
        context.font = 'bold 36px sans-serif';
        context.fillText('WebRTC E2E', 180, 170);
        context.fillStyle = '#e2e8f0';
        context.font = '24px sans-serif';
        context.fillText('Synthetic remote video', 175, 215);
        context.fillStyle = '#f97316';
        context.fillRect(40 + (frame % 120), 270, 48, 48);
      };
      drawFrame();
      const stream =
        typeof canvas.captureStream === 'function' ? canvas.captureStream(30) : new MediaStream();
      animationTimer = window.setInterval(drawFrame, 100);
      const [track] = stream.getVideoTracks();
      track?.addEventListener('ended', () => {
        if (animationTimer != null) {
          window.clearInterval(animationTimer);
          animationTimer = null;
        }
      });
      this.ontrack?.({ track, streams: [stream] } as unknown as RTCTrackEvent);
    });
  }

  async addIceCandidate(): Promise<void> {}
  addTrack() {
    throw new Error('Method not implemented.');
  }
  addTransceiver() {
    return {};
  }
  close(): void {
    this.connectionState = 'closed';
    this.iceConnectionState = 'closed';
  }
  getConfiguration() {
    return {};
  }
  getIdentityAssertion() {
    return Promise.resolve('');
  }
  getLocalStreams() {
    return [];
  }
  getReceivers() {
    return [];
  }
  getRemoteStreams() {
    return [];
  }
  getSenders() {
    return [];
  }
  getStats() {
    return Promise.resolve(new Map() as RTCStatsReport);
  }
  getTransceivers() {
    return [];
  }
  removeTrack(): void {}
  restartIce(): void {}
  setConfiguration(): void {}
  createAnswer() {
    return Promise.resolve({ type: 'answer', sdp: 'fake-answer' });
  }
  setIdentityProvider(): void {}
}

export function WebRtcLiveStreamE2EPage() {
  const [ready, setReady] = useState(false);
  const [mocksInstalled, setMocksInstalled] = useState(false);
  const reliableMessagesRef = useRef<RecordedMessage[]>([]);
  const volatileMessagesRef = useRef<RecordedMessage[]>([]);
  const fallbackCallsRef = useRef<RecordedCall[]>([]);
  const signalingLogRef = useRef<Array<{ method: string; path: string }>>([]);
  const answeredViewerSessionIdsRef = useRef<Set<string>>(new Set());

  const stream = useMemo(() => TEST_STREAM, []);

  useEffect(() => {
    if (window.__AGLIT_WEBRTC_E2E__) {
      window.__AGLIT_WEBRTC_E2E__.ready = ready;
    }
  }, [ready]);

  useEffect(() => {
    const originalApiCall = apiClient.call.bind(apiClient);
    const runtimeApi = getRuntimeAPI();
    const originalRuntimeRequestEndpoint = runtimeApi.requestEndpoint.bind(runtimeApi);
    const originalPeer = window.RTCPeerConnection;
    const originalBrowser = p1_browserTools.browser;
    const originalDesktop = p1_desktopTools.desktop;

    const recordSignaling = (entry: { method: string; path: string }) => {
      signalingLogRef.current.push(entry);
      if (signalingLogRef.current.length > 100) {
        signalingLogRef.current.splice(0, signalingLogRef.current.length - 100);
      }
    };

    const getViewerAnswerEvents = (webrtcSessionId: unknown) => {
      const sessionId =
        typeof webrtcSessionId === 'string' && webrtcSessionId.length > 0
          ? webrtcSessionId
          : 'fake-webrtc-session';
      if (answeredViewerSessionIdsRef.current.has(sessionId)) {
        return { events: [] };
      }
      answeredViewerSessionIdsRef.current.add(sessionId);
      return {
        events: [
          {
            type: 'answer',
            timestamp: Date.now(),
            payload: { sdp: 'fake-answer-sdp' },
          },
        ],
      };
    };

    const reset = () => {
      reliableMessagesRef.current.length = 0;
      volatileMessagesRef.current.length = 0;
      fallbackCallsRef.current.length = 0;
      signalingLogRef.current.length = 0;
      answeredViewerSessionIdsRef.current.clear();
    };

    (window as any).RTCPeerConnection = class extends FakeRTCPeerConnection {
      constructor() {
        super(reliableMessagesRef.current, volatileMessagesRef.current);
      }
    };

    (apiClient as any).call = async ({ method, path }: { method: string; path: string }) => {
      recordSignaling({ method, path });
      if (method === 'POST' && path.endsWith('/remote-desktop/webrtc/sessions')) {
        return { sessionId: 'fake-webrtc-session' };
      }
      if (method === 'POST' && path.includes('/offer')) {
        return { ok: true };
      }
      if (method === 'POST' && path.includes('/ice')) {
        return { ok: true };
      }
      if (method === 'GET' && path.includes('/events?role=viewer')) {
        const sessionId = path.match(/\/webrtc\/sessions\/([^/?]+)/)?.[1];
        return getViewerAnswerEvents(sessionId);
      }
      if (method === 'DELETE' && path.includes('/remote-desktop/webrtc/sessions/')) {
        return { ok: true };
      }
      return originalApiCall({ method, path } as any);
    };

    (runtimeApi as any).requestEndpoint = async (endpoint: string, options?: any) => {
      recordSignaling({
        method: String(endpoint),
        path: JSON.stringify({
          input: options?.input ?? null,
          query: options?.query ?? null,
        }),
      });
      if (endpoint === RuntimeApiEndpoint.CREATE_REMOTE_DESKTOP_WEB_RTC_SESSION) {
        return { sessionId: 'fake-webrtc-session' };
      }
      if (
        endpoint === RuntimeApiEndpoint.SET_REMOTE_DESKTOP_WEB_RTC_OFFER ||
        endpoint === RuntimeApiEndpoint.ADD_REMOTE_DESKTOP_WEB_RTC_ICE_CANDIDATE ||
        endpoint === RuntimeApiEndpoint.DELETE_REMOTE_DESKTOP_WEB_RTC_SESSION
      ) {
        return { ok: true };
      }
      if (endpoint === RuntimeApiEndpoint.GET_REMOTE_DESKTOP_WEB_RTC_EVENTS) {
        if (options?.input?.role === 'viewer') {
          return getViewerAnswerEvents(options?.input?.webrtcSessionId);
        }
        return { events: [] };
      }
      if (endpoint === RuntimeApiEndpoint.LIST_ALL_REMOTE_DESKTOP_WEB_RTC_SESSIONS) {
        return { sessions: [] };
      }
      return originalRuntimeRequestEndpoint(endpoint as any, options);
    };

    (p1_browserTools as any).browser = async (args: Record<string, unknown>, reason?: string) => {
      fallbackCallsRef.current.push({ tool: 'browser', args, reason });
      return { success: true, isError: false };
    };

    (p1_desktopTools as any).desktop = async (args: Record<string, unknown>, reason?: string) => {
      fallbackCallsRef.current.push({ tool: 'desktop', args, reason });
      return { success: true, isError: false };
    };

    window.__AGLIT_WEBRTC_E2E__ = {
      ready: false,
      reliableMessages: reliableMessagesRef.current,
      volatileMessages: volatileMessagesRef.current,
      fallbackCalls: fallbackCallsRef.current,
      signalingLog: signalingLogRef.current,
      reset,
      getSnapshot: () => ({
        ready: window.__AGLIT_WEBRTC_E2E__?.ready ?? false,
        reliableMessages: [...reliableMessagesRef.current],
        volatileMessages: [...volatileMessagesRef.current],
        fallbackCalls: [...fallbackCallsRef.current],
        signalingLog: [...signalingLogRef.current],
      }),
    };

    const timer = window.setTimeout(() => {
      setMocksInstalled(true);
      setReady(true);
      if (window.__AGLIT_WEBRTC_E2E__) {
        window.__AGLIT_WEBRTC_E2E__.ready = true;
      }
    }, 50);

    return () => {
      window.clearTimeout(timer);
      (apiClient as any).call = originalApiCall;
      (runtimeApi as any).requestEndpoint = originalRuntimeRequestEndpoint;
      (window as any).RTCPeerConnection = originalPeer;
      (p1_browserTools as any).browser = originalBrowser;
      (p1_desktopTools as any).desktop = originalDesktop;
      delete window.__AGLIT_WEBRTC_E2E__;
    };
  }, []);

  return (
    <RemoteDesktopWebRtcHostProvider sessionId={STREAM_SESSION_ID}>
      <div className="min-h-screen bg-slate-950 p-6 text-slate-100">
        <div className="mx-auto flex max-w-4xl flex-col gap-4">
          <header className="space-y-1">
            <h1 className="text-xl font-semibold">WebRTC Live Stream E2E Harness</h1>
            <p className="text-sm text-slate-400">
              Drives the real WebRTC live-stream window with mocked signaling and input channels.
            </p>
          </header>
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-3">
            <div className="aspect-video min-h-[360px]">
              {mocksInstalled ? (
                <WebRTCLiveStreamWindow
                  event={stream}
                  variant="full"
                  onChangeStartFrame={() => {}}
                />
              ) : null}
            </div>
          </div>
          <div data-testid="webrtc-e2e-ready" className="text-xs text-slate-400">
            {ready ? 'ready' : 'booting'}
          </div>
        </div>
      </div>
    </RemoteDesktopWebRtcHostProvider>
  );
}
