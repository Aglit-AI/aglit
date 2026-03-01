import React from 'react';
import ReactDOM from 'react-dom';

import { X } from 'lucide-react';

import { useTypedTranslation } from '../i18n';

interface WebDialogProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  url: string;
  maxWidth?: 'sm' | 'md' | 'lg' | 'xl' | '2xl' | '3xl' | '4xl' | '5xl' | '6xl' | '7xl';
}

export function WebDialog({
  isOpen,
  onClose,
  title,
  url,
  maxWidth = '5xl', // Default to a larger size for web content
}: WebDialogProps) {
  const { t } = useTypedTranslation();
  React.useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };

    if (isOpen) {
      document.addEventListener('keydown', handleEscape);
      document.body.style.overflow = 'hidden'; // Prevent body scroll
    }

    return () => {
      document.removeEventListener('keydown', handleEscape);
      document.body.style.overflow = 'unset';
    };
  }, [isOpen, onClose]);

  const maxWidthClass = {
    sm: 'max-w-sm',
    md: 'max-w-md',
    lg: 'max-w-lg',
    xl: 'max-w-xl',
    '2xl': 'max-w-2xl',
    '3xl': 'max-w-3xl',
    '4xl': 'max-w-4xl',
    '5xl': 'max-w-5xl',
    '6xl': 'max-w-6xl',
    '7xl': 'max-w-7xl',
  }[maxWidth];

  if (!isOpen) return null;

  const dialogContent = (
    <div
      className="fixed inset-0 flex items-center justify-center p-4 animate-fade-in-up bg-black/80 backdrop-blur-sm z-[100002]"
      onClick={onClose} // Close when clicking outside
    >
      <div
        className={`relative w-full max-h-[96vh] flex flex-col overflow-hidden bg-gradient-to-br from-slate-900 to-slate-950 border border-blue-400/30 rounded-2xl shadow-[0_0_80px_rgba(59,130,246,0.3)] ${maxWidthClass}`}
        onClick={e => e.stopPropagation()} // Prevent closing when clicking inside
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 sm:px-6 py-3 sm:py-4 bg-gradient-to-r from-slate-900/95 to-slate-950/95 backdrop-blur-xl border-b border-blue-400/20 flex-shrink-0">
          <h2 className="text-lg sm:text-xl font-bold bg-gradient-to-r from-blue-300 to-cyan-300 bg-clip-text text-transparent">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-full bg-slate-800/90 hover:bg-slate-700/90 transition-colors duration-200 border border-slate-600/50 text-slate-300"
            aria-label={t('dialogs.closeDialog')}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Content - iframe */}
        <div className="flex-1 min-h-0">
          <iframe
            src={url}
            title={title}
            className="w-full h-full border-none"
            allowFullScreen
          ></iframe>
        </div>
      </div>
    </div>
  );

  return ReactDOM.createPortal(dialogContent, document.body);
}
