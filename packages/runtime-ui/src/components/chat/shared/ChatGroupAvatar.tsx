type Participant = { id: string; name: string; imageUrl?: string | null };

/** One compact identity for a group, with a bounded cluster of member avatars. */
export function ChatGroupAvatar({
  participants,
  compact = false,
  inverted = false,
}: {
  participants: Participant[];
  compact?: boolean;
  inverted?: boolean;
}) {
  const visible = participants.slice(0, participants.length > 4 ? 3 : 4);
  const overflow = participants.length - visible.length;
  const count = visible.length + (overflow > 0 ? 1 : 0);
  const positions =
    count === 2
      ? [
          [36, 36],
          [64, 64],
        ]
      : count === 3
        ? [
            [33, 35],
            [67, 35],
            [50, 66],
          ]
        : [
            [33, 33],
            [67, 33],
            [33, 67],
            [67, 67],
          ];
  const names = participants.map(participant => participant.name || 'Participant').join(', ');
  const members: Participant[] = [
    ...visible,
    ...(overflow > 0 ? [{ id: 'overflow', name: `+${overflow}` }] : []),
  ];

  return (
    <span
      role="img"
      aria-label={`Chat participants: ${names}`}
      title={names}
      tabIndex={0}
      className={`aglit-group-avatar relative block shrink-0 overflow-hidden rounded-full border ${compact ? 'h-7 w-7' : 'h-9 w-9'} ${inverted ? 'border-neutral-600 bg-neutral-800' : 'border-neutral-200 bg-neutral-100'}`}
    >
      {members.map((participant, index) => (
        <span
          key={index === visible.length ? 'overflow' : participant.id}
          aria-hidden="true"
          className={`aglit-group-avatar-member absolute flex items-center justify-center overflow-hidden rounded-full border font-semibold leading-none ${inverted ? 'border-neutral-800 bg-neutral-200 text-neutral-950' : 'border-white bg-neutral-300 text-neutral-800'}`}
          style={{
            left: `${positions[index][0]}%`,
            top: `${positions[index][1]}%`,
            width: count === 2 ? '52%' : '44%',
            height: count === 2 ? '52%' : '44%',
            transform: 'translate(-50%, -50%)',
            fontSize: compact ? 6 : 8,
          }}
        >
          {participant.imageUrl ? (
            <img src={participant.imageUrl} alt="" className="h-full w-full object-cover" />
          ) : index === visible.length ? (
            participant.name
          ) : (
            participant.name.trim().charAt(0).toUpperCase() || '?'
          )}
        </span>
      ))}
    </span>
  );
}
