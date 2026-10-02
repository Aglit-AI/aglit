import { buildRemoteChatReturnRoute } from "./remoteChatReturnRoute";
test("returning from Mike chat clears the session while retaining the entire owner scope", () => {
  expect(
    buildRemoteChatReturnRoute({
      agentId: " mike ",
      deviceId: " mike-device ",
      workspaceId: " team ",
    }),
  ).toEqual({
    view: "new-chat",
    sessionId: null,
    mode: "text",
    agentId: "mike",
    sessionInitAgentId: "mike",
    deviceId: "mike-device",
    workspaceId: "team",
  });
});
test("returning to tasks retains the same scope and does not invent an owner", () => {
  expect(buildRemoteChatReturnRoute({}, "tasks")).toEqual({
    view: "tasks",
    sessionId: null,
    mode: "text",
    agentId: null,
    sessionInitAgentId: null,
    deviceId: null,
    workspaceId: null,
  });
});
