import { memo } from 'react';
import type { SVGProps } from 'react';

type VoiceBarsIconProps = SVGProps<SVGSVGElement>;

const baseClassName = 'h-4 w-4';

export const VoiceBarsIcon = memo(function VoiceBarsIcon({
  className,
  ...props
}: VoiceBarsIconProps) {
  const resolvedClassName = className ? `${baseClassName} ${className}` : baseClassName;

  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={resolvedClassName}
      aria-hidden="true"
      {...props}
    >
      <line x1="4" y1="14" x2="4" y2="10" />
      <line x1="8" y1="16" x2="8" y2="8" />
      <line x1="12" y1="18" x2="12" y2="6" />
      <line x1="16" y1="16" x2="16" y2="8" />
      <line x1="20" y1="14" x2="20" y2="10" />
    </svg>
  );
});
