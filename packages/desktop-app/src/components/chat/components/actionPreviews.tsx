import React, { useState } from 'react';
import { Settings, Copy, Check, Globe, Search } from 'lucide-react';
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
              // Get the original string value for copying - handle objects/arrays safely
              const originalValue = typeof value === 'object' ? JSON.stringify(value) : String(value);
              
              // Handle variable substitution for different data types
              let displayString: string;
              
              if (typeof value === 'string') {
                // Handle escaped newlines and apply variable substitution for strings
                displayString = value.replace(/\\n/g, '\n');
                if (hasVariables(value)) {
                  displayString = substituteVariables(displayString);
                }
              } else if (Array.isArray(value)) {
                // Handle arrays - substitute variables in array items
                console.log('🔍 [Array substitution] Original array:', value);
                const substitutedArray = value.map(item => {
                  if (typeof item === 'string' && hasVariables(item)) {
                    const substituted = substituteVariables(item);
                    console.log(`🔍 [Array substitution] ${item} → ${substituted}`);
                    return substituted;
                  }
                  return item;
                });
                console.log('🔍 [Array substitution] Final array:', substitutedArray);
                displayString = JSON.stringify(substitutedArray);
              } else {
                // For other types (objects, numbers, etc), use string representation
                displayString = originalValue;
              }
              
              // Handle display based on data type
              const isArray = Array.isArray(value);
              const isLongValue = originalValue.length > 50;
              
              let displayValue: string;
              let shouldScroll = false;
              
              if (isArray) {
                // For arrays, show full content with horizontal scroll if needed
                displayValue = displayString;
                shouldScroll = displayString.length > 50;
              } else {
                // For other types, use truncation as before
                displayValue = isLongValue ? displayString.substring(0, 47) + '...' : displayString;
              }
              
              return (
                <div key={key} className="flex items-start group">
                  <span className="text-xs text-warm-500 dark:text-dark-surface-500 font-medium w-32 flex-shrink-0 uppercase tracking-wide">
                    {getHumanReadableParameterName(key)}:
                  </span>
                  <div className="flex-1 ml-2 relative">
                    <span 
                      className={`text-xs text-warm-700 dark:text-dark-surface-700 block pr-6 ${
                        shouldScroll ? 'overflow-x-auto whitespace-nowrap' : 'whitespace-pre-wrap'
                      }`}
                      title={isLongValue ? originalValue : undefined}
                    >
                      {displayValue}
                    </span>
                    {(isLongValue || shouldScroll) && (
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

/**
 * Browser action preview component
 */
export function BrowserActionPreview({ arguments: args, className = '', chat }: ActionPreviewProps) {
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
      <div className="bg-blue-25 dark:bg-dark-surface-75 border border-blue-200 dark:border-dark-surface-300 rounded p-3 space-y-2">
        <div className="flex items-center space-x-2 mb-2">
          <Globe className="w-3 h-3 text-blue-600 dark:text-blue-400" />
          <span className="text-xs font-medium text-blue-700 dark:text-blue-300">Browser Action</span>
        </div>
        
        <div className="space-y-1">
          {Object.entries(args)
            .slice(0, 5)
            .map(([key, value]) => {
              const originalValue = typeof value === 'object' ? JSON.stringify(value) : String(value);
              
              let displayString: string;
              
              if (typeof value === 'string') {
                displayString = value.replace(/\\n/g, '\n');
                if (hasVariables(value)) {
                  displayString = substituteVariables(displayString);
                }
              } else if (Array.isArray(value)) {
                const substitutedArray = value.map(item => {
                  if (typeof item === 'string' && hasVariables(item)) {
                    return substituteVariables(item);
                  }
                  return item;
                });
                displayString = JSON.stringify(substitutedArray);
              } else {
                displayString = originalValue;
              }
              
              const isArray = Array.isArray(value);
              const isLongValue = originalValue.length > 50;
              
              let displayValue: string;
              let shouldScroll = false;
              
              if (isArray) {
                displayValue = displayString;
                shouldScroll = displayString.length > 50;
              } else {
                displayValue = isLongValue ? displayString.substring(0, 47) + '...' : displayString;
              }
              
              return (
                <div key={key} className="flex items-start group">
                  <span className="text-xs text-blue-500 dark:text-blue-400 font-medium w-32 flex-shrink-0 uppercase tracking-wide">
                    {getHumanReadableParameterName(key)}:
                  </span>
                  <div className="flex-1 ml-2 relative">
                    <span 
                      className={`text-xs text-blue-700 dark:text-blue-300 block pr-6 ${
                        shouldScroll ? 'overflow-x-auto whitespace-nowrap' : 'whitespace-pre-wrap'
                      }`}
                      title={isLongValue ? originalValue : undefined}
                    >
                      {displayValue}
                    </span>
                    {(isLongValue || shouldScroll) && (
                      <button
                        onClick={() => copyToClipboard(key, originalValue)}
                        className="absolute right-0 top-0 p-1 opacity-0 group-hover:opacity-100 hover:bg-blue-100 dark:hover:bg-dark-surface-100 rounded transition-all duration-200"
                        title="Copy full value"
                      >
                        {copiedFields.has(key) ? (
                          <Check size={12} className="text-green-600 dark:text-green-400" />
                        ) : (
                          <Copy size={12} className="text-blue-500 dark:text-blue-400" />
                        )}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          {Object.keys(args).length > 5 && (
            <div className="text-xs text-blue-500 dark:text-blue-400 italic">
              +{Object.keys(args).length - 5} more parameters...
            </div>
          )}
        </div>
      </div>
    </div>
  );
}