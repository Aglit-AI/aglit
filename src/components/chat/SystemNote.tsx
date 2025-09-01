import React from 'react';

export interface SystemNoteProps {
  message: string;
  className?: string;
}

export function SystemNote({ message, className = '' }: SystemNoteProps) {
  const [isExpanded, setIsExpanded] = React.useState(true);

  return (
    <div className={`mb-3 bg-warm-50 dark:bg-dark-surface-100 border border-warm-200 dark:border-dark-surface-300 rounded-md ${className}`}>
      <div className="px-3 py-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center space-x-1.5">
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" xmlns="http://www.w3.org/2000/svg" className="opacity-60">
              <path d="M6 2C4.9 2 4 2.9 4 4V5H3C2.45 5 2 5.45 2 6V9C2 9.55 2.45 10 3 10H9C9.55 10 10 9.55 10 9V6C10 5.45 9.55 5 9 5H8V4C8 2.9 7.1 2 6 2ZM6 3C6.55 3 7 3.45 7 4V5H5V4C5 3.45 5.45 3 6 3ZM6 6.5C6.28 6.5 6.5 6.72 6.5 7C6.5 7.28 6.28 7.5 6 7.5C5.72 7.5 5.5 7.28 5.5 7C5.5 6.72 5.72 6.5 6 6.5Z" fill="currentColor" className="text-warm-400 dark:text-dark-surface-400"/>
            </svg>
            <span className="text-xs font-medium text-warm-600 dark:text-dark-surface-600 uppercase tracking-wide">
              System Note
            </span>
          </div>
          <button
            onClick={() => setIsExpanded(!isExpanded)}
            className={`text-warm-500 dark:text-dark-surface-500 hover:text-warm-700 dark:hover:text-dark-surface-700 transform transition-transform duration-200 ${
              isExpanded ? 'rotate-90' : ''
            }`}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" xmlns="http://www.w3.org/2000/svg">
              <path 
                d="M4.5 2.5L8 6L4.5 9.5" 
                stroke="currentColor" 
                strokeWidth="1.5" 
                strokeLinecap="round" 
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </div>
        
        {isExpanded && (
          <div className="mt-2 pt-2 border-t border-warm-200 dark:border-dark-surface-300">
            <div className="text-xs text-warm-700 dark:text-dark-surface-300 leading-relaxed">
              <i>The model's response did not use a tool</i>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}