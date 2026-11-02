type ActiveChatIndicatorProps = {
  className?: string;
  compact?: boolean;
  label?: string;
};

const DOT_DELAYS_MS = [0, 180, 360] as const;

export function ActiveChatIndicator({
  className = '',
  compact = false,
  label = 'Chat is active',
}: ActiveChatIndicatorProps) {
  const dotSize = compact ? 'h-1 w-1' : 'h-1.5 w-1.5';

  return (
    <span
      className={`inline-flex shrink-0 items-center gap-0.5 ${className}`}
      role="status"
      aria-label={label}
    >
      {DOT_DELAYS_MS.map(delay => (
        <span
          key={delay}
          className={`${dotSize} rounded-full bg-emerald-500 motion-safe:animate-bounce`}
          style={{ animationDelay: `${delay}ms`, animationDuration: '900ms' }}
          aria-hidden="true"
        />
      ))}
    </span>
  );
}
