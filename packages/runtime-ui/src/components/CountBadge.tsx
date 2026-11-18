/** Shared count treatment for header actions and chat todos. */
export function CountBadge({ count, className = '' }: { count: number; className?: string }) {
  if (!Number.isFinite(count) || count <= 0) return null;
  const value = Math.floor(count);
  const diameter = Math.max(16, String(value).length * 6 + 6);
  return (
    <span className={`aglit-count-badge ${className}`} style={{ width: diameter, height: diameter }}>
      {value}
    </span>
  );
}
