import type { MobileAgentSetupAdapter } from './mobile-agent-setup';
/** Private app-owned transport. Installation in a trusted document is a native
 * capability; a URL, agent ID or session ID never enrolls a remote device. */
export type PrivateNativeRuntimeState = {
  version: 1;
  state: 'setup' | 'ready' | 'unavailable' | 'disconnected';
  /** The native installation's actual persistent device ID; required when ready. */
  deviceId?: string;
  voiceAvailable?: boolean;
};

export type PrivateNativeRuntimeRequest = {
  version: 1;
  operationId: string;
  pathParams: Record<string, string>;
  query: Record<string, string | string[]>;
  body?: unknown;
};

export type PrivateNativeRuntimeResponse = {
  status: number;
  headers: Record<string, string>;
  bodyBase64: string;
};

export type PrivateNativeRuntimeStreamEvent =
  | { type: 'open'; status: number; headers: Record<string, string> }
  | { type: 'data'; bytesBase64: string }
  | { type: 'end' }
  | { type: 'error' };

/** Negotiation only; provider credentials never cross into the WebView. */
export interface PrivateNativeVoiceGateway {
  answerOffer(input: { employeeId: string; sessionId: string; callId: string; sdp: string; voice: string }): Promise<{ sdp: string }>;
  stop(callId: string): Promise<void>;
  /** Native audio teardown must not depend on a foreground WebView. */
  onFailure?(listener: (failure: { callId: string; message: string }) => void): () => void;
}

export type MobileAccountAuthProvider = 'google' | 'apple' | 'facebook' | 'x';

export interface PrivateNativeRuntimeBridge {
  version: 1;
  kind: 'mobile';
  getConnectionState(): Promise<PrivateNativeRuntimeState>;
  request(input: PrivateNativeRuntimeRequest): Promise<PrivateNativeRuntimeResponse>;
  openStream(input: PrivateNativeRuntimeRequest, listener: (event: PrivateNativeRuntimeStreamEvent) => void): Promise<() => void>;
  /** Native host invalidation must precede account/runtime replacement. */
  onInvalidated(listener: () => void): () => void;
  connect?(): Promise<void>;
  setup?: MobileAgentSetupAdapter;
  voice?: PrivateNativeVoiceGateway;
  openComputer?(): Promise<void>;
  /** A browser room shares only its sample project. Its local chat windows stay on this device. */
  mountRoomWorkspace?(element: HTMLDivElement | null): void;
  copyRoomLink?(): Promise<void>;
  /** Requests a native confirmation. Only its human Share gesture can adopt memories. */
  memorySharingState?(): Promise<{ shared: boolean }>;
  requestMemorySharing?(enabled?: boolean): Promise<{ shared: boolean }>;
  /** Opens the app-owned account flow from the existing shared account control. */
  signIn?(): Promise<void>;
  /** Protected account bootstrap; invokes the same canonical account-server controller as p1_system. */
  accountServer?(input: import('../account-server/controller').AccountServerAction): Promise<unknown>;
  /** Starts the selected provider directly through native OAuth, without another picker. */
  signInWithProvider?(provider: MobileAccountAuthProvider): Promise<void>;
}
