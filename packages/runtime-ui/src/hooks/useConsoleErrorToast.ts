import { useEffect, useState } from 'react';

interface ConsoleError {
  id: string;
  message: string;
  timestamp: number;
}

// Check if we're in production (Vite sets import.meta.env.PROD = true for production builds)
const isProduction = import.meta.env.PROD;

export const useConsoleErrorToast = () => {
  const [errors, setErrors] = useState<ConsoleError[]>([]);

  useEffect(() => {
    // In production, don't show console errors as toasts (they still appear in logs)
    if (isProduction) {
      return;
    }

    // Store original console.error
    const originalError = console.error;

    // Override console.error to capture errors
    console.error = (...args: any[]) => {
      // Call original console.error
      originalError(...args);

      // Extract error message
      const message = args
        .map(arg => {
          if (arg instanceof Error) {
            return arg.message;
          } else if (typeof arg === 'object') {
            try {
              return JSON.stringify(arg);
            } catch {
              return String(arg);
            }
          }
          return String(arg);
        })
        .join(' ');

      // Skip if message is empty or too short
      if (!message || message.length < 3) return;

      // Skip common non-critical errors that would be too noisy
      const skipPatterns = [
        'ResizeObserver loop limit exceeded',
        'Non-passive event listener',
        'Failed to fetch chrome-extension://',
        'Uncaught (in promise) AbortError: The operation was aborted',
        "Failed to execute 'removeChild' on 'Node'",
        'Unchecked runtime.lastError',
        "GET /oauth/user IPC failed: Error invoking remote method 'api': Error: HTTP 401: Not authenticated",
        "GET /subscriptions/status IPC failed: Error invoking remote method 'api': Error: HTTP 401: Authentication required",
        "GET /subscriptions/status IPC failed: Error invoking remote method 'api': Error: HTTP 401: ACCESS_TOKEN_EXPIRED",
        "GET /subscriptions/receipts IPC failed: Error invoking remote method 'api': Error: HTTP 401: Authentication required",
        "GET /subscriptions/receipts IPC failed: Error invoking remote method 'api': Error: HTTP 401: ACCESS_TOKEN_EXPIRED",
        'Remote sessions SSE stream error: [object Event]',
        'Electron Security Warning (Insecure Content-Security-Policy)',
        'Session not found: ',
        'xterm.js: Parsing error',
      ];

      if (skipPatterns.some(pattern => message.includes(pattern))) {
        return;
      }

      // Add error to toast list
      const errorId = `error-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const newError: ConsoleError = {
        id: errorId,
        message: message.length > 200 ? message.substring(0, 200) + '...' : message,
        timestamp: Date.now(),
      };

      setErrors(prev => {
        // Limit to 3 errors max to avoid screen clutter
        const newErrors = [newError, ...prev].slice(0, 3);
        return newErrors;
      });
    };

    // Also capture unhandled promise rejections
    const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
      // A cancelled request (unmount, navigation, superseded stream) rejects with
      // AbortError. That is expected teardown, not a failure worth a toast.
      const reason = event.reason as { name?: unknown } | null | undefined;
      if (reason && typeof reason === 'object' && reason.name === 'AbortError') return;
      const message = event.reason instanceof Error ? event.reason.message : String(event.reason);

      // Skip if already handled by console.error
      if (message.includes('Uncaught (in promise)')) return;

      const errorId = `rejection-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const newError: ConsoleError = {
        id: errorId,
        message: `Unhandled Promise: ${message.length > 150 ? message.substring(0, 150) + '...' : message}`,
        timestamp: Date.now(),
      };

      setErrors(prev => [newError, ...prev].slice(0, 3));
    };

    window.addEventListener('unhandledrejection', handleUnhandledRejection);

    // Cleanup function
    return () => {
      console.error = originalError;
      window.removeEventListener('unhandledrejection', handleUnhandledRejection);
    };
  }, []);

  const removeError = (id: string) => {
    setErrors(prev => prev.filter(error => error.id !== id));
  };

  const clearAllErrors = () => {
    setErrors([]);
  };

  return {
    errors,
    removeError,
    clearAllErrors,
  };
};
