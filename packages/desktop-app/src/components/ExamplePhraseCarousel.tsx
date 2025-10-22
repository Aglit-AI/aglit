import { useEffect, useState } from 'react';

import type { AgentExamplePhrase } from '@aglit-ai/types';

interface ExamplePhraseCarouselProps {
  phrases?: AgentExamplePhrase[];
  variant?: 'default' | 'hero' | 'action-hint';
  className?: string;
  onClick?: (phrase: AgentExamplePhrase) => void;
}

export function ExamplePhraseCarousel({
  phrases,
  variant = 'default',
  className = '',
  onClick,
}: ExamplePhraseCarouselProps) {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isVisible, setIsVisible] = useState(true);

  useEffect(() => {
    if (!phrases || phrases.length <= 1) return;

    const interval = setInterval(() => {
      setIsVisible(false);
      setTimeout(() => {
        setCurrentIndex(prev => (prev + 1) % phrases.length);
        setIsVisible(true);
      }, 400);
    }, 5000);

    return () => clearInterval(interval);
  }, [phrases]);

  if (!phrases || phrases.length === 0) return null;

  const currentPhrase = phrases[currentIndex];
  const normalizedPhrase = (currentPhrase?.phrase || '').trim();
  const displayPhrase = normalizedPhrase
    ? normalizedPhrase.charAt(0).toUpperCase() + normalizedPhrase.slice(1)
    : '';
  const MAX_DISPLAY_LENGTH = 35;
  const truncatedPhrase =
    displayPhrase.length > MAX_DISPLAY_LENGTH
      ? `${displayPhrase.slice(0, MAX_DISPLAY_LENGTH).trimEnd()}…`
      : displayPhrase;

  const isHero = variant === 'hero';
  const isActionHint = variant === 'action-hint';

  const containerClasses = isHero
    ? `relative w-full transition-all duration-500 ${isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-1'}`
    : isActionHint
      ? `transition-all duration-400 max-w-[300px] ${isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-1'}`
      : `text-left overflow-hidden w-full transition-all duration-400 ${isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-1'}`;

  const textClasses = isHero
    ? 'text-sm italic text-blue-200/90 cursor-pointer hover:text-blue-100 hover:underline '
    : isActionHint
      ? 'text-xs italic text-neutral-500 dark:text-neutral-400 cursor-pointer hover:text-neutral-700 dark:hover:text-neutral-300 hover:underline transition-colors line-clamp-1 block'
      : 'text-xs leading-snug italic text-blue-200/70 cursor-pointer hover:text-blue-200 hover:underline line-clamp-2 max-h-[2.6em] block w-full text-left';

  const handleClick = () => {
    if (onClick && displayPhrase) {
      onClick({
        phrase: displayPhrase,
      });
    }
  };

  return (
    <div className={`${containerClasses} ${className}`}>
      <span
        className={textClasses}
        onClick={handleClick}
        role={onClick ? 'button' : undefined}
        tabIndex={onClick ? 0 : undefined}
      >
        "{truncatedPhrase}"
      </span>
    </div>
  );
}
