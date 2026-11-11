import {
  getVoiceSpeechEntries,
  isNativeApprovalPausedAction,
  type RealtimeVoiceEvent,
  type RealtimeVoiceSession,
  type SessionConversation,
} from '@aglit-ai/types';

export type MobileVoiceScope = {
  deviceId: string;
  employeeId: string;
  sessionId: string;
  title?: string;
};

type Dependencies = {
  /** The authenticated native peer owns chat validation, turns and replies. */
  nativeConversation?: boolean;
  /** Native authenticated identity captured when the microphone is acquired. */
  getAccountId?: () => string | null;
  createCall: (emit: (event: RealtimeVoiceEvent) => void) => RealtimeVoiceSession;
  /** Must use the native account's existing signed/encrypted device session. */
  readConversation: (scope: MobileVoiceScope, signal: AbortSignal) => Promise<SessionConversation>;
  /** Persist the request before canonical dispatch; use clientMessageId for retry identity. */
  dispatchTurn: (scope: MobileVoiceScope, text: string, clientMessageId: string) => Promise<void>;
  createRequestId: () => string;
  startAudioSession: (scope: MobileVoiceScope, conversation?: SessionConversation) => Promise<void>;
  stopAudioSession: () => Promise<void>;
  onEvent: (event: RealtimeVoiceEvent) => void;
  onTurnDispatched?: (scope: MobileVoiceScope, clientMessageId: string) => void;
};

class VoiceOwnershipError extends Error {}

type ActiveCall = {
  accountId: string | null;
  epoch: number;
  scope: MobileVoiceScope;
  abort: AbortController;
  call: RealtimeVoiceSession;
  seen: Set<string>;
  pollTimer: ReturnType<typeof setTimeout> | null;
  pollInFlight: boolean;
  awaitingReplyUntil: number;
};

/** One native microphone owner. No WebView callback performs dispatch or playback. */
export class MobileRealtimeVoiceController {
  private epoch = 0;
  private active: ActiveCall | null = null;
  private lifecycle: Promise<void> = Promise.resolve();
  private dispatchQueue: Promise<void> = Promise.resolve();

  constructor(private dependencies: Dependencies) {}

  private release(): void {
    const active = this.active;
    this.active = null;
    if (!active) return;
    active.abort.abort();
    if (active.pollTimer) clearTimeout(active.pollTimer);
    active.call.stop();
  }

  private validateConversation(scope: MobileVoiceScope, conversation: SessionConversation): void {
    if (conversation.id !== scope.sessionId || conversation.employeeId !== scope.employeeId) {
      throw new VoiceOwnershipError(
        'Voice chat ownership changed. Open the chat again before starting Voice.'
      );
    }
  }

  async start(input: MobileVoiceScope): Promise<void> {
    const scope = { ...input };
    if (!scope.deviceId.trim() || !scope.sessionId.trim() || !scope.employeeId.trim()) {
      throw new Error('Select a chat before starting Voice.');
    }
    const epoch = ++this.epoch;
    this.release();
    const previousLifecycle = this.lifecycle.catch(() => {});
    const transition = previousLifecycle.then(async () => {
      await this.dependencies.stopAudioSession();
      if (epoch !== this.epoch) return;
      const abort = new AbortController();
      const call = this.dependencies.createCall(event => this.receive(epoch, event));
      const active: ActiveCall = {
        accountId: this.dependencies.getAccountId?.() ?? null,
        epoch,
        scope,
        abort,
        call,
        seen: new Set(),
        pollTimer: null,
        pollInFlight: false,
        awaitingReplyUntil: 0,
      };
      this.active = active;
      try {
        let conversation: SessionConversation | undefined;
        if (!this.dependencies.nativeConversation) {
          conversation = await this.dependencies.readConversation(scope, abort.signal);
          if (this.active !== active) return;
          this.validateConversation(scope, conversation);
          this.consumeSpeech(active, conversation, true);
        }
        await this.dependencies.startAudioSession(scope, conversation);
        if (this.active !== active) return;
        await call.start();
        if (this.active === active && !this.dependencies.nativeConversation) void this.poll(active);
      } catch (error) {
        if (this.active === active) {
          this.release();
          await this.dependencies.stopAudioSession();
          throw error;
        }
      }
    });
    this.lifecycle = transition;
    await transition;
  }

