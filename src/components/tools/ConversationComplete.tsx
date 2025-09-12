import React from 'react';
import { MessageSquare, Download } from 'lucide-react';
import { ToolStatusMessage } from './ui';

interface ConversationCompleteProps {
  result: {
    success?: boolean;
    message?: string;
    summary?: string;
    reason?: string;
    conversationComplete?: boolean;
    chatImported?: boolean;
    importedChatId?: string;
    importedChatTitle?: string;
    importedMessageCount?: number;
  };
}

export function ConversationComplete({ result }: ConversationCompleteProps) {
  let message = 'Conversation Complete';
  let icon = MessageSquare;
  
  if (result.chatImported) {
    message = `Conversation imported successfully`;
    icon = Download;
    
    if (result.importedChatTitle) {
      message += ` - "${result.importedChatTitle}"`;
    }
    
    if (result.importedMessageCount) {
      message += ` (${result.importedMessageCount} messages)`;
    }
  } else if (result.summary) {
    message += ` - ${result.summary}`;
  }
  
  return (
    <ToolStatusMessage
      type="success"
      message={message}
      icon={icon}
    />
  );
}