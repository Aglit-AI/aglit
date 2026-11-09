type Props = { text: string; className?: string };

/** Keep the filename's beginning and tail visible without changing its full label. */
export function MiddleEllipsis({ text, className = '' }: Props) {
  const characters = Array.from(text);
  const tailLength = Math.min(12, Math.ceil(characters.length / 2));
  const split = characters.length - tailLength;
  return <span className={`inline-flex min-w-0 max-w-full align-bottom ${className}`} title={text} aria-label={text}>
    <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap" aria-hidden="true">{characters.slice(0, split).join('')}</span>
    <span className="shrink-0 whitespace-nowrap" aria-hidden="true">{characters.slice(split).join('')}</span>
  </span>;
}
