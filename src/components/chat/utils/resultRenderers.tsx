import React from 'react';
import { GmailMessageList } from '../../tools/GmailMessageList';
import { GmailSendResult } from '../../tools/GmailSendResult';
import { ContactSearchResults } from '../../tools/ContactSearchResults';
import { CalendarEventsList } from '../../tools/CalendarEventsList';

/**
 * Render specialized result components for different tool types
 */
export function renderSpecializedResult(
  result: any, 
  toolName: string,
  onReauth?: () => void,
  originalArgs?: Record<string, any>
) {
  if ((toolName === 'google_gmail_list' || toolName.includes('gmail_list')) && Array.isArray(result)) {
    return <GmailMessageList messages={result} />;
  }
  
  if ((toolName === 'google_gmail_send' || toolName.includes('gmail_send')) && result) {
    return <GmailSendResult result={result} originalArgs={originalArgs} />;
  }
  
  if ((toolName === 'google_find_contact' || toolName.includes('find_contact')) && result && typeof result === 'object') {
    return <ContactSearchResults data={result} onReauth={onReauth} />;
  }
  
  if ((toolName === 'google_calendar_list' || toolName.includes('calendar_list')) && Array.isArray(result)) {
    return <CalendarEventsList events={result} />;
  }
  
  return null;
}