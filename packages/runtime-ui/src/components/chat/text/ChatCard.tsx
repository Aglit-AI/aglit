import { type HTMLAttributes, useLayoutEffect, useRef } from 'react';

export type ChatCardKind =
  | 'user'
  | 'agent-input'
  | 'system'
  | 'thought'
  | 'progress'
  | 'speech'
  | 'clarification'
  | 'reply'
  | 'todo-completion';

type CardProps = HTMLAttributes<HTMLDivElement> & { onOpenReasoning?: () => void };
/** The primary agent is plain; every incoming participant uses the same user card. */
export function getChatCardBubbleClass(kind: ChatCardKind, interactive = false): string {
  // Plain assistant cards have no side border: the interactive hover rule
  // otherwise colors those two edges blue. User/agent input keeps its neutral bubble.
  const horizontalInset = kind === 'user' || kind === 'agent-input' ? 'border-x px-4' : 'px-4';
  if (kind === 'user' || kind === 'agent-input')
    return `chat-message-user-bubble chat-message-font w-full min-w-0 max-w-[640px] rounded-3xl border-y ${horizontalInset} py-4 break-words relative overflow-hidden`;
  return interactive && kind === 'thought'
    ? `chat-message-assistant-plain chat-dialog-card-interactive chat-message-font w-full ${horizontalInset} py-3 break-words relative overflow-hidden`
    : `chat-message-assistant-plain chat-message-font w-full ${horizontalInset} py-3 break-words relative overflow-hidden transition-shadow`;
}

const ChatCardFrame = ({ onOpenReasoning, kind = 'thought', children, ...props }:
  CardProps & { kind?: ChatCardKind }) => {
  const cardRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const card = cardRef.current;
    const content = contentRef.current;
    if (!card || !content || kind === 'user' || kind === 'agent-input' || kind === 'system' ||
        typeof ResizeObserver === 'undefined') return;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let height = card.getBoundingClientRect().height;
    let animation: Animation | undefined;
    const observer = new ResizeObserver(() => {
      const style = getComputedStyle(card);
      const padding = [style.paddingTop, style.paddingBottom, style.borderTopWidth, style.borderBottomWidth]
        .reduce((sum, value) => sum + (parseFloat(value) || 0), 0);
      const nextHeight = content.getBoundingClientRect().height + padding;
      if (Math.abs(nextHeight - height) < 1) return;
      const fromHeight = animation?.playState === 'running' ? card.getBoundingClientRect().height : height;
      height = nextHeight;
      animation?.cancel();
      if (!reducedMotion.matches && typeof card.animate === 'function') {
        animation = card.animate([{ height: `${fromHeight}px` }, { height: `${nextHeight}px` }],
          { duration: 180, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
      }
    });
    const stopAnimation = () => animation?.cancel();
    reducedMotion.addEventListener('change', stopAnimation);
    observer.observe(content);
    return () => {
      observer.disconnect();
      animation?.cancel();
      reducedMotion.removeEventListener('change', stopAnimation);
    };
  }, [kind]);
  return (
  <div
    {...props}
    ref={cardRef}
    data-chat-card-kind={kind}
    role={onOpenReasoning ? 'button' : props.role}
    tabIndex={onOpenReasoning ? 0 : props.tabIndex}
    onClick={event => {
      if (!onOpenReasoning) { props.onClick?.(event); return; }
      if (window.getSelection()?.toString()) return;
      const target = event.target as HTMLElement;
      const control = target.closest(
        'a,button,input,textarea,select,label,[role="button"],[data-prevent-assistant-dialog]'
      );
      if (control && control !== event.currentTarget) return;
      onOpenReasoning?.();
    }}
    onKeyDown={event => {
      if (!onOpenReasoning) { props.onKeyDown?.(event); return; }
      if (event.target !== event.currentTarget || !onOpenReasoning) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        onOpenReasoning();
      }
    }}
  >
    <div ref={contentRef}>{children}</div>
  </div>
  );
};
export const ThoughtCard = (props: CardProps) => <ChatCardFrame {...props} kind="thought" />;
export const AgentSpeechCard = (props: CardProps) => (
  <div {...props} data-chat-card-kind="speech" />
);
export const AgentReplyCard = (props: CardProps) => <div {...props} data-chat-card-kind="reply" />;
export const ProgressCard = (props: CardProps) => <div {...props} data-chat-card-kind="progress" />;
export const ClarificationCard = (props: CardProps) => (
  <div {...props} data-chat-card-kind="clarification" />
);
export const TodoCompletionCard = (props: CardProps) => (
  <div {...props} data-chat-card-kind="todo-completion" />
);
export const UserCard = (props: CardProps) => <div {...props} data-chat-card-kind="user" />;
export const AgentInputCard = (props: CardProps) => (
  <div {...props} data-chat-card-kind="agent-input" />
);
export const SystemCard = (props: CardProps) => <div {...props} data-chat-card-kind="system" />;

/** Keep the frame mounted when agent content changes; only thoughts open reasoning. */
export function ChatCard({ kind, onOpenReasoning, ...props }: CardProps & { kind: ChatCardKind }) {
  return <ChatCardFrame {...props} kind={kind}
    onOpenReasoning={kind === 'thought' ? onOpenReasoning : undefined} />;
}
