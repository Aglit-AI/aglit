import React from 'react';
import { Settings } from 'lucide-react';
import { ActionPreviewProps } from '../types/actionTypes';
import { getHumanReadableParameterName, formatParameterValue } from '../utils/parameterUtils';
import { EmailPreview } from './EmailPreview';

/**
 * Default parameters preview component
 */
export function ParametersPreview({ arguments: args, className = '' }: ActionPreviewProps) {
  if (Object.keys(args).length === 0) return null;
  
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
              const formattedValue = formatParameterValue(value);
              const isLongValue = formattedValue.length > 50;
              const displayValue = isLongValue ? formattedValue.slice(0, 47) + '...' : formattedValue;
              
              return (
                <div key={key} className="flex">
                  <span className="text-xs text-warm-500 dark:text-dark-surface-500 font-medium w-32 flex-shrink-0 uppercase tracking-wide">
                    {getHumanReadableParameterName(key)}:
                  </span>
                  <span 
                    className="text-xs text-warm-700 dark:text-dark-surface-700 flex-1 ml-2 whitespace-pre-wrap"
                    title={isLongValue ? formattedValue : undefined}
                  >
                    {displayValue}
                  </span>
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
export function EmailSendPreview({ arguments: args, className = '' }: ActionPreviewProps) {
  return (
    <>
      <EmailPreview arguments={args} />
      <br/>
    </>
  );
}

/**
 * Contact search preview component  
 */
export function ContactSearchPreview({ arguments: args, className = '' }: ActionPreviewProps) {
  return <ParametersPreview arguments={args} className={className} />;
}

/**
 * Calendar list preview component
 */
export function CalendarListPreview({ arguments: args, className = '' }: ActionPreviewProps) {
  return <ParametersPreview arguments={args} className={className} />;
}

/**
 * Drive list preview component
 */
export function DriveListPreview({ arguments: args, className = '' }: ActionPreviewProps) {
  return <ParametersPreview arguments={args} className={className} />;
}

/**
 * Gmail list preview component
 */
export function GmailListPreview({ arguments: args, className = '' }: ActionPreviewProps) {
  return <ParametersPreview arguments={args} className={className} />;
}