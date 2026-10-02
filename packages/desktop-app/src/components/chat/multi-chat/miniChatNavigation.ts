import { buildRemoteChatReturnRoute } from "../../../utils/remoteChatReturnRoute";
import { usePageStore } from "../../../stores/pageStore";
import { useRemoteRouteStore } from "../../../stores/remoteRouteStore";
import {
  isDesktopStream,
  isTerminalStream,
  isFileStream,
  useLiveStreamStore,
} from "../../../stores/liveStreamStore";
import { useFocusedLiveStreamStore } from "../../../stores/focusedLiveStreamStore";
import {
  type MiniChatDescriptor,
  type MiniChatReturnView,
  useWebChatDockStore,
} from "../../../stores/webChatDockStore";
import {
  navigateToRemoteScopedChatSession,
  setPreferredRemoteChatDesktopSnapshot,
  setPreferredRemoteChatSurface,
} from "../../../utils/remoteScopedNavigation";
import { buildRemoteDesktopStreamSessionId } from "../remoteDesktopSessionIds";
import { requestCloudflareRealtimeViewerHandoff } from "../live-stream/cloudflareRealtimeViewerHandoff";
import { runChatPresentationTransition } from "./chatPresentationTransition";

const resolveReturnView = (
  chat: Pick<MiniChatDescriptor, "returnView">,
): MiniChatReturnView => (chat.returnView === "tasks" ? "tasks" : "new-chat");

const requestDesktopStreamHandoff = (
  chat: Pick<MiniChatDescriptor, "agentId" | "deviceId" | "workspaceId">,
  streamId = "display-1",
): void => {
  const agentId = chat.agentId.trim();
  const deviceId = chat.deviceId?.trim();
  const workspaceId = chat.workspaceId?.trim();
  if (!agentId || !deviceId || !workspaceId) {
    return;
  }
  requestCloudflareRealtimeViewerHandoff({
    agentId,
    deviceId,
    streamId,
    workspaceId,
  });
};

export function expandMiniChat(chat: MiniChatDescriptor): void {
  void useWebChatDockStore.getState().viewChatUpdate(chat);
  const desktopSessionId = buildRemoteDesktopStreamSessionId({
    deviceId: chat.deviceId,
    workspaceId: chat.workspaceId,
    remoteScoped: true,
  });
  const { streams } = useLiveStreamStore.getState();
  const { selectedStreamIds } = useFocusedLiveStreamStore.getState();
  const sessionIds = [
    chat.sessionId,
    ...(chat.deviceId && chat.workspaceId ? [desktopSessionId] : []),
  ];
  const selected = sessionIds
    .map((sessionId) => streams[sessionId]?.[selectedStreamIds[sessionId]])
    .find(
      (stream) => stream && !isTerminalStream(stream) && !isFileStream(stream),
    );
  const candidates = sessionIds.flatMap((sessionId) => {
    const sessionStreams = streams[sessionId] ?? {};
    const selected = sessionStreams[selectedStreamIds[sessionId]];
    return selected && isDesktopStream(selected)
      ? [selected]
      : Object.values(sessionStreams).filter(isDesktopStream);
  });
  const desktopStream =
    selected ??
    candidates.find((stream) => stream.status === "running") ??
    candidates[0];
  if (chat.deviceId) {
    setPreferredRemoteChatSurface(chat.sessionId, "desktop");
  }
  if (desktopStream) {
    setPreferredRemoteChatDesktopSnapshot(chat.sessionId, desktopStream);
    useFocusedLiveStreamStore.getState().setSelectedStream({
      sessionId: chat.sessionId,
      streamId: desktopStream.streamId,
    });
  }
  requestDesktopStreamHandoff(chat, desktopStream?.streamId);
  runChatPresentationTransition(() => {
    navigateToRemoteScopedChatSession(chat.sessionId, {
      mode: "text",
      agentId: chat.agentId,
      workspaceId: chat.workspaceId,
      deviceId: chat.deviceId,
    });
    usePageStore.getState().setCurrentView("new-chat");
  });
}

/** Select the outer desktop stage without opening the dock's conversation. */
export function selectMiniChatDesktop(
  chat: Pick<MiniChatDescriptor, "agentId" | "deviceId" | "workspaceId">,
): void {
  if (
    !chat.agentId?.trim() ||
    !chat.deviceId?.trim() ||
    !chat.workspaceId?.trim()
  )
    return;
  requestDesktopStreamHandoff(chat);
  useRemoteRouteStore.getState().pushRoute({
    view: "new-chat",
    sessionId: null,
    agentId: chat.agentId,
    sessionInitAgentId: chat.agentId,
    deviceId: chat.deviceId,
    workspaceId: chat.workspaceId,
  });
  usePageStore.getState().setCurrentView("new-chat");
}

export function requestMiniChatStreamHandoff(chat: MiniChatDescriptor): void {
  requestDesktopStreamHandoff(chat);
}

export async function leaveMiniChatSession(
  chat: MiniChatDescriptor,
  options?: { close?: boolean },
): Promise<void> {
  if (options?.close) {
    if (!(await useWebChatDockStore.getState().closeChat(chat.sessionId, chat)))
      return;
  }
  const returnView = resolveReturnView(chat);
  useRemoteRouteStore
    .getState()
    .pushRoute(buildRemoteChatReturnRoute(chat, returnView));
  usePageStore.getState().setCurrentView(returnView);
}

export function minimizeMiniChatSession(chat: MiniChatDescriptor): void {
  requestDesktopStreamHandoff(chat);
  runChatPresentationTransition(() => {
    const dockChat = { ...chat, returnView: "new-chat" as const };
    useWebChatDockStore.getState().openChat(dockChat);
    leaveMiniChatSession(dockChat);
  });
}

export async function closeMiniChat(chat: MiniChatDescriptor): Promise<void> {
  const currentSessionId =
    useRemoteRouteStore.getState().sessionId?.trim() || "";
  if (!(await useWebChatDockStore.getState().closeChat(chat.sessionId, chat)))
    return;
  if (currentSessionId && currentSessionId === chat.sessionId) {
    leaveMiniChatSession(chat);
  }
}
