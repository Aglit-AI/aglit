export type VerifiedChatInputTarget = Readonly<{
  employeeId: string;
  sessionId: string;
  messageId: string;
}>;

type Receipt = Readonly<{ digest: string; acceptedAt: number }>;

type Admission =
  | (Receipt & { status: 'accepted' | 'duplicate' })
  | { status: 'conflict' };

interface RuntimeStorage {
  taskRuntime<Result>(action: string, payload: Record<string, unknown>): Promise<Result>;
}

interface NativeMailbox {
  queueVerifiedNativeInput(sessionId: string, digest: string, message: string, acceptedAt: number): boolean;
  hasVerifiedNativeDelivery(sessionId: string, digest: string): boolean;
  hasPending(sessionId: string, idempotencyKey: string): boolean;
}

export class VerifiedChatInputStore {
  constructor(private readonly storage: RuntimeStorage) {}

  admit(target: VerifiedChatInputTarget, input: string, followUpSessionPath: string): Promise<Admission> {
    return this.storage.taskRuntime('chat.verified-input.admit', {
      ...target,
      input,
      followUpSessionPath,
    });
  }

  read(target: VerifiedChatInputTarget): Promise<(Receipt & { pending: boolean }) | null> {
    return this.storage.taskRuntime('chat.verified-input.read', { ...target });
  }

  readPending(target: VerifiedChatInputTarget): Promise<(Receipt & { input: string }) | null> {
    return this.storage.taskRuntime('chat.verified-input.read-pending', { ...target });
  }

  acknowledge(target: VerifiedChatInputTarget, digest: string): Promise<boolean> {
    return this.storage.taskRuntime('chat.verified-input.acknowledge', { ...target, digest });
  }

  async reconcileNativeMailbox(
    target: VerifiedChatInputTarget,
    mailbox: NativeMailbox,
    canPublish: () => boolean
  ): Promise<'missing' | 'delivered' | 'pending' | 'ready'> {
    const pending = await this.readPending(target);
    if (!pending) return 'missing';
    if (mailbox.hasVerifiedNativeDelivery(target.sessionId, pending.digest)) {
      await this.acknowledge(target, pending.digest);
      return 'delivered';
    }
    if (!canPublish()) return 'pending';
    const queued = mailbox.queueVerifiedNativeInput(target.sessionId, pending.digest, pending.input, pending.acceptedAt);
    return queued || mailbox.hasPending(target.sessionId, `verified-input:${pending.digest}`) ? 'ready' : 'pending';
  }
}
