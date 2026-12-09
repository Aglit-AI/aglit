import type { HandoffUnreachableError } from './chatRouteTarget';

const reasons: Record<string, string> = {
  handoff_holder_unreachable: 'is offline or not responding',
  handoff_holder_not_team_computer: 'is not an enrolled computer of this team',
  handoff_relay_unsupported: 'runs an older Aglit app that cannot share hand-off views; update it',
  handoff_viewer_not_participant: 'does not list you as a participant of this chat',
  handoff_relay_not_in_chain: 'does not recognize the computer relaying the request',
  handoff_chat_not_found: 'no longer has this chat',
};

/** Says where a handed-off task is and what would make it readable from this browser. */
export function describeUnreachableHandoff(error: HandoffUnreachableError,
  name: (deviceId: string) => string | null | undefined): string {
  const holder = error.holder.name || name(error.holder.deviceId) || 'another computer';
  if (!error.via) {
    return `This task moved to ${holder}, and this browser cannot reach it. ` +
      `Pair this browser with ${holder}, or open the task from a computer you are verified with that held it earlier.`;
  }
  const via = name(error.via.deviceId) || 'the computer you opened it from';
  const reason = error.code ? reasons[error.code] : null;
  if (error.code === 'handoff_viewer_not_participant' || error.code === 'handoff_relay_not_in_chain' ||
      error.code === 'handoff_chat_not_found')
    return `This task moved to ${holder}, but ${holder} ${reason}. Ask someone on that chat to add you, or pair this browser with ${holder}.`;
  if (reason) return `This task moved to ${holder}. ${via} tried to read it for you, but ${holder} ${reason}. ` +
    `Pair this browser with ${holder} to open it directly.`;
  if (error.status === 403 || error.status === 401)
    return `This task moved to ${holder}. ${via} could not read it for you: access was refused. Pair this browser with ${holder} to open it directly.`;
  return `This task moved to ${holder}, which cannot be reached from this browser or through ${via} right now. ` +
    `Try again when ${holder} is online, or pair this browser with it.`;
}
