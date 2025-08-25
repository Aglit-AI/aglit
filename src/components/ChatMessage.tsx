import React from 'react';
import { Message } from './types';

interface ChatMessageProps {
  message: Message;
  className?: string;
}

export function ChatMessage({ message, className = "" }: ChatMessageProps) {
  return (
    <div className={`${message.role === "user" ? "text-zinc-200" : "text-zinc-300"} ${className}`}>
      <span className="text-xs uppercase tracking-wide mr-2 opacity-60">{message.role}</span>
      <span className="whitespace-pre-wrap">{message.content}</span>
    </div>
  );
}
