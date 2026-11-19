import type { SessionConversation } from '@aglit-ai/types';

/** The paged history reader already omits audit files and live-stream snapshots.
 * Keep its renderer contract intact: actions, structured results, approval state
 * and native parent metadata are required to render the recorded conversation.
 * A text-only projection causes incorrect cards and per-pill hydration requests.
 */
export function projectCompactChatHistory(conversation: SessionConversation): SessionConversation {
  const { liveStreamSnapshots, ...history } = conversation;
  return history;
}
