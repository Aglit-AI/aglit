#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

const agentManagementPath = path.join(__dirname, '../packages/desktop-app/api/src/services/agent/agent-management-service.ts');

// Map of old tool IDs to new tool IDs
const toolIdMapping = {
  // System tools
  'get_system_prompt': 'p1_system_get_system_prompt',
  'conversation_complete': 'p1_system_submit_evaluation',
  'delegate': 'p1_system_create_chat',
  'create_chat': 'p1_system_create_chat',
  'submit_evaluation': 'p1_system_submit_evaluation',

  // Browser tools
  'type': 'p1_browser_browser_type',
  'browser_type': 'p1_browser_browser_type',
  'click': 'p1_browser_click',
  'navigate': 'p1_browser_navigate',
  'open_browser': 'p1_browser_open_browser',
  'close_browser': 'p1_browser_close_browser',
  'execute_javascript': 'p1_browser_execute_javascript',
  'snapshot': 'p1_browser_snapshot',
  'list_tabs': 'p1_browser_list_tabs',
  'open_tab': 'p1_browser_open_tab',
  'close_tab': 'p1_browser_close_tab',
  'switch_tab': 'p1_browser_switch_tab',
  'start_recording': 'p1_browser_start_recording',
  'stop_recording': 'p1_browser_stop_recording',
  'open_electron': 'p1_browser_open_electron',
  'focus_browser': 'p1_browser_focus_browser',

  // Terminal tools
  'open_terminal': 'p1_terminal_open_terminal',
  'terminal_type': 'p1_terminal_terminal_type',
  'view_terminal': 'p1_terminal_view_terminal',
  'close_terminal': 'p1_terminal_close_terminal',
  'terminal_snapshot': 'p1_terminal_terminal_snapshot',
  'terminal_file_write': 'p1_terminal_file_write',
  'terminal_file_update': 'p1_terminal_file_update',
  'analyze_file_and_folder': 'p1_terminal_analyze_file_and_folder',
  'code_feature': 'p1_terminal_code_feature',

  // Agent Builder tools
  'create_tool': 'p1_agent_builder_create_tool',
  'update_tool': 'p1_agent_builder_update_tool',
  'test_tool': 'p1_agent_builder_test_tool',
  'create_agent': 'p1_agent_builder_create_agent',
  'update_agent': 'p1_agent_builder_update_agent',
  'list_agents': 'p1_agent_builder_list_agents',
  'get_agent': 'p1_agent_builder_get_agent',
  'list_tool_names': 'p1_agent_builder_list_tool_names',
  'get_tool_details': 'p1_agent_builder_get_tool_details',
  'execute_tool': 'p1_agent_builder_execute_tool',
  'clear_evaluation': 'p1_agent_builder_clear_evaluation',
  'get_evaluation': 'p1_agent_builder_get_evaluation',
  'integrate_with_mcp': 'p1_agent_builder_integrate_with_mcp',

  // GitHub tools
  'github_operations': 'p1_github_github_operations',
  'github_create_pr_with_media': 'p1_github_github_create_pr_with_media',

  // Apple tools
  'create_calendar_event': 'p1_apple_create_calendar_event',
  'list_calendars': 'p1_apple_list_calendars',
  'delete_calendar_event': 'p1_apple_delete_calendar_event',
  'create_reminder': 'p1_apple_create_reminder',
  'list_reminders': 'p1_apple_list_reminders',
  'search_reminders': 'p1_apple_search_reminders',
  'complete_reminder': 'p1_apple_complete_reminder',
  'delete_reminder': 'p1_apple_delete_reminder',
  'list_reminder_lists': 'p1_apple_list_reminder_lists',
  'create_reminder_list': 'p1_apple_create_reminder_list',
  'create_note': 'p1_apple_create_note',
  'list_notes': 'p1_apple_list_notes',
  'read_note': 'p1_apple_read_note',
  'search_notes': 'p1_apple_search_notes',
  'update_note': 'p1_apple_update_note',
  'delete_note': 'p1_apple_delete_note',
  'list_note_folders': 'p1_apple_list_note_folders',
  'create_contact': 'p1_apple_create_contact',
  'get_contacts_database': 'p1_apple_get_contacts_database',
  'send_email': 'p1_apple_send_email',
  'send_message': 'p1_apple_send_message',
  'execute_applescript': 'p1_apple_execute_applescript',
  'open_location': 'p1_apple_open_location',
  'make_call': 'p1_apple_make_call',

  // Google tools
  'google_drive_list': 'p1_google_google_drive_list',
  'google_drive_read_file': 'p1_google_google_drive_read_file',
  'gmail_list_messages': 'p1_google_gmail_list_messages',
  'gmail_send_message': 'p1_google_gmail_send_message',
};

function updateAgentConfig() {
  let content = fs.readFileSync(agentManagementPath, 'utf-8');
  let updateCount = 0;

  // Replace each old tool ID with new one
  for (const [oldId, newId] of Object.entries(toolIdMapping)) {
    const oldPattern = new RegExp(`'${oldId}'`, 'g');
    const matches = content.match(oldPattern);
    if (matches) {
      content = content.replace(oldPattern, `'${newId}'`);
      console.log(`  ${oldId} -> ${newId} (${matches.length} occurrences)`);
      updateCount += matches.length;
    }
  }

  fs.writeFileSync(agentManagementPath, content, 'utf-8');
  console.log(`\n✅ Updated ${updateCount} tool ID references in agent configurations`);
}

console.log('Updating agent configurations with new tool IDs...\n');
updateAgentConfig();
