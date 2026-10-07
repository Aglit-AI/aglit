import { getMessageOriginLink } from "./messageOrigin";
import { resolveMessageSenderLabel } from "./messageAuthor";

const origin = {
  kind: "task",
  title: "Review branches",
  agentId: "agle",
  sessionId: "source-chat",
  deviceId: "source-device",
  taskId: "source-task",
  ticketId: "AGLI-2657",
};
const message = (value: unknown = origin) => ({
  metadata: {
    author: { kind: "agent", id: "agle", displayName: "Agle", origin: value },
  },
});

it("renders a scheduled launch with its persisted agent and public task subheader", () => {
  const launch = {
    metadata: {
      source: "p1_chat",
      sourceDetail: "background_task_execution",
      author: {
        kind: "agent",
        id: "agle",
        displayName: "Agle",
        origin: { ...origin, taskId: "scheduled-task", ticketId: "AGLI-2717" },
      },
    },
  };
  expect(
    resolveMessageSenderLabel({ message: launch, isAssistantMessage: false }),
  ).toBe("Agle");
  expect(getMessageOriginLink(launch)).toEqual({
    label: "Sent by Agle (AGLI-2717)",
    href: "/employees/source-device/chats/source-chat",
  });
});

it.each([
  ["task", "task"],
  ["chat", "chat"],
  ["project", "Project"],
])("links the sending %s to its exact chat", (kind) => {
  expect(getMessageOriginLink(message({ ...origin, kind }))).toEqual({
    label: `Sent by Agle (${kind === "task" ? "AGLI-2657" : "Review branches"})`,
    href: "/employees/source-device/chats/source-chat",
  });
});
it("preserves source navigation without exposing an internal task ID", () => {
  expect(
    getMessageOriginLink(message({ ...origin, ticketId: undefined }))?.label,
  ).toBe("Sent by Agle");
  expect(
    getMessageOriginLink(
      message({ ...origin, ticketId: undefined, taskId: undefined }),
    )?.label,
  ).toBe("Sent by Agle");
});
it("does not infer source from a requester, receiving task or prose", () => {
  expect(
    getMessageOriginLink({
      metadata: {
        taskId: "receiving-task",
        requestedByEmail: "allen@aglit.ai",
      },
    }),
  ).toBeNull();
  expect(
    getMessageOriginLink({
      metadata: { author: { kind: "agent", id: "agle" } },
    }),
  ).toBeNull();
});
it.each([
  { ...origin, agentId: "mike" },
  { ...origin, deviceId: "../other" },
  { ...origin, sessionId: "" },
  { ...origin, kind: "unknown" },
  { ...origin, title: "" },
])("rejects malformed or mismatched provenance", (invalid) => {
  expect(getMessageOriginLink(message(invalid))).toBeNull();
});
