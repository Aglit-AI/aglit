import { useEffect, useState } from 'react';

interface ThoughtBubbleProps {
  text: string;
  position?:
    | 'top-left'
    | 'top-center'
    | 'top-right'
    | 'above-head-left'
    | 'side-of-head'
    | 'bottom-left'
    | 'bottom-right';
  isVisible?: boolean;
  maxLength?: number;
}

export function ThoughtBubble({
  text,
  position = 'top-right',
  isVisible = true,
  maxLength = 200,
}: ThoughtBubbleProps) {
  const [displayText, setDisplayText] = useState('');
  const [isAnimating, setIsAnimating] = useState(false);

  // Check if text ends with ellipsis (for thinking indicator)
  const endsWithEllipsis = text.endsWith('...');

  // Remove trailing ellipsis before truncation to avoid double dots
  const textWithoutEllipsis = endsWithEllipsis ? text.slice(0, -3) : text;

  // Truncate text if too long, then add ellipsis back if needed
  const truncatedText =
    textWithoutEllipsis.length > maxLength
      ? textWithoutEllipsis.substring(0, maxLength) + '...'
      : textWithoutEllipsis;

  // Animate text appearance
  useEffect(() => {
    if (!isVisible) {
      setDisplayText('');
      return;
    }

    setIsAnimating(true);
    setDisplayText(truncatedText);

    const timer = setTimeout(() => {
      setIsAnimating(false);
    }, 300);

    return () => clearTimeout(timer);
  }, [truncatedText, isVisible]);

  if (!isVisible || !displayText) return null;

  const positionClasses = {
    'top-left': 'top-[12%] left-[20%]', // Near avatar head (avatar is centered)
    'top-center': 'top-4 left-1/2 -translate-x-1/2',
    'top-right': 'top-4 right-4',
    'above-head-left': 'top-4 left-[30%]', // To the left of avatar head (avatar is centered)
    'side-of-head': 'top-[25%] right-4', // Side of head, right side
    'bottom-left': 'bottom-24 left-4',
    'bottom-right': 'bottom-24 right-4',
  };

  return (
    <div
      className={`
        absolute ${positionClasses[position]}
        max-w-xs sm:max-w-sm md:max-w-md
        transition-all duration-300 ease-out
        ${isAnimating ? 'opacity-0 translate-y-2' : 'opacity-100 translate-y-0'}
      `}
    >
      {/* Bubble */}
      <div className="relative bg-white rounded-2xl px-4 py-3 shadow-lg">
        {/* Content with inline thinking dots */}
        <p className="text-slate-700 text-sm leading-relaxed">
          {displayText}
          {endsWithEllipsis && (
            <span className="inline-flex gap-0.5 ml-1 align-middle">
              <span
                className="w-1 h-1 bg-slate-400 rounded-full animate-bounce"
                style={{ animationDelay: '0ms', animationDuration: '0.6s' }}
              />
              <span
                className="w-1 h-1 bg-slate-400 rounded-full animate-bounce"
                style={{ animationDelay: '100ms', animationDuration: '0.6s' }}
              />
              <span
                className="w-1 h-1 bg-slate-400 rounded-full animate-bounce"
                style={{ animationDelay: '200ms', animationDuration: '0.6s' }}
              />
            </span>
          )}
        </p>

        {/* Tail bubble decorations - position based on bubble location */}
        <div
          className={`absolute flex gap-1 ${
            position === 'side-of-head'
              ? '-left-3 top-1/2 -translate-y-1/2 flex-col'
              : position === 'top-center'
                ? '-bottom-3 left-1/2 -translate-x-1/2'
                : position === 'top-left'
                  ? '-bottom-3 right-4' // Point toward avatar (bottom-right)
                  : position === 'above-head-left'
                    ? '-bottom-3 right-4'
                    : position.includes('left')
                      ? '-bottom-3 left-8'
                      : '-bottom-3 right-8'
          }`}
        >
          <div className="w-3 h-3 bg-white rounded-full shadow" />
          <div
            className={`w-2 h-2 bg-white rounded-full shadow ${position === 'side-of-head' ? 'ml-2' : 'mt-2'}`}
          />
        </div>
      </div>
    </div>
  );
}

export default ThoughtBubble;
