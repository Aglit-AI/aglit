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
  const ticketId = text(destination.ticketId, 300);
  return {
    taskMessage: {
      senderName,
      destinationLabel: `${recipient}${ticketId ? ` (${ticketId})` : ""}`,
      message: body,
    } satisfies NonNullable<ToolResultMeta["taskMessage"]>,
    navigation: {
      kind: "chat",
      path: `/devices/${encodeURIComponent(destination.deviceId)}/chats/${encodeURIComponent(destination.sessionId)}`,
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
  const fields = ["path", "sessionId", "employeeId", "deviceId"] as const;
  const navigation = Object.fromEntries(
    fields.map((key) => [key, text(nav[key], 1000)]),
  );
  const workspaceId = text(nav.workspaceId, 1000);
  const validNavigation =
    nav.kind === "chat" &&
    fields.every((key) => navigation[key]) &&
    ((workspaceId &&
      navigation.path ===
        `/devices/${encodeURIComponent(navigation.deviceId!)}/workspaces/${encodeURIComponent(workspaceId)}/chats/${encodeURIComponent(navigation.sessionId!)}`) ||
      navigation.path ===
        `/devices/${encodeURIComponent(navigation.deviceId!)}/chats/${encodeURIComponent(navigation.sessionId!)}`);
  return {
    taskMessage: { senderName, destinationLabel, message },
    ...(validNavigation
      ? {
          navigation: {
            kind: "chat",
            ...navigation,
            ...(workspaceId ? { workspaceId } : {}),
          },
        }
      : {}),
  };
}
