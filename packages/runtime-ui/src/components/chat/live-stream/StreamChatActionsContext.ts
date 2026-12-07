import { createContext } from 'react';

/**
 * Chat actions the new-chat page lends to the stream toolbar. When a windowed chat is
 * expanded over the stream, the toolbar shows New chat, Collapse/Expand chats and Ask
 * oncall instead of the large composer.
 */
export type StreamChatActions = {
  employeeId?: string | null;
  deviceId?: string | null;
  onAskOncall?: () => void;
  askingOncall?: boolean;
};

export const StreamChatActionsContext = createContext<StreamChatActions | null>(null);
