import React, { useEffect, useState } from 'react';
import { X, AlertTriangle } from 'lucide-react';

interface ErrorToastProps {
  message: string;
  onClose: () => void;
  autoClose?: boolean;
  duration?: number;
}

export const ErrorToast: React.FC<ErrorToastProps> = ({ 
  message, 
  onClose, 
  autoClose = true, 
  duration = 5000 
}) => {
  useEffect(() => {
    if (autoClose) {
      const timer = setTimeout(() => {
        onClose();
      }, duration);
      return () => clearTimeout(timer);
    }
  }, [autoClose, duration, onClose]);

  return (
    <div className="bg-red-50 border border-red-200 rounded-lg p-4 shadow-lg min-w-80 max-w-md">
      <div className="flex items-start gap-3">
        <AlertTriangle className="h-5 w-5 text-red-600 flex-shrink-0 mt-0.5" />
        <div className="flex-1 min-w-0">
          <p className="text-sm text-red-800 break-words font-medium">
            Console Error
          </p>
          <p className="text-sm text-red-700 mt-1 break-words font-mono">
            {message}
          </p>
        </div>
        <button
          onClick={onClose}
          className="text-red-400 hover:text-red-600 flex-shrink-0"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
};

interface ErrorToastContainerProps {
  errors: { id: string; message: string }[];
  onRemoveError: (id: string) => void;
}

export const ErrorToastContainer: React.FC<ErrorToastContainerProps> = ({ 
  errors, 
  onRemoveError 
}) => {
  if (errors.length === 0) return null;

  return (
    <div className="fixed top-4 right-4 z-50 space-y-2">
      {errors.map((error) => (
        <ErrorToast
          key={error.id}
          message={error.message}
          onClose={() => onRemoveError(error.id)}
        />
      ))}
    </div>
  );
};