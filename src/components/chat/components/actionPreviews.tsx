import React, { useState } from 'react';
import { Settings, Copy, Check } from 'lucide-react';
import { ActionPreviewProps } from '../types/actionTypes';
import { getHumanReadableParameterName, formatParameterValue } from '../utils/parameterUtils';
import { EmailPreview } from './EmailPreview';
import { useVariableSubstitution } from '../../../hooks/useVariableSubstitution';

/**
 * Default parameters preview component
 */
export function ParametersPreview({ arguments: args, className = '', chat }: ActionPreviewProps) {
  const [copiedFields, setCopiedFields] = useState<Set<string>>(new Set());
  const { substituteVariables, hasVariables } = useVariableSubstitution(chat);

  if (Object.keys(args).length === 0) return null;

  const copyToClipboard = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedFields(prev => new Set([...prev, key]));
      setTimeout(() => {
        setCopiedFields(prev => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }, 2000);
    } catch (err) {
      console.error('Failed to copy to clipboard:', err);
    }
  };
  
  return (
    <div className={`space-y-2 ${className}`}>
      <div className="bg-warm-25 dark:bg-dark-surface-75 border border-warm-200 dark:border-dark-surface-300 rounded p-3 space-y-2">
        <div className="flex items-center space-x-2 mb-2">
          <Settings className="w-3 h-3 text-warm-600 dark:text-dark-surface-600" />
          <span className="text-xs font-medium text-warm-700 dark:text-dark-surface-700">Parameters</span>
        </div>
        
        <div className="space-y-1">
          {Object.entries(args)
            .slice(0, 5)
            .map(([key, value]) => {
              // Get the original string value for copying
              const originalValue = String(value);
              // Handle escaped newlines and variable substitution for display
              let displayString = typeof value === 'string' ? value.replace(/\\n/g, '\n') : originalValue;
              
              // Apply variable substitution if this is a string with variables
              if (typeof value === 'string' && hasVariables(value)) {
                displayString = substituteVariables(displayString);
              }
              
              // Check if the original value is long (before any truncation)
              const isLongValue = originalValue.length > 50;
              const displayValue = isLongValue ? displayString.substring(0, 47) + '...' : displayString;
              
              return (
                <div key={key} className="flex items-start group">
                  <span className="text-xs text-warm-500 dark:text-dark-surface-500 font-medium w-32 flex-shrink-0 uppercase tracking-wide">
                    {getHumanReadableParameterName(key)}:
                  </span>
                  <div className="flex-1 ml-2 relative">
                    <span 
                      className="text-xs text-warm-700 dark:text-dark-surface-700 whitespace-pre-wrap block pr-6"
                      title={isLongValue ? originalValue : undefined}
                    >
                      {displayValue}
                    </span>
                    {isLongValue && (
                      <button
                        onClick={() => copyToClipboard(key, originalValue)}
                        className="absolute right-0 top-0 p-1 opacity-0 group-hover:opacity-100 hover:bg-warm-100 dark:hover:bg-dark-surface-100 rounded transition-all duration-200"
                        title="Copy full value"
                      >
                        {copiedFields.has(key) ? (
                          <Check size={12} className="text-green-600 dark:text-green-400" />
                        ) : (
                          <Copy size={12} className="text-warm-500 dark:text-dark-surface-500" />
                        )}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          {Object.keys(args).length > 5 && (
            <div className="text-xs text-warm-500 dark:text-dark-surface-500 italic">
              +{Object.keys(args).length - 5} more parameters...
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Email send preview component (uses EmailPreview)
 */
export function EmailSendPreview({ arguments: args, className = '', chat }: ActionPreviewProps) {
  return (
    <>
      <EmailPreview arguments={args} chat={chat} />
      <br/>
    </>
  );
}

/**
 * Contact search preview component  
 */
export function ContactSearchPreview({ arguments: args, className = '', chat }: ActionPreviewProps) {
  return <ParametersPreview arguments={args} className={className} chat={chat} />;
}

/**
 * Calendar list preview component
 */
export function CalendarListPreview({ arguments: args, className = '', chat }: ActionPreviewProps) {
  return <ParametersPreview arguments={args} className={className} chat={chat} />;
}

/**
 * Drive list preview component
 */
export function DriveListPreview({ arguments: args, className = '', chat }: ActionPreviewProps) {
  return <ParametersPreview arguments={args} className={className} chat={chat} />;
}

/**
 * Gmail list preview component
 */
export function GmailListPreview({ arguments: args, className = '', chat }: ActionPreviewProps) {
  return <ParametersPreview arguments={args} className={className} chat={chat} />;
}