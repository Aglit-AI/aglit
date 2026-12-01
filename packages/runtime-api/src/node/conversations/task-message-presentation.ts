import { buildEmployeeChatPath } from "@aglit-ai/types";
import type {
  ConversationLogEntry,
  MessageOrigin,
  SessionMessage,
  ToolResultMeta,
} from "@aglit-ai/types";

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const text = (value: unknown, limit = 8000): string | undefined =>
  typeof value === "string" && value.trim()
    ? value.trim().slice(0, limit)
    : undefined;

/** The stored form of an "X says to Y: message" card. */
export function buildTaskMessageReceipt(
  sender: unknown,
  recipient: unknown,
  ticketId: unknown,
  message: unknown,
): Record<string, unknown> {
  const senderName = text(sender, 300);
  const recipientName = text(recipient, 300);
  const body = text(message);
  if (!senderName || !recipientName || !body) return {};
  const ticket = text(ticketId, 300);
  return {
    source: "task_message",
    taskMessage: {
      senderName,
      destinationLabel: `${recipientName}${ticket ? ` (${ticket})` : ""}`,
      message: body,
    } satisfies NonNullable<ToolResultMeta["taskMessage"]>,
  };
}

/** Call only after delivery acceptance, with resolved sender and exact destination scope. */
export function buildTaskMessagePresentation(
  author: unknown,
  destination: MessageOrigin | undefined,
  message: unknown,
  recipientName: unknown,
): Record<string, unknown> {
  const sender = record(author);
  const origin = record(sender.origin);
  const senderName = text(sender.displayName, 300);
  const recipient = text(recipientName, 300);
  const body = text(message);
  if (
    sender.kind !== "agent" ||
    !sender.id ||
    sender.role === "operator" ||
    !senderName ||
    !recipient ||
    !body ||
    !destination ||
    (sender.id === destination.employeeId &&
      origin.sessionId === destination.sessionId)
  )
    return {};
  const { taskMessage } = buildTaskMessageReceipt(
    senderName, recipient, destination.ticketId, body,
  );
  return {
    taskMessage,
    navigation: {
      kind: "chat",
      path: buildEmployeeChatPath(destination.employeeId, destination),
      sessionId: destination.sessionId,
      employeeId: destination.employeeId,
      deviceId: destination.deviceId,
    },
  };
}

/** A delivered message remains a conversation card outside the bounded tool window. */
export function projectTaskMessageTimelineEntry(
  entry: ConversationLogEntry,
  sessionId: string,
  employeeId: string,
): SessionMessage | undefined {
  if (
    entry.role !== "tool" ||
    entry.is_error === true ||
    entry.metadata?.isExecuting === true
  )
    return undefined;
  const presentation = projectTaskMessagePresentation(entry.metadata);
  const receipt = record(presentation.taskMessage);
  if (!receipt.message || typeof entry.tool_use_id !== "string")
    return undefined;
  return {
    id: `${sessionId}:${employeeId}:task-message:${entry.tool_use_id}`,
    sessionId,
    role: "system",
    content: `${receipt.senderName} says to ${receipt.destinationLabel}: ${receipt.message}`,
    timestamp: new Date(entry.timestamp),
    toolUseId: entry.tool_use_id,
    messageType: "message",
    metadata: { source: "task_message", ...presentation },
  };
}

/** Keep receipts in lightweight live/history projections without nested delivery payloads. */
export function projectTaskMessagePresentation(
  meta: unknown,
): Record<string, unknown> {
  const source = record(meta);
  const receipt = record(source.taskMessage);
  const senderName = text(receipt.senderName, 300);
  const destinationLabel = text(receipt.destinationLabel, 300);
  const message = text(receipt.message);
  if (!senderName || !destinationLabel || !message) return {};
  const nav = record(source.navigation);
  const sessionId = text(nav.sessionId, 1000);
  const employeeId = text(nav.employeeId, 1000);
  const deviceId = text(nav.deviceId, 1000);
  const validNavigation = nav.kind === "chat" && sessionId && employeeId && deviceId;
  return {
    taskMessage: { senderName, destinationLabel, message },
    ...(validNavigation
      ? {
          navigation: {
            kind: "chat",
            sessionId, employeeId, deviceId,
            path: buildEmployeeChatPath(employeeId, { sessionId, deviceId }),
          },
        }
      : {}),
  };
}
