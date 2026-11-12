import type { AcceptedChatRequest, ChatAideReceipt } from '../task/chat-aide-admission-service';

/** A controlled follow-up is durable input for its existing task, not a new
 * provider invocation. Account/model preparation belongs to task dispatch. */
export async function acceptControlledChatFollowUp(
  input: Omit<AcceptedChatRequest, 'attachments'>,
  dependencies: {
    persistAttachments(): Promise<readonly unknown[]>;
    accept(request: AcceptedChatRequest): Promise<ChatAideReceipt | null>;
    logMessage(attachments: readonly unknown[]): void;
  }
): Promise<ChatAideReceipt | null> {
  const attachments = await dependencies.persistAttachments();
  const receipt = await dependencies.accept({ ...input, attachments });
  if (receipt) dependencies.logMessage(attachments);
  return receipt;
}
