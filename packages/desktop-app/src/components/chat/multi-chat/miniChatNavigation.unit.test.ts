import {
  expandMiniChat,
  minimizeMiniChatSession,
  selectMiniChatDesktop,
} from "./miniChatNavigation";
import { usePageStore } from "../../../stores/pageStore";
import { useRemoteRouteStore } from "../../../stores/remoteRouteStore";
import {
  useWebChatDockStore,
  type MiniChatDescriptor,
} from "../../../stores/webChatDockStore";
import { useLiveStreamStore } from "../../../stores/liveStreamStore";
import { useFocusedLiveStreamStore } from "../../../stores/focusedLiveStreamStore";
import {
  navigateToRemoteScopedChatSession,
  setPreferredRemoteChatDesktopSnapshot,
  setPreferredRemoteChatSurface,
} from "../../../utils/remoteScopedNavigation";
import { requestCloudflareRealtimeViewerHandoff } from "../live-stream/cloudflareRealtimeViewerHandoff";
import { buildRemoteDesktopStreamSessionId } from "../remoteDesktopSessionIds";
import type { LiveStream } from "@aglit-ai/types";

jest.mock("../../../stores/pageStore", () => ({
  usePageStore: { getState: () => ({ setCurrentView: mockSetView }) },
}));
jest.mock("../../../stores/remoteRouteStore", () => ({
  useRemoteRouteStore: { getState: () => ({ pushRoute: mockPushRoute }) },
}));
jest.mock("../../../stores/webChatDockStore", () => ({
  useWebChatDockStore: {
    getState: () => ({ openChat: mockOpenChat, viewChatUpdate: jest.fn() }),
  },
}));
jest.mock("../../../utils/remoteScopedNavigation", () => ({
  navigateToRemoteScopedChatSession: jest.fn(),
  setPreferredRemoteChatDesktopSnapshot: jest.fn(),
  setPreferredRemoteChatSurface: jest.fn(),
}));
jest.mock("../live-stream/cloudflareRealtimeViewerHandoff", () => ({
  requestCloudflareRealtimeViewerHandoff: jest.fn(),
}));
jest.mock("./chatPresentationTransition", () => ({
  runChatPresentationTransition: (update: () => void) => update(),
}));
const mockSetView = jest.fn();
const mockPushRoute = jest.fn();
const mockOpenChat = jest.fn();
const chat: MiniChatDescriptor = {
  sessionId: "mike-chat",
  agentId: "mike",
  deviceId: "mike-device",
  workspaceId: "workspace",
  title: "Existing task",
  participants: [],
  returnView: "tasks",
};

beforeEach(() => {
  jest.clearAllMocks();
  useLiveStreamStore.setState({ streams: {} });
  useFocusedLiveStreamStore.setState({ selectedStreamIds: {} });
});

test("shrinking a task-originated chat returns to the chat dock", () => {
  minimizeMiniChatSession(chat);
  expect(useRemoteRouteStore.getState().pushRoute).toHaveBeenCalledWith({
    view: "new-chat",
    sessionId: null,
    mode: "text",
    agentId: "mike",
    sessionInitAgentId: "mike",
    deviceId: "mike-device",
    workspaceId: "workspace",
  });
  expect(usePageStore.getState().setCurrentView).toHaveBeenCalledWith(
    "new-chat",
  );
  expect(useWebChatDockStore.getState().openChat).toHaveBeenCalledWith(
    expect.objectContaining({
      sessionId: chat.sessionId,
      returnView: "new-chat",
    }),
  );
});

test("expansion preserves the selected desktop from the exact device owner", () => {
  const owner = buildRemoteDesktopStreamSessionId({
    deviceId: chat.deviceId,
    workspaceId: chat.workspaceId,
    remoteScoped: true,
  });
  const selected = {
    sessionId: owner,
    streamId: "display-2",
    type: "desktop",
    appId: "desktop",
    appName: "Desktop",
    status: "running",
    frames: [],
  } as unknown as LiveStream;
  useLiveStreamStore.setState({
    streams: {
      [owner]: { "display-2": selected },
      "another-device": { "display-1": { ...selected, streamId: "display-1" } },
    },
  });
  useFocusedLiveStreamStore.setState({
    selectedStreamIds: { [owner]: "display-2" },
  });
  expandMiniChat(chat);
  expect(setPreferredRemoteChatDesktopSnapshot).toHaveBeenCalledWith(
    chat.sessionId,
    selected,
  );
  expect(
    useFocusedLiveStreamStore.getState().selectedStreamIds[chat.sessionId],
  ).toBe("display-2");
  expect(requestCloudflareRealtimeViewerHandoff).toHaveBeenCalledWith({
    agentId: chat.agentId,
    workspaceId: chat.workspaceId,
    deviceId: chat.deviceId,
    streamId: "display-2",
  });
  expect(navigateToRemoteScopedChatSession).toHaveBeenCalledWith(
    chat.sessionId,
    expect.objectContaining({ deviceId: chat.deviceId, agentId: chat.agentId }),
  );
});

test("expansion switches to the chat owner and preserves the selected browser window", () => {
  const browser = {
    sessionId: chat.sessionId,
    agentId: chat.agentId,
    streamId: "browser-tab-41",
    appId: "com.google.Chrome",
    appName: "Browser",
    windowId: "window:1973",
    tabId: "41",
    status: "running",
    frames: [],
  } as unknown as LiveStream;
  const desktop = { ...browser, streamId: "display-1", appId: "desktop" };
  useLiveStreamStore.setState({
    streams: {
      [chat.sessionId]: {
        [browser.streamId]: browser,
        [desktop.streamId]: desktop,
      },
    },
  });
  useFocusedLiveStreamStore.setState({
    selectedStreamIds: { [chat.sessionId]: browser.streamId },
  });
  expandMiniChat(chat);
  expect(navigateToRemoteScopedChatSession).toHaveBeenCalledWith(
    chat.sessionId,
    expect.objectContaining({
      deviceId: chat.deviceId,
      workspaceId: chat.workspaceId,
      agentId: chat.agentId,
    }),
  );
  expect(setPreferredRemoteChatDesktopSnapshot).toHaveBeenCalledWith(
    chat.sessionId,
    browser,
  );
  expect(
    useFocusedLiveStreamStore.getState().selectedStreamIds[chat.sessionId],
  ).toBe(browser.streamId);
});

test("expansion opens the device pane before the first desktop frame arrives", () => {
  expandMiniChat(chat);
  expect(setPreferredRemoteChatSurface).toHaveBeenCalledWith(
    chat.sessionId,
    "desktop",
  );
  expect(setPreferredRemoteChatDesktopSnapshot).not.toHaveBeenCalled();
});

test("thumbnail selection updates the desktop scope and leaves the conversation docked", () => {
  selectMiniChatDesktop(chat);
  expect(mockPushRoute).toHaveBeenCalledWith(
    expect.objectContaining({
      view: "new-chat",
      sessionId: null,
      deviceId: chat.deviceId,
      workspaceId: chat.workspaceId,
      agentId: chat.agentId,
    }),
  );
  expect(navigateToRemoteScopedChatSession).not.toHaveBeenCalled();
  expect(requestCloudflareRealtimeViewerHandoff).toHaveBeenCalledWith(
    expect.objectContaining({
      deviceId: chat.deviceId,
      streamId: "display-1",
    }),
  );
});
