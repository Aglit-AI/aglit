/** Tailscale's nine-node mark for its dedicated sign-in button. */
export function TailscaleIcon({className = 'h-4 w-4'}: {className?: string}) {
  return <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    {[5, 12, 19].flatMap((cy, row) => [5, 12, 19].map((cx, column) =>
      <circle key={`${row}-${column}`} cx={cx} cy={cy} r={2.6} opacity={row === 1 || column === 1 ? 1 : 0.35}/>
    ))}
  </svg>;
}
