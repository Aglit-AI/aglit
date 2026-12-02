import type { ComponentProps, HTMLAttributes, ReactNode } from 'react';
import { PastedContentInput } from '../PastedContentInput';

export function NewChatComposerFrame({ className = '', ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} className={`aglit-new-chat-composer relative min-h-[68px] rounded-[20px] border px-3 py-2 transition-colors focus-within:ring-0 ${className}`} />;
}

export function ChatComposer({ input, contextControls, attachments, modelPicker, controls, children, ...frame }: HTMLAttributes<HTMLDivElement> & {
  input: Omit<ComponentProps<typeof PastedContentInput>, 'className'>;
  contextControls?: ReactNode;
  attachments?: ReactNode;
  modelPicker?: ReactNode;
  controls?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <>
      {contextControls}
      <NewChatComposerFrame {...frame} data-shared-chat-composer>
        {attachments}
        <PastedContentInput
          ariaLabel="Message composer"
          placeholderMaxLines={2}
          {...input}
          className="aglit-new-chat-composer-input min-h-[52px] max-h-[8rem] min-w-0 w-full resize-none overflow-y-auto bg-transparent py-[13px] px-4 text-[15px] border-0 font-normal leading-[1.5] tracking-normal text-[var(--aglit-new-chat-ink)] outline-none ring-0"
        />
        <div className="aglit-new-chat-composer-actions flex min-w-0 flex-wrap items-center justify-end gap-1.5 sm:gap-2">
          {modelPicker}
          {controls}
          {children}
        </div>
      </NewChatComposerFrame>
    </>
  );
}
