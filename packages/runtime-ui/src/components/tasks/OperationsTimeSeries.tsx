const hourMs = 3_600_000;
const timeLabel = new Intl.DateTimeFormat(undefined, { hour: 'numeric' });
const pointLabel = new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});

export function OperationsTimeSeries({ label, points, observedAt, format, tone = 'accent' }: {
  label: string;
  points: { at: number; value: number; detail?: string }[];
  observedAt: number;
  format(value: number): string;
  tone?: 'accent' | 'danger';
}) {
  const width = 360;
  const height = 108;
  const left = 48;
  const right = 17;
  const top = 9;
  const bottom = 83;
  const first = Math.floor((observedAt - 24 * hourMs) / hourMs) * hourMs;
  const last = first + 24 * hourMs;
  const ordered = [...points].sort((a, b) => a.at - b.at);
  const max = Math.max(0, ...ordered.map(point => point.value));
  const x = (at: number) => left + (at - first) / (last - first) * (width - left - right);
  const y = (value: number) => bottom - value / (max || 1) * (bottom - top);
  const color = tone === 'danger' ? 'var(--aglit-color-danger)' : 'var(--aglit-color-accent)';
  const line = ordered.map((point, index) => {
    const recent = index > 0 && point.at - ordered[index - 1].at <= hourMs;
    return (recent ? 'L' : 'M') + x(point.at) + ',' + y(point.value);
  }).join(' ');

  return <figure className="min-w-0 rounded-lg border border-[var(--aglit-line-soft)] p-2.5">
    <figcaption className="px-1 text-sm font-medium">{label}</figcaption>
    {!ordered.length ? <p className="grid h-24 place-items-center text-xs text-[var(--aglit-color-secondary)]">
      No observations in this window.
    </p> : <svg viewBox={`0 0 ${width} ${height}`} className="w-full" role="img" aria-label={label + ' by hour for the past 24 hours'}>
      <g fill="var(--aglit-color-secondary)" fontSize="9">
        {max > 0 && <text x={left - 5} y={top + 3} textAnchor="end">{format(max)}</text>}
        <text x={left - 5} y={bottom + 3} textAnchor="end">{format(0)}</text>
        {[first, first + 12 * hourMs, last].map(at =>
          <text key={at} x={x(at)} y={height - 7} textAnchor="middle">{timeLabel.format(at)}</text>)}
      </g>
      <line x1={left} y1={top} x2={width - right} y2={top} stroke="var(--aglit-line-soft)" />
      <line x1={left} y1={bottom} x2={width - right} y2={bottom} stroke="var(--aglit-line-soft)" />
      <path d={line} fill="none" stroke={color} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
      {ordered.map(point => <circle key={point.at} cx={x(point.at)} cy={y(point.value)} r="2" fill={color}>
        <title>{pointLabel.format(point.at)} · {format(point.value)}{point.detail ? ' · ' + point.detail : ''}</title>
      </circle>)}
    </svg>}
  </figure>;
}
