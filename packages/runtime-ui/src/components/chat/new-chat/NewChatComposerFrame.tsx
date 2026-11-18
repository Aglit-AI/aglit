import type { HTMLAttributes } from 'react';

export function NewChatComposerFrame({ className = '', ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} className={`aglit-new-chat-composer relative min-h-[68px] rounded-[20px] border px-3 py-2 shadow-[0_6px_20px_rgba(0,0,0,0.2),0_1px_4px_rgba(0,0,0,0.12)] transition-colors focus-within:ring-2 ${className}`} />;
}
