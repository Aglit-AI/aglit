import { useCallback } from 'react';

import { Chat } from '@aglit-ai/types';

/**
 * Hook for substituting context variables in text
 * Replaces ${VAR_X} patterns with actual values from chat context
 */
export function useVariableSubstitution(chat?: Chat) {
  const substituteVariables = useCallback(
    (text: string): string => {
      if (!text || !chat?.contextVariables) {
        // Debug logging for missing context
        if (text && text.includes('${VAR_')) {
          const variables = text.match(/\$\{([^}]+)\}/g) || [];
          console.log('🚨 [useVariableSubstitution] Missing context for variables:', {
            text: text.substring(0, 100) + (text.length > 100 ? '...' : ''),
            hasChat: !!chat,
            hasContextVariables: !!chat?.contextVariables,
            contextVariables: chat?.contextVariables,
            chatId: chat?.id,
            variablesCount: chat?.contextVariables ? Object.keys(chat.contextVariables).length : 0,
            foundVariables: variables,
          });
        }
        return text;
      }

      // Replace ${VAR_X} patterns with actual values
      return text.replace(/\$\{([^}]+)\}/g, (match, varName) => {
        const value = chat.contextVariables?.[varName];
        if (value !== undefined) {
          console.log(`✅ [useVariableSubstitution] Substituted ${match} -> ${value}`);
          return value;
        }
        // If variable not found, keep original pattern
        console.log(
          `❌ [useVariableSubstitution] Variable ${varName} not found in context. Available:`,
          Object.keys(chat.contextVariables || {})
        );
        return match;
      });
    },
    [chat?.contextVariables]
  );

  const hasVariables = useCallback((text: string): boolean => {
    return /\$\{[^}]+\}/.test(text);
  }, []);

  return {
    substituteVariables,
    hasVariables,
    contextVariables: chat?.contextVariables || {},
  };
}
