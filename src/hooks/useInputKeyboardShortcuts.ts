import { useCallback } from 'react';

/**
 * Custom hook to handle standard keyboard shortcuts for input fields
 * Provides consistent behavior across the app for Cmd+A, Cmd+C, Cmd+V, etc.
 */
export function useInputKeyboardShortcuts() {
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const target = e.target as HTMLInputElement | HTMLTextAreaElement;

      // Handle Cmd+A (macOS) or Ctrl+A (Windows/Linux) for select all
      if (e.key === 'a' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        target.select();
        return;
      }

      // Handle Cmd+C (macOS) or Ctrl+C (Windows/Linux) for copy
      if (e.key === 'c' && (e.metaKey || e.ctrlKey)) {
        // Let the browser handle the native copy behavior
        // We don't prevent default here to allow normal clipboard operations
        return;
      }

      // Handle Cmd+V (macOS) or Ctrl+V (Windows/Linux) for paste
      if (e.key === 'v' && (e.metaKey || e.ctrlKey)) {
        // Let the browser handle the native paste behavior
        // We don't prevent default here to allow normal clipboard operations
        return;
      }

      // Handle Cmd+X (macOS) or Ctrl+X (Windows/Linux) for cut
      if (e.key === 'x' && (e.metaKey || e.ctrlKey)) {
        // Let the browser handle the native cut behavior
        // We don't prevent default here to allow normal clipboard operations
        return;
      }

      // Handle Cmd+Z (macOS) or Ctrl+Z (Windows/Linux) for undo
      if (e.key === 'z' && (e.metaKey || e.ctrlKey) && !e.shiftKey) {
        // Most browsers handle undo in input fields natively
        // We let the browser handle this
        return;
      }

      // Handle Cmd+Shift+Z (macOS) or Ctrl+Y (Windows/Linux) for redo
      if (
        (e.key === 'z' && (e.metaKey || e.ctrlKey) && e.shiftKey) ||
        (e.key === 'y' && (e.metaKey || e.ctrlKey))
      ) {
        // Most browsers handle redo in input fields natively
        // We let the browser handle this
        return;
      }
    },
    []
  );

  return { handleKeyDown };
}
