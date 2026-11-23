/** Shared with the chat header so speaker initials and avatar styling stay identical. */
export function ChatParticipantAvatar({
  name,
  imageUrl,
  compact = false,
  inverted = false,
}: {
  name: string;
  imageUrl?: string | null;
  compact?: boolean;
  inverted?: boolean;
}) {
  const initials = name.trim().charAt(0).toUpperCase() || '?';
  return (
    <span
      className={`aglit-participant-avatar relative flex shrink-0 items-center justify-center overflow-hidden rounded-full border-2 bg-neutral-100 font-semibold uppercase text-neutral-950 ${
        compact ? 'h-6 w-6 text-[9px]' : 'h-8 w-8 text-[11px]'
      } ${inverted ? 'aglit-avatar-inverted' : ''}`}
      title={name}
      aria-label={name || 'Participant'}
      role="img"
      tabIndex={0}
    >
      {imageUrl ? (
        <img src={imageUrl} alt={name} className="h-full w-full object-cover" />
      ) : initials ? (
        initials
      ) : (
        '?'
      )}
    </span>
  );
}
