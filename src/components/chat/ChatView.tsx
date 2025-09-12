import { useEffect, useRef } from 'react';

import { useChatStateStore } from '../../stores/chatStateStore';
import { useMessageStore } from '../../stores/messageStore';
import { useToolStore } from '../../stores/toolStore';
import { Message } from '../types';
import { ChatInput } from './ChatInput';
import { ChatMessage } from './ChatMessage';

interface ChatViewProps {
  chatId: string;
  title: string;
  messages: Message[];
  onBack: () => void;
  isBrowserActive?: boolean;
  onSettingsClick?: () => void;
}

export function ChatView({
  chatId,
  title,
  messages,
  onBack,
  isBrowserActive,
  onSettingsClick,
}: ChatViewProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const { setActiveChat, showHiddenMessages } = useChatStateStore();
  const { stopStream } = useMessageStore();
  const isUserNearBottomRef = useRef(true); // Track if user is near bottom

  // // Handle tool validation for this chat
  // useToolValidation(chatId);

  // Get proposed actions from store
  const { approveAction, rejectAction } = useToolStore();

  // Set the current chat when this component mounts
  useEffect(() => {
    try {
      if (chatId) {
        setActiveChat(chatId);
      }
    } catch (error) {}
  }, [chatId, setActiveChat]);

  // Track scroll position to determine if user is near bottom
  const handleScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const { scrollTop, scrollHeight, clientHeight } = el;
    const distanceFromBottom = scrollHeight - scrollTop - clientHeight;

    // Consider "near bottom" if within 100px of the bottom
    isUserNearBottomRef.current = distanceFromBottom < 100;
  };

  // Only auto-scroll to bottom if user is near bottom
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (el && isUserNearBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages]);

  return (
    <div className="flex flex-col h-full">
      {/* Messages */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="flex-1 overflow-auto overscroll-contain px-28 pt-4 space-y-4"
      >
        {messages.length === 0 ? (
          <div className="text-center text-warm-600 mt-8">
            Start a conversation by typing a message below.
          </div>
        ) : (
          (showHiddenMessages
            ? messages
            : messages.filter(
                message => message.isHiddenFromUser !== true && message.type !== 'tool'
              )
          )
            .filter(
              message => message.content && message.content.trim().length > 0 // Filter empty messages
            )
            .map((message, index) => (
              <ChatMessage
                key={index}
                message={message}
                chatId={chatId}
                messageIndex={index}
                isBrowserActive={isBrowserActive && index === messages.length - 1} // Only show browser for last assistant message
              />
            ))
        )}

        {/* sentinel removed; we programmatically scroll the container */}
      </div>

      {/* Input */}
      <div className="px-28 py-4">
        <div className="gradient-border">
          <ChatInput position="bottom" onSettingsClick={onSettingsClick} />
        </div>
      </div>
    </div>
  );
}
