import React from 'react';
import { MessageSquare } from 'lucide-react';
import { ToolStatusMessage } from './ui';

interface ConversationCompleteProps {
  result: {
    success?: boolean;
    message?: string;
    summary?: string;
    reason?: string;
    conversationComplete?: boolean;
  };
}

export function ConversationComplete({ result }: ConversationCompleteProps) {
  let message = 'Conversation Complete';
  
  if (result.summary) {
    message += ` - ${result.summary}`;
  }
  
  return (
    <ToolStatusMessage
      type="success"
      message={message}
      icon={MessageSquare}
    />
  );
}