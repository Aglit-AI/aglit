import type { HTMLAttributes } from 'react';

import type { ChatCardKind } from './chatCardModel';

type CardProps = HTMLAttributes<HTMLDivElement> & { onOpenReasoning?: () => void };
/** The primary agent is plain; every incoming participant uses the same user card. */
export function getChatCardBubbleClass(kind: ChatCardKind, interactive = false): string {
  if (kind === 'user' || kind === 'agent-input')
    return 'chat-message-user-bubble chat-message-font w-full min-w-0 max-w-[640px] rounded-3xl border px-4 py-4 break-words relative overflow-hidden';
  return interactive && kind === 'thought'
    ? 'chat-message-assistant-plain chat-dialog-card-interactive chat-message-font w-full pl-4 pr-1 py-3 break-words relative overflow-hidden'
    : 'chat-message-assistant-plain chat-message-font w-full pl-4 pr-1 py-3 break-words relative overflow-hidden transition-shadow';
}

export const ThoughtCard = ({ onOpenReasoning, ...props }: CardProps) => (
  <div
    {...props}
    data-chat-card-kind="thought"
    role={onOpenReasoning ? 'button' : undefined}
    tabIndex={onOpenReasoning ? 0 : undefined}
    onClick={event => {
      if (window.getSelection()?.toString()) return;
      const target = event.target as HTMLElement;
      const control = target.closest(
        'a,button,input,textarea,select,label,[role="button"],[data-prevent-assistant-dialog]'
      );
      if (control && control !== event.currentTarget) return;
      onOpenReasoning?.();
    }}
    onKeyDown={event => {
      if (event.target !== event.currentTarget || !onOpenReasoning) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        onOpenReasoning();
      }
    }}
  />
);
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

const cards = {
  thought: ThoughtCard,
  speech: AgentSpeechCard,
  reply: AgentReplyCard,
  progress: ProgressCard,
  clarification: ClarificationCard,
  'todo-completion': TodoCompletionCard,
  user: UserCard,
  'agent-input': AgentInputCard,
  system: SystemCard,
} satisfies Record<ChatCardKind, (props: CardProps) => React.ReactNode>;

/** The shared frame chooses a concrete card; only thoughts own reasoning activation. */
export function ChatCard({ kind, onOpenReasoning, ...props }: CardProps & { kind: ChatCardKind }) {
  if (kind === 'thought') return <ThoughtCard {...props} onOpenReasoning={onOpenReasoning} />;
  const Card = cards[kind];
  return <Card {...props} />;
}
