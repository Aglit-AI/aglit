// Run with node --test scripts/dev/recent-conversation-preview.test.cjs.
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const assert = require("node:assert/strict");
const { describe, it } = require("node:test");

// Execute the real bounded projection functions without loading the unrelated UI/service
// dependency graphs. These fixtures exercise chronology and visibility, not source strings.
const repo = path.resolve(__dirname, "../..");
const panel = fs.readFileSync(
  path.join(
    repo,
    "packages/desktop-app/src/components/RecentConversationsPanel.tsx",
  ),
  "utf8",
);
const history = fs.readFileSync(
  path.join(
    repo,
    "packages/desktop-app/api/src/services/chat/chat-history-service.ts",
  ),
  "utf8",
);
const section = (source, start, end) =>
  source.slice(
    source.indexOf(start),
    source.indexOf(end, source.indexOf(start)),
  );
const compile = (source) =>
  ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  }).outputText;
const reasonModule = { exports: {} };
new Function(
  "exports",
  compile(
    fs.readFileSync(
      path.join(
        repo,
        "packages/desktop-app/src/components/chat/utils/toolReason.ts",
      ),
      "utf8",
    ),
  ),
)(reasonModule.exports);
const preview = new Function(
  "resolveToolReason",
  compile(
    [
      "const TOOL_EXECUTION_PREVIEW_SCAN_LIMIT = 100;",
      section(
        panel,
        "const toTimestampMs =",
        "const getConversationLastVisibleMessageActivityMs =",
      ),
      section(
        panel,
        "const asRecord =",
        "const isRenderablePreviewFramePath =",
      ),
      section(
        panel,
        "const isVisibleToolExecutionRecord =",
        "const extractPreviewFramePathFromMeta =",
      ),
      section(
        panel,
        "const resolveLatestVisibleToolReason =",
        "/*\nconst normalizePausedAction =",
      ),
      "return resolveRecentConversationPreviewParts;",
    ].join("\n"),
  ),
)(reasonModule.exports.resolveToolReason);

const Scanner = new Function(
  "sanitizeRecoveryScaffoldContent",
  "providerMessageType",
  compile(
    [
      "class Scanner {",
      section(
        history,
        "  private async scanConversationLogLight(",
        "\n  /**\n   * Load agent name",
      ),
      "}",
      "return Scanner;",
    ].join("\n"),
  ),
)(
  (content) => content,
  (_role, metadata) => metadata?.messageType,
);

const time = (second) =>
  `2026-10-07T06:00:${String(second).padStart(2, "0")}.000Z`;
const user = { role: "user", content: "Continue the work", timestamp: time(0) };
const error = {
  role: "assistant",
  content: "Codex error: connection interrupted",
  timestamp: time(1),
};
const thought = {
  role: "assistant",
  content: "Checking the latest build",
  timestamp: time(3),
  metadata: { messageType: "thought" },
};
const tool = {
  role: "tool",
  tool_name: "p1_file",
  tool_use_id: "read",
  timestamp: time(4),
  arguments: { x_aglit_ai_tool_reason: "Reading new output" },
};
const final = {
  role: "tool",
  tool_name: "p1_system",
  timestamp: time(2),
  hiddenFromConversation: true,
  arguments: { action: "respond_to_user", finalMessage: "The fix is complete" },
};
const scan = async (entries) => {
  const scanner = new Scanner();
  scanner.readLightweightTimelineEntries = async () => entries;
  scanner.isConversationEntryHidden = (entry) =>
    entry.hiddenFromConversation === true;
  scanner.extractTaskTitleFromMessage = () => null;
  scanner.normalizePreviewSnippet = (text) => text?.trim() || null;
  scanner.buildTitleFromUserMessage = (text) => text;
  scanner.extractCompletedRespondToUserText = (entry) =>
    entry.arguments?.action === "respond_to_user"
      ? entry.arguments.finalMessage
      : null;
  return scanner.scanConversationLogLight("fixture");
};

describe("saved recent conversation previews", () => {
  for (const [label, entry, text, kind] of [
    ["reasoning", thought, "Checking the latest build", "assistant_thought"],
    ["tool activity", tool, "Reading new output", "reason"],
    [
      "response",
      { ...error, content: "Recovered successfully", timestamp: time(5) },
      "Recovered successfully",
      "assistant_response",
    ],
  ])
    it(`replaces an earlier Codex error with newer ${label}`, async () => {
      const result = await scan([user, error, entry]);
      assert.equal(result.recentPreviewLatestMessage, text);
      assert.equal(result.recentPreviewLatestKind, kind);
    });

  it("keeps a newer error visible and ignores hidden activity", async () => {
    const result = await scan([
      user,
      thought,
      { ...error, timestamp: time(5) },
      { ...tool, timestamp: time(6), hiddenFromConversation: true },
    ]);
    assert.equal(result.recentPreviewLatestMessage, error.content);
  });

  it("keeps the audited final reply over a duplicate provider postscript", async () => {
    assert.equal(
      (await scan([user, final, thought])).recentPreviewLatestMessage,
      "The fix is complete",
    );
  });

  it("shows resumed work after an audited reply", async () => {
    assert.equal(
      (
        await scan([
          user,
          final,
          { ...user, timestamp: time(3) },
          { ...thought, timestamp: time(4) },
        ])
      ).recentPreviewLatestMessage,
      thought.content,
    );
  });
});

describe("live recent conversation previews", () => {
  const conversation = (
    context = {},
    tools = [],
    messages = [user, error],
  ) => ({ messages, toolExecutions: tools, sessionContext: context });
  it("shows a newer streamed dialog over the earlier error", () => {
    const result = preview(
      undefined,
      conversation({
        lastDialogContent: thought.content,
        lastDialogKind: "reasoning",
        lastDialogUpdatedAt: Date.parse(time(3)),
      }),
    );
    assert.equal(result.latestMessage, thought.content);
    assert.equal(result.latestIsReasoning, true);
  });
  it("shows newer tool activity over the earlier error", () => {
    assert.equal(
      preview(undefined, conversation({}, [{ ...tool, toolName: "p1_file" }]))
        .latestMessage,
      "Reading new output",
    );
  });
  it("keeps the newer response over old dialog and tool activity", () => {
    const messages = [user, { ...error, timestamp: time(6) }];
    assert.equal(
      preview(
        undefined,
        conversation(
          {
            lastDialogContent: thought.content,
            lastDialogUpdatedAt: Date.parse(time(3)),
          },
          [tool],
          messages,
        ),
      ).latestMessage,
      error.content,
    );
  });
  it("ignores hidden tools and unknown timestamps when an assistant message exists", () => {
    assert.equal(
      preview(
        undefined,
        conversation({}, [{ ...tool, hiddenFromConversation: true }]),
      ).latestMessage,
      error.content,
    );
    assert.equal(
      preview(undefined, conversation({}, [{ ...tool, timestamp: "unknown" }]))
        .latestMessage,
      error.content,
    );
  });
});
