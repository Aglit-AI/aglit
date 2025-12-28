import { useEffect, useState } from 'react';

interface ThoughtBubbleProps {
  text: string;
  position?:
    | 'top-left'
    | 'top-center'
    | 'top-right'
    | 'above-head-left'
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

  // Truncate text if too long
  const truncatedText = text.length > maxLength ? text.substring(0, maxLength) + '...' : text;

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
    'top-left': 'top-4 left-4',
    'top-center': 'top-4 left-1/2 -translate-x-1/2',
    'top-right': 'top-4 right-4',
    'above-head-left': 'top-4 left-[30%]', // To the left of avatar head (avatar is centered)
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
          {text.endsWith('...') && (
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

        {/* Tail bubble decorations */}
        <div
          className={`absolute -bottom-3 flex gap-1 ${position === 'top-center' ? 'left-1/2 -translate-x-1/2' : position === 'above-head-left' ? 'right-4' : position.includes('left') ? 'left-8' : 'right-8'}`}
        >
          <div className="w-3 h-3 bg-white rounded-full shadow" />
          <div className="w-2 h-2 bg-white rounded-full shadow mt-2" />
        </div>
      </div>
    </div>
  );
}

export default ThoughtBubble;