  async stop(): Promise<void> {
    ++this.epoch;
    this.release();
    const transition = this.lifecycle
      .catch(() => {})
      .then(() => this.dependencies.stopAudioSession());
    this.lifecycle = transition;
    await transition;
  }

  private receive(epoch: number, event: RealtimeVoiceEvent): void {
    const active = this.active;
    if (!active || active.epoch !== epoch) return;
    if (event.type === 'request') {
      active.awaitingReplyUntil = Date.now() + 30_000;
      if (active.pollTimer) {
        clearTimeout(active.pollTimer);
        active.pollTimer = setTimeout(() => void this.poll(active), 250);
      }
      const id = this.dependencies.createRequestId();
      // Completed turns remain accepted work after Stop Voice. Stop only ends the audio call.
      // The dispatcher owns durable persistence and canonical idempotent retry.
      this.dispatchQueue = this.dispatchQueue
        .catch(() => {})
        .then(async () => {
          if (active.accountId && this.dependencies.getAccountId?.() !== active.accountId) {
            throw new VoiceOwnershipError('Voice account changed before this turn was saved.');
          }
          await this.dependencies.dispatchTurn(active.scope, event.text, id);
          this.dependencies.onTurnDispatched?.(active.scope, id);
        })
        .catch(() => {
          if (this.active === active) {
            this.dependencies.onEvent({
              type: 'error',
              message: 'Unable to send the Voice request. Open the chat to retry.',
            });
            void this.stop();
          }
        });
      // The browser renders this as recognition only. Native dispatch above owns the user card.
    }
    this.dependencies.onEvent(event);
    if (event.type === 'error') void this.stop();
  }

  private consumeSpeech(
    active: ActiveCall,
    conversation: SessionConversation,
    seed: boolean
  ): void {
    for (const entry of getVoiceSpeechEntries(
      conversation.messages,
      conversation.toolExecutions ?? []
    )) {
      const keys = [entry.key, ...entry.aliases];
      const alreadySpoken = keys.some(key => active.seen.has(key));
      keys.forEach(key => active.seen.add(key));
      if (!seed && !alreadySpoken) {
        active.awaitingReplyUntil = 0;
        active.call.speak(entry.text);
      }
    }
    const approval = conversation.pausedAction;
    if (isNativeApprovalPausedAction(approval) && approval.status === 'pending') {
      const text = approval.approvalRequest || approval.message || approval.permission?.description;
      const key = `approval:${approval.id}`;
      if (text?.trim() && !active.seen.has(key)) {
        active.seen.add(key);
        active.call.speak(`Approval needed. ${text}`);
      }
    }
  }

  private async poll(active: ActiveCall): Promise<void> {
    if (this.active !== active || active.pollInFlight) return;
    active.pollTimer = null;
    active.pollInFlight = true;
    try {
      const conversation = await this.dependencies.readConversation(
        active.scope,
        active.abort.signal
      );
      if (this.active !== active) return;
      this.validateConversation(active.scope, conversation);
      this.consumeSpeech(active, conversation, false);
    } catch (error) {
      const status =
        error && typeof error === 'object' && 'status' in error
          ? Number((error as { status: unknown }).status)
          : null;
      if (
        this.active === active &&
        (error instanceof VoiceOwnershipError || status === 401 || status === 403 || status === 404)
      ) {
        this.dependencies.onEvent({
          type: 'error',
          message: 'Voice chat access changed. Open the chat again to reconnect.',
        });
        void this.stop();
      }
      // Transient network failures retain the call; authorization failures release the mic.
    } finally {
      active.pollInFlight = false;
      if (this.active === active) {
        active.pollTimer = setTimeout(
          () => {
            void this.poll(active);
          },
          active.awaitingReplyUntil > Date.now() ? 500 : 2_000
        );
      }
    }
  }
}
