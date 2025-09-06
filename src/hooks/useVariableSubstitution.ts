import { useCallback } from 'react';
import { Chat } from '../../shared/types/message-types';

/**
 * Hook for substituting context variables in text
 * Replaces ${VAR_X} patterns with actual values from chat context
 */
export function useVariableSubstitution(chat?: Chat) {
  const substituteVariables = useCallback((text: string): string => {
    if (!text || !chat?.contextVariables) {
      return text;
    }

    // Replace ${VAR_X} patterns with actual values
    return text.replace(/\$\{([^}]+)\}/g, (match, varName) => {
      const value = chat.contextVariables?.[varName];
      if (value !== undefined) {
        return value;
      }
      // If variable not found, keep original pattern
      return match;
    });
  }, [chat?.contextVariables]);

  const hasVariables = useCallback((text: string): boolean => {
    return /\$\{[^}]+\}/.test(text);
  }, []);

  return {
    substituteVariables,
    hasVariables,
    contextVariables: chat?.contextVariables || {}
  };
}