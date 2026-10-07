/** @jest-environment jsdom */
import { type Root, createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

import {
  NewChatSubmissionPreview,
  NewChatSubmissionWindow,
  useNewChatSubmissionPreview,
} from "./NewChatSubmissionPreview";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../../analytics", () => ({
  __esModule: true,
  default: { track: jest.fn(), trackEvent: jest.fn() },
}));

jest.mock("../../../config/remote-runtime", () => ({
  getRemoteRuntime: () => ({ workspaceId: null, deviceId: null }),
}));
jest.mock("../../../api/runtime-api", () => ({
  getRuntimeAPI: () => ({ fetchJson: jest.fn() }),
}));
jest.mock("../../../hooks/useAuth", () => ({
  useAuth: () => ({ user: null, isAuthenticated: false }),
}));
jest.mock("../../../i18n", () => ({
  useTypedTranslation: () => ({ t: (key: string) => key }),
}));

jest.mock("../../../stores/sessionStreamingStore", () => ({
  useSessionStreamingStore: (selector: (state: any) => any) =>
    selector({ activeSessions: {}, endedSessions: {}, isActive: () => false }),
}));
jest.mock("../../../stores/voiceSessionStore", () => ({
  useVoiceSessionStore: (selector: (state: any) => any) =>
    selector({
      sessions: {},
      requestTextTimelineAssistantDialogOpen: jest.fn(),
      closeTextTimelineAssistantDialog: jest.fn(),
      getSessionState: () => ({ pendingApproval: null, isApproving: false }),
    }),
}));
jest.mock("../../../stores/liveStreamStore", () => ({
  useLiveStreamStore: (selector: (state: any) => any) =>
    selector({ getSessionStreams: () => [], getStream: () => null }),
}));
jest.mock("../../../stores/agentStore", () => ({
  useAgentStore: (selector: (state: any) => any) => selector({ agents: [] }),
}));
jest.mock("../../../stores/providerSettingsStore", () => ({
  useProviderSettingsStore: (selector: (state: any) => any) =>
    selector({ toolApprovalMode: "all" }),
}));
jest.mock("../AssistantReasoningDialog", () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock("../ToolDetailDialog", () => ({ ToolDetailDialog: () => null }));
jest.mock("../FormattedToolRequestAndResponse", () => ({
  FormattedToolRequestAndResponse: () => null,
  hasFormattedView: () => false,
}));
jest.mock("../../../utils/debugFlags", () => ({
  ENABLE_SESSION_DEBUG_LOGS: false,
  sessionDebugLog: jest.fn(),
}));
jest.mock("../../MarkdownRenderer", () => ({
  __esModule: true,
  default: ({ content }: { content: string }) => <div>{content}</div>,
  getSessionMediaIdentity: (href: string) => href,
  getSessionMediaIdentitiesFromMarkdown: () => new Set<string>(),
}));

Object.defineProperty(HTMLElement.prototype, "scrollTo", {
  configurable: true,
  value: () => undefined,
});

jest.mock("@/components/shared/SecureMedia", () => ({
  SESSION_ASSET_SCHEME: "aglit-ai",
  buildSessionAssetUrl: (value: string) => value,
  resolveSessionAssetSrc: (paths: string[]) => paths[0] ?? null,
  SecureImage: ({ alt }: { alt?: string }) => <img alt={alt ?? ""} />,
  SecureVideo: () => null,
}));
jest.mock("../../shared/ExpandableSecureMedia", () => ({
  ExpandableSecureImage: () => null,
  ExpandableSecureVideo: () => null,
}));

describe("new chat submission before session initialization", () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("presents a windowed first frame with the original turn instead of an empty full-size panel", async () => {
    await act(async () =>
      root.render(
        <NewChatSubmissionWindow
          submission={{
            message: "My original message",
            attachmentNames: [],
            windowed: true,
            agentName: "Agle",
          }}
        />,
      ),
    );
    const window = document.querySelector('[aria-label="Starting chat"]');
    expect(window?.className).toContain("w-[360px]");
    expect(window?.className).toContain("h-[min(480px,calc(100dvh-96px))]");
    expect(window?.textContent).toContain("My original message");
    expect(window?.textContent).toContain("Agle");
    expect(
      window?.querySelector('[aria-label="Chat is active"]'),
    ).not.toBeNull();
  });

  it("shows the submitted turn in the native timeline while initialization is pending, once", async () => {
    let resolve!: () => void;
    const initialize = jest.fn(
      () =>
        new Promise<void>((r) => {
          resolve = r;
        }),
    );
    const openCanonicalChat = jest.fn();
    function Harness() {
      const { pendingSubmission, beginSubmission, endSubmission } =
        useNewChatSubmissionPreview();
      const send = async () => {
        if (
          !beginSubmission({
            message: "First line\nSecond line",
            attachmentNames: ["proof.png"],
          })
        )
          return;
        try {
          await initialize();
          openCanonicalChat();
        } finally {
          endSubmission();
        }
      };
      return (
        <>
          <button onClick={() => void send()}>Send</button>
          {pendingSubmission ? (
            <NewChatSubmissionPreview submission={pendingSubmission} />
          ) : null}
        </>
      );
    }
    await act(async () => root.render(<Harness />));
    await act(async () => {
      host.querySelector("button")!.click();
      host.querySelector("button")!.click();
    });
    expect(
      host.querySelector('[data-chat-card-kind="user"]')?.textContent,
    ).toContain("First line Second line");
    expect(host.textContent).toContain("proof.png");
    expect(host.querySelector(".session-timeline-virtuoso")).not.toBeNull();
    expect(host.querySelector('[aria-label="Chat active"]')).toBeNull();
    expect(host.querySelectorAll('[data-chat-card-kind="user"]')).toHaveLength(
      1,
    );
    expect(initialize).toHaveBeenCalledTimes(1);
    expect(openCanonicalChat).not.toHaveBeenCalled();
    await act(async () => resolve());
    expect(openCanonicalChat).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[role="log"]')).toBeNull();
  });

  it("opens an empty active window immediately for New Chat without inventing a user turn", async () => {
    let controls!: ReturnType<typeof useNewChatSubmissionPreview>;
    function Harness() {
      controls = useNewChatSubmissionPreview();
      return controls.pendingSubmission ? (
        <NewChatSubmissionWindow submission={controls.pendingSubmission} />
      ) : null;
    }
    await act(async () => root.render(<Harness />));
    await act(async () => {
      expect(
        controls.beginSubmission({
          message: "",
          attachmentNames: [],
          windowed: true,
        }),
      ).toBe(true);
    });
    const pending = document.querySelector('[aria-label="Starting chat"]');
    expect(pending).not.toBeNull();
    expect(pending?.querySelector('[role="status"]')).not.toBeNull();
    expect(pending?.querySelector('[data-chat-card-kind="user"]')).toBeNull();
    await act(async () => controls.endSubmission());
    expect(document.querySelector('[aria-label="Starting chat"]')).toBeNull();
  });

  it("removes the active preview after a failed initialization and permits retry", async () => {
    let fail!: (error: Error) => void;
    const initialize = jest.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject;
        }),
    );
    function Harness() {
      const { pendingSubmission, beginSubmission, endSubmission } =
        useNewChatSubmissionPreview();
      const send = async () => {
        if (!beginSubmission({ message: "Retry me", attachmentNames: [] }))
          return;
        try {
          await initialize();
        } catch {
        } finally {
          endSubmission();
        }
      };
      return (
        <>
          <button onClick={() => void send()}>Send</button>
          {pendingSubmission ? (
            <NewChatSubmissionPreview submission={pendingSubmission} />
          ) : null}
        </>
      );
    }
    await act(async () => root.render(<Harness />));
    await act(async () => host.querySelector("button")!.click());
    expect(
      host.querySelector('[data-chat-card-kind="user"]')?.textContent,
    ).toContain("Retry me");
    await act(async () => fail(new Error("Offline")));
    expect(host.querySelector('[role="log"]')).toBeNull();
    await act(async () => host.querySelector("button")!.click());
    expect(initialize).toHaveBeenCalledTimes(2);
    await act(async () => fail(new Error("Offline")));
  });

  it("keeps duplicate submission blocked after the preview hands off until dispatch settles", async () => {
    let controls!: ReturnType<typeof useNewChatSubmissionPreview>;
    function Harness() {
      controls = useNewChatSubmissionPreview();
      return controls.pendingSubmission ? (
        <NewChatSubmissionPreview submission={controls.pendingSubmission} />
      ) : null;
    }
    await act(async () => root.render(<Harness />));
    await act(async () => {
      expect(
        controls.beginSubmission({ message: "Original", attachmentNames: [] }),
      ).toBe(true);
    });
    await act(async () => controls.hideSubmission());
    expect(host.querySelector('[role="log"]')).toBeNull();
    await act(async () => {
      expect(
        controls.beginSubmission({ message: "Duplicate", attachmentNames: [] }),
      ).toBe(false);
    });
    await act(async () => controls.endSubmission());
    await act(async () => {
      expect(
        controls.beginSubmission({ message: "Next turn", attachmentNames: [] }),
      ).toBe(true);
    });
    expect(host.textContent).toContain("Next turn");
  });
});
