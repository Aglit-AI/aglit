import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readTaskAssignmentPresentation } from "@aglit-ai/runtime-api/node/conversations/task-assignment-presentation";
import { projectTaskMessageTimelineEntry } from "@aglit-ai/runtime-api/node/conversations/task-message-presentation";
import { getMessageOriginLink } from "../../../../src/components/chat/text/messageOrigin";

test("labels the verified sending agent and public ticket while preserving its source link", () => {
  const author = {
    kind: "agent",
    id: "agle",
    displayName: "Agle",
    origin: {
      kind: "task",
      title: "Deployment",
      taskId: "internal-task",
      ticketId: "AGLE-2737",
      employeeId: "agle",
      sessionId: "source-chat",
      deviceId: "source-device",
    },
  };
  assert.deepEqual(getMessageOriginLink({ metadata: { author } }), {
    label: "Sent by Agle (AGLE-2737)",
    href: "/chats?employeeId=agle&sessionId=source-chat&deviceId=source-device",
  });
  assert.equal(
    getMessageOriginLink({
      metadata: { author: { ...author, displayName: undefined } },
    }),
    null,
  );
  assert.equal(
    getMessageOriginLink({ metadata: { author: { ...author, id: "other" } } }),
    null,
  );
  assert.equal(
    getMessageOriginLink({
      metadata: {
        author: {
          ...author,
          origin: { ...author.origin, ticketId: undefined },
        },
      },
    })?.label,
    "Sent by Agle",
  );
});

for (const [toolName, action] of [
  ["p1_chat", "send_message"],
  ["p1_chat", "queue_message"],
  ["p1_task", "continue"],
])
  test(`restores only the accepted ${toolName} ${action} receipt from its matching session audit`, async () => {
    const sessionPath = await fs.mkdtemp(
      path.join(os.tmpdir(), "message-recovery-"),
    );
    try {
      await fs.mkdir(path.join(sessionPath, "tool-use"));
      const toolUseFilePath = path.join(
        sessionPath,
        "tool-use",
        "timestamp_send.json",
      );
      const args = {
        action,
        session_id: "destination",
        employee_id: "agle",
        message: "Please review.",
      };
      const receipt = {
        taskMessage: {
          senderName: "Agle",
          destinationLabel: "Agle (AGLE-2715)",
          message: args.message,
        },
      };
      const artifact = {
        request: { toolName, arguments: args },
        response: { _meta: receipt, isError: false },
      };
      await fs.writeFile(toolUseFilePath, JSON.stringify(artifact));
      const options = {
        sessionPath,
        toolUseFilePath,
        toolName,
        executionId: "send",
        arguments: args,
      };
      const metadata = await readTaskAssignmentPresentation(options);
      assert.deepEqual(metadata, receipt);
      const entry = {
        role: "tool",
        tool_name: toolName,
        tool_use_id: "send",
        timestamp: "2026-10-07T17:00:00Z",
        arguments: args,
        metadata,
      } as any;
      const card = projectTaskMessageTimelineEntry(entry, "sender", "agle");
      assert.equal(card?.id, "sender:agle:task-message:send");
      assert.equal(card?.toolUseId, "send");
      assert.deepEqual(card?.metadata, { source: "task_message", ...receipt });
      for (const argumentsOverride of [
        { ...args, session_id: "other" },
        { ...args, message: "Different send" },
      ])
        assert.deepEqual(
          await readTaskAssignmentPresentation({
            ...options,
            arguments: argumentsOverride,
          }),
          {},
        );
      assert.deepEqual(
        await readTaskAssignmentPresentation({
          ...options,
          executionId: "other",
        }),
        {},
      );
      await fs.writeFile(
        toolUseFilePath,
        JSON.stringify({
          ...artifact,
          response: { ...artifact.response, isError: true },
        }),
      );
      assert.deepEqual(await readTaskAssignmentPresentation(options), {});
      assert.equal(
        projectTaskMessageTimelineEntry(
          { ...entry, is_error: true },
          "sender",
          "agle",
        ),
        undefined,
      );
      const outside = path.join(sessionPath, "outside_send.json");
      await fs.writeFile(outside, JSON.stringify(artifact));
      assert.deepEqual(
        await readTaskAssignmentPresentation({
          ...options,
          toolUseFilePath: outside,
        }),
        {},
      );
    } finally {
      await fs.rm(sessionPath, { recursive: true, force: true });
    }
  });
