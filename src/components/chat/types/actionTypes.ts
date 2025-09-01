import React from 'react';
import { 
  EmailSendPreview, 
  ContactSearchPreview, 
  CalendarListPreview, 
  DriveListPreview, 
  GmailListPreview,
  ParametersPreview 
} from '../components/actionPreviews';

/**
 * Action types for different tools
 */
export type ActionType = 
  | 'email_send'
  | 'contact_search'
  | 'calendar_list'
  | 'drive_list'
  | 'gmail_list'
  | 'default';

/**
 * Preview component props interface
 */
export interface ActionPreviewProps {
  arguments: Record<string, any>;
  className?: string;
}

/**
 * Action component configuration
 */
export interface ActionComponentConfig {
  type: ActionType;
  previewComponent?: React.ComponentType<ActionPreviewProps>;
  showParametersInPreview?: boolean;
  customWidth?: string;
}

/**
 * Map tool names to their action configurations
 */
export const ACTION_TYPE_MAP: Record<string, ActionComponentConfig> = {
  // Gmail send tools
  'google_gmail_send': {
    type: 'email_send',
    previewComponent: EmailSendPreview,
    showParametersInPreview: false,
    customWidth: 'w-[50%] max-w-[50%]'
  },
  'outlook_send': {
    type: 'email_send',
    previewComponent: EmailSendPreview,
    showParametersInPreview: false,
    customWidth: 'w-[50%] max-w-[50%]'
  },
  
  // Contact tools
  'google_find_contact': {
    type: 'contact_search',
    previewComponent: ContactSearchPreview,
    showParametersInPreview: true
  },
  
  // Calendar tools  
  'google_calendar_list': {
    type: 'calendar_list',
    previewComponent: CalendarListPreview,
    showParametersInPreview: true
  },
  
  // Drive tools
  'google_drive_list': {
    type: 'drive_list',
    previewComponent: DriveListPreview,
    showParametersInPreview: true
  },
  
  // Gmail list tools
  'google_gmail_list': {
    type: 'gmail_list',
    previewComponent: GmailListPreview,
    showParametersInPreview: true
  }
};

/**
 * Get action configuration for a tool name
 */
export function getActionConfig(toolName: string): ActionComponentConfig {
  // Try exact match first
  if (ACTION_TYPE_MAP[toolName]) {
    return ACTION_TYPE_MAP[toolName];
  }
  
  // Try partial matches for flexibility
  for (const [mappedTool, config] of Object.entries(ACTION_TYPE_MAP)) {
    const lastPart = mappedTool.split('_').pop() || '';
    if (toolName.includes(lastPart)) {
      return config;
    }
  }
  
  // Default configuration
  return {
    type: 'default',
    showParametersInPreview: true
  };
}