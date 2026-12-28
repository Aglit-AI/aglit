/**
 * What actually happened to an accepted follow-up after it reached the mailbox.
 *
 * The mailbox is the durable acceptance boundary, but acceptance alone is not delivery: an
 * owner parked on its own native question, a pending approval or a declined launch never
 * reads the mailbox. Callers that report "continued" must check this outcome instead of
 * treating any non-error queue result as success.
 */
export type FollowUpDelivery =
  /** A provider turn was started for the message. */
  | 'provider_started'
  /** The message answered a live request_clarification waiter. */
  | 'question_answered'
  /** The owner's native question was closed; its live turn continues and reads the mailbox. */
  | 'question_released'
  /** An owner is running a turn and reads queued input at its next step. */
  | 'live_turn'
  /** Agent coordination: a wake was requested asynchronously. */
  | 'background_wake'
  /** The caller asked not to wake the chat. */
  | 'not_woken'
  /** Nothing will read the message now. */
  | 'not_started';

export interface FollowUpOwnerState {
  /** A provider owner exists for this chat (in this or another runtime generation). */
  owner: boolean;
  /** That owner is in this process and running a turn that reads queued input. */
  consumingInput: boolean;
  /** The owner is parked waiting for a user answer (native question or idle resident). */
  awaitingInput: boolean;
  /** The owner is blocked on a tool approval. */
  pendingApproval: boolean;
}

export interface FollowUpDeliveryInput {
  wakeRequested: boolean;
  deliveredToWaitingClarification: boolean;
  resumedInactiveSession: boolean;
  nativeQuestionReleased: boolean;
  /** Why the native question could not be closed, when a release was attempted. */
  nativeQuestionDecline?: string;
  noPendingRequest?: boolean;
  launchClaimed?: boolean;
  /** A scoped approval may outlive its provider process. */
  pendingNativeApproval?: boolean;
  wakeInBackground: boolean;
  ownerState: FollowUpOwnerState;
}

export interface FollowUpDeliveryOutcome {
  delivery: FollowUpDelivery;
  /** Plain-language reason, present only for not_started and not_woken. */
  blocker?: string;
}

export function classifyFollowUpDelivery(input: FollowUpDeliveryInput): FollowUpDeliveryOutcome {
  if (input.deliveredToWaitingClarification) return { delivery: 'question_answered' };
  if (input.resumedInactiveSession) return { delivery: 'provider_started' };
  if (input.nativeQuestionReleased) return { delivery: 'question_released' };
  const owner = input.ownerState;
  const pendingApproval = owner.pendingApproval || input.pendingNativeApproval;
  if (!pendingApproval && input.wakeInBackground) return { delivery: 'background_wake' };
  if (!pendingApproval && owner.consumingInput) return { delivery: 'live_turn' };
  let blocker = 'No provider turn could be started for the chat.';
  if (pendingApproval) {
    blocker = 'The chat is waiting for a tool approval, so it cannot read the message until that approval is resolved.';
  } else if (input.launchClaimed) {
    blocker = 'An existing provider holds the launch claim. Delivery of the saved message is not confirmed.';
  } else if (owner.awaitingInput && input.noPendingRequest) {
    blocker = 'No pending question was found. The saved message is awaiting a provider turn.';
  } else if (owner.awaitingInput && input.nativeQuestionDecline) {
    blocker = `The provider is waiting for input (${input.nativeQuestionDecline}).`;
  } else if (owner.awaitingInput || owner.owner) {
    blocker = 'The chat has a provider process that is not running a turn and cannot be restarted from here.';
  }
  return input.wakeRequested
    ? { delivery: 'not_started', blocker }
    : { delivery: 'not_woken', blocker: `The chat was not woken. ${blocker}` };
}

export class FollowUpNotDeliveredError extends Error {
  readonly code = 'follow_up_not_delivered';
  constructor(
    readonly sessionId: string,
    readonly blocker: string,
    readonly delivery: FollowUpDelivery | 'unknown'
  ) {
    super(
      `Follow-up was saved in chat ${sessionId} but not delivered: ${blocker} ` +
        'No provider turn started. The message stays in the chat and is read when the chat next runs.'
    );
    this.name = 'FollowUpNotDeliveredError';
  }
}

const DELIVERED: ReadonlySet<FollowUpDelivery> = new Set([
  'provider_started',
  'question_answered',
  'question_released',
  'live_turn',
  'background_wake',
]);

/**
 * A task continuation is "continued" only when something will act on the message now.
 * Throws FollowUpNotDeliveredError otherwise, including when the queue receipt omits its outcome.
 */
export function requireDeliveredTaskContinuation(
  sessionId: string,
  queueResultMeta: Record<string, unknown> | undefined
): FollowUpDelivery {
  const delivery = queueResultMeta?.delivery as FollowUpDelivery | undefined;
  if (delivery && DELIVERED.has(delivery)) return delivery;
  const blocker =
    typeof queueResultMeta?.deliveryBlocker === 'string' && queueResultMeta.deliveryBlocker
      ? queueResultMeta.deliveryBlocker
      : 'The chat did not confirm that anything will read the message.';
  throw new FollowUpNotDeliveredError(sessionId, blocker, delivery ?? 'unknown');
}
