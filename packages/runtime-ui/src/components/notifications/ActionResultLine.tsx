/**
 * The line under a card's actions for their result or error. Its two lines of space
 * are always reserved, so showing or clearing a message never moves the layout.
 */
export function ActionResultLine({ notice = '', error = '', className = '' }: { notice?: string; error?: string; className?: string }) {
  const message = error || notice;
  return <p role={error ? 'alert' : 'status'} title={message || undefined} data-action-result={error ? 'error' : notice ? 'notice' : 'empty'}
    className={`line-clamp-2 min-h-8 break-words text-xs leading-4 ${error
      ? 'text-[var(--aglit-color-danger)]' : 'font-medium text-[var(--aglit-color-secondary)]'} ${className}`}>{message}</p>;
}
