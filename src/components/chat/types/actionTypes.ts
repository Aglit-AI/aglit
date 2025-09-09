import React from 'react';
import { 
  EmailSendPreview, 
  ContactSearchPreview, 
  CalendarListPreview, 
  DriveListPreview, 
  GmailListPreview,
  BrowserActionPreview,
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
  | 'browser_action'
  | 'default';

/**
 * Preview component props interface
 */
export interface ActionPreviewProps {
  arguments: Record<string, any>;
  className?: string;
  chat?: any; // Chat context for variable substitution
}

/**
 * Action component configuration
 */
export interface ActionComponentConfig {
  type: ActionType;
  previewComponent: React.ComponentType<ActionPreviewProps>;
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
    customWidth: 'w-[50%] max-w-[50%]'
  },
  'outlook_send': {
    type: 'email_send',
    previewComponent: EmailSendPreview,
    customWidth: 'w-[50%] max-w-[50%]'
  },
  
  // Contact tools
  'google_find_contact': {
    type: 'contact_search',
    previewComponent: ContactSearchPreview
  },
  
  // Calendar tools  
  'google_calendar_list': {
    type: 'calendar_list',
    previewComponent: CalendarListPreview
  },
  
  // Drive tools
  'google_drive_list': {
    type: 'drive_list',
    previewComponent: DriveListPreview
  },
  
  // Gmail list tools
  'google_gmail_list': {
    type: 'gmail_list',
    previewComponent: GmailListPreview
  },
  
  // Browser tools
  'create_browser_session': {
    type: 'browser_action',
    previewComponent: BrowserActionPreview
  },
  'close_browser_session': {
    type: 'browser_action',
    previewComponent: BrowserActionPreview
  },
  'navigate_to_url': {
    type: 'browser_action',
    previewComponent: BrowserActionPreview
  },
  'click_element': {
    type: 'browser_action',
    previewComponent: BrowserActionPreview
  },
  'fill_input': {
    type: 'browser_action',
    previewComponent: BrowserActionPreview
  },
  'wait_for_selector': {
    type: 'browser_action',
    previewComponent: BrowserActionPreview
  },
  'get_text_content': {
    type: 'browser_action',
    previewComponent: BrowserActionPreview
  },
  'get_element_attribute': {
    type: 'browser_action',
    previewComponent: BrowserActionPreview
  },
  'get_page_title': {
    type: 'browser_action',
    previewComponent: BrowserActionPreview
  },
  'get_page_url': {
    type: 'browser_action',
    previewComponent: BrowserActionPreview
  },
  'take_screenshot': {
    type: 'browser_action',
    previewComponent: BrowserActionPreview
  },
  'execute_javascript': {
    type: 'browser_action',
    previewComponent: BrowserActionPreview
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
    previewComponent: ParametersPreview
  };
}