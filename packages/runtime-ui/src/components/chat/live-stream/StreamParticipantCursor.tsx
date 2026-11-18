import type { CSSProperties } from 'react';

export function StreamParticipantCursor({ label, color, style }: {
  label: string;
  color: string;
  style?: CSSProperties;
}) {
  return (
    <div className="absolute left-0 top-0" style={{ ...style, color }}>
      <svg width="18" height="22" viewBox="0 0 18 22" aria-hidden="true">
        <path d="M1 1 L16 14 L9 15 L6 21 Z" fill="currentColor" stroke="white" strokeWidth="1.5" />
      </svg>
      <span className="absolute left-3 top-5 max-w-[240px] truncate rounded px-2 py-1 text-[11px] font-medium text-white shadow" style={{ background: color }}>
        {label}
      </span>
    </div>
  );
}
