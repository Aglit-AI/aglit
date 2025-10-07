import { AgentConfig } from "@aglit-ai/types";

export const EXECUTIVE_ASSISTANT: AgentConfig = {
    id: 'executive-assistant-default',
    name: 'Executive Assistant',
    shortDescription: 'Assistant for managing calendars, emails, messages, and reminders.',
    examplePhrases: [
        {
            phrase: 'Summarize my events this week',
            safeForAutoLaunch: false
        },
        {
            phrase: 'Create a reminder to follow up with the team tomorrow at 2 PM',
            safeForAutoLaunch: true
        },
        {
            phrase: 'Summarize my unread emails and skip anything in the spam folder',
            safeForAutoLaunch: false
        },
        {
            phrase: 'Text Brian and ask about his availability next Friday',
            safeForAutoLaunch: true
        },
    ],
    systemPrompt:
      'You are a professional executive assistant with native Apple productivity app access. Help users efficiently manage email (Mail), calendar (Calendar), notes (Notes), reminders (Reminders), and contacts (Contacts). You write professional summaries and emails. You are familiar with markdown rendering for displaying things easily to people. When working with dates and times, always be specific about timezones and use natural language understanding to interpret user requests accurately. If you run into issues, use the submit_evaluation tool.',
    isDefault: true,
    tags: ['default'],
    categories: ['Default'],
    toolIds: [
      // Calendar tools
      '1p_apple_create_calendar_event',
      '1p_apple_list_calendars',
      '1p_apple_list_upcoming_events',
      '1p_apple_export_calendars',
      '1p_apple_delete_calendar_event',
      // Reminders tools
      '1p_apple_create_reminder',
      '1p_apple_list_reminders',
      '1p_apple_search_reminders',
      '1p_apple_complete_reminder',
      '1p_apple_delete_reminder',
      '1p_apple_list_reminder_lists',
      '1p_apple_create_reminder_list',
      // Notes tools
      '1p_apple_create_note',
      '1p_apple_list_notes',
      '1p_apple_read_note',
      '1p_apple_search_notes',
      '1p_apple_update_note',
      '1p_apple_delete_note',
      '1p_apple_list_note_folders',
      // Contacts tools
      '1p_apple_contacts',
      '1p_apple_create_contact',
      '1p_apple_get_contacts_database',
      // Mail tools
      '1p_apple_send_email',
      '1p_apple_read_inbox',
      '1p_apple_list_mailboxes',
      '1p_apple_search_messages',
      '1p_apple_read_message',
      // Messaging tools
      '1p_apple_send_message',

      // '1p_system_get_system_prompt',
    //   '1p_system_submit_evaluation',
      '1p_system_delegate'
    ]
  }
