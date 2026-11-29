export function SuggestedReplyChip({ label, onClick, disabled, title }: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <button type="button" disabled={disabled} title={title} onClick={onClick}
      className="chat-follow-up-suggestion-chip shrink-0 whitespace-nowrap rounded-full border border-[color:color-mix(in_srgb,currentColor_45%,transparent)] [background:var(--aglit-composer-fill)] text-[var(--aglit-color-text)] hover:bg-[var(--aglit-color-surface)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--aglit-color-secondary)] px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50">
      {label}
    </button>
  );
}
