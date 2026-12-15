import type React from 'react';

type WorkspaceProps = {
  header: React.ReactNode;
  children: React.ReactNode;
  overlay?: React.ReactNode;
  dialogs?: React.ReactNode;
  remoteDesktop?: boolean;
  remoteDisplay?: boolean;
  fullscreen?: boolean;
  projects?: boolean;
  hasConversation?: boolean;
  usesWindowsDragRegions?: boolean;
};

export function NewChatWorkspace({
  header, children, overlay, dialogs, remoteDesktop, remoteDisplay, fullscreen, projects, hasConversation, usesWindowsDragRegions,
}: WorkspaceProps) {
  const themeSurfaceClassName =
    "before:absolute before:inset-0 before:bg-[radial-gradient(circle_at_top_right,rgba(23,23,23,0.05),transparent_34%),radial-gradient(circle_at_bottom_left,rgba(115,115,115,0.08),transparent_28%)] before:content-['']";
  return (
    <div
      className={`aglit-new-chat-surface relative flex h-full min-h-full flex-col overflow-hidden text-neutral-950 ${themeSurfaceClassName} ${
        remoteDesktop ? 'is-remote-launched-desktop' : ''
      }`}
      style={usesWindowsDragRegions ? undefined : { WebkitAppRegion: 'no-drag' } as React.CSSProperties}
    >
      {overlay}
      <div className="aglit-new-chat-grain pointer-events-none fixed inset-0" />
      <div
        className={`aglit-new-chat-main-shell relative z-20 flex h-full min-h-0 w-full flex-col ${
          fullscreen && !projects
            ? 'p-0'
            : 'aglit-new-chat-main-shell-padded px-1 pt-1 sm:px-3.5 sm:pt-2'
        } ${remoteDisplay ? 'is-remote-launched-desktop' : ''}`}
      >
        {header}
        <div
          className={`aglit-workspace-content relative min-h-0 flex-1 ${
            remoteDisplay || fullscreen ? 'p-0' : 'pb-0 pt-1.5 sm:pt-2'
          }`}
        >
          <h1 className="sr-only">{projects ? 'Projects' : hasConversation ? 'Chat' : 'New chat'}</h1>
          {children}
        </div>
      </div>
      {dialogs}
    </div>
  );
}

export function ChatDesktopFrame({
  children, dim, native, rightChatPanelOpen, showConversationTextOnly, fullscreen,
  hasVisibleStreamSurface, embeddedLiveStreamExpanded, remoteDisplay, style,
}: React.PropsWithChildren<{
  dim?: boolean;
  native?: boolean;
  rightChatPanelOpen?: boolean;
  showConversationTextOnly?: boolean;
  fullscreen?: boolean;
  hasVisibleStreamSurface?: boolean;
  embeddedLiveStreamExpanded?: boolean;
  remoteDisplay?: boolean;
  style?: React.CSSProperties;
}>) {
  return (
    <section
      data-aglit-mobile-stream-surface="true"
      data-aglit-dim-desktop-stream={dim ? 'true' : undefined}
      className={`aglit-new-chat-desktop-frame ${native ? 'is-native-mini-computer' : ''} relative flex h-full min-h-0 flex-col overflow-hidden rounded-[12px] border-0 bg-white sm:rounded-[20px] ${
        rightChatPanelOpen
          ? `is-chat-open${showConversationTextOnly ? ' is-chat-only' : ''}`
          : ''
      } ${
        fullscreen ? 'is-stream-fullscreen' : ''
      } ${hasVisibleStreamSurface ? 'has-stream-surface has-mobile-stream' : ''} ${
        embeddedLiveStreamExpanded ? 'is-mobile-stream-expanded' : ''
      } ${remoteDisplay ? 'is-remote-launched-desktop' : ''}`}
      style={style}
    >
      {children}
    </section>
  );
}
