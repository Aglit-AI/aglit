import type { HTMLAttributes } from 'react';

export function NewChatComposerFrame({ className = '', ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} className={`aglit-new-chat-composer relative min-h-[68px] rounded-[20px] border px-3 py-2 transition-colors focus-within:ring-0 ${className}`} />;
}
