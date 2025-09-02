import React, { useEffect, useRef } from 'react';

import { useToolValidation } from '../../hooks/useToolValidation';
import { useChatStateStore } from '../../stores/chatStateStore';
import { useMessageStore } from '../../stores/messageStore';
import { useToolStore } from '../../stores/toolStore';
import { Message } from '../types';
import { ActionProposal } from './ActionProposal';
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
  const { setCurrentChat } = useChatStateStore();
  const { cancelActiveStream } = useMessageStore();
  const isUserNearBottomRef = useRef(true); // Track if user is near bottom

  // Handle tool validation for this chat
  useToolValidation(chatId);

  // Get proposed actions from store
  const { proposedActions, approveAction, rejectAction } = useToolStore();
  const currentProposedActions = proposedActions[chatId] || [];

  // Set the current chat when this component mounts
  useEffect(() => {
    console.log('🔄 [CHAT-VIEW] Setting current chat:', chatId);
    try {
      if (chatId) {
        setCurrentChat(chatId);
      } else {
        console.warn('🔄 [CHAT-VIEW] No chatId provided to ChatView');
      }
    } catch (error) {
      console.error('🔄 [CHAT-VIEW] CRASH in useEffect setCurrentChat:', error);
    }
  }, [chatId, setCurrentChat]);

  // Cleanup effect only when component unmounts (not when chatId changes)
  useEffect(() => {
    return () => {
      // Only cancel streams on component unmount, not on chat switching
      console.log('🔄 [CHAT-VIEW] Component unmounting, canceling streams for all chats');
    };
  }, []); // Empty dependency array means this only runs on unmount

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
    <div className="flex flex-col h-full pl-24 pr-24">
      {/* Messages */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="flex-1 overflow-auto overscroll-contain px-4 pt-4 space-y-4"
      >
        {messages.length === 0 ? (
          <div className="text-center text-warm-600 mt-8">
            Start a conversation by typing a message below.
          </div>
        ) : (
          messages
            .filter(message => !message.isHiddenFromUser) // Hide messages marked as hidden from user
            .map((message, index) => (
              <ChatMessage
                key={index}
                message={message}
                chatId={chatId}
                isBrowserActive={isBrowserActive && index === messages.length - 1} // Only show browser for last assistant message
                toolExecutions={message.toolExecutions || []}
              />
            ))
        )}

        {/* sentinel removed; we programmatically scroll the container */}
      </div>

      {/* Input */}
      <div className="p-4">
        <ChatInput position="bottom" onSettingsClick={onSettingsClick} />
      </div>
    </div>
  );
}
