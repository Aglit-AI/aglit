import {
  buildRemoteBrowserRoutePath,
  type MessageOrigin,
} from "@aglit-ai/types";

/** Read only backend author provenance. A requester or destination is never the source. */
export function getMessageOriginLink(message: {
  metadata?: Record<string, unknown>;
}) {
  const author = message.metadata?.author as
    | Record<string, unknown>
    | undefined;
  if (author?.kind !== "agent") return null;
  const origin = author.origin as MessageOrigin | undefined;
  if (
    !origin ||
    !["task", "chat", "project"].includes(origin.kind) ||
    typeof origin.title !== "string" ||
    !origin.title.trim() ||
    ["employeeId", "sessionId", "deviceId"].some(
      (key) =>
        typeof origin[key as keyof MessageOrigin] !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(
          String(origin[key as keyof MessageOrigin]),
        ),
    ) ||
    origin.employeeId !== author.id
  )
    return null;
  const senderName =
    typeof author.displayName === "string" ? author.displayName.trim() : "";
  if (!senderName) return null;
  const href = buildRemoteBrowserRoutePath("deviceChatSession", {
    deviceId: origin.deviceId,
    sessionId: origin.sessionId,
  });
  const source =
    origin.kind === "task" ? origin.ticketId?.trim() : origin.title.trim();
  return {
    label: `Sent by ${senderName}${source ? ` (${source})` : ""}`,
    href,
  };
}
