#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

const agentManagementPath = path.join(__dirname, '../packages/desktop-app/api/src/services/agent/agent-management-service.ts');

// Map of old tool IDs to new tool IDs
const toolIdMapping = {
  // System tools
  'get_system_prompt': '1p_system_get_system_prompt',
  'conversation_complete': '1p_system_submit_evaluation',
  'delegate': '1p_system_create_chat',
  'create_chat': '1p_system_create_chat',
  'submit_evaluation': '1p_system_submit_evaluation',

  // Browser tools
  'type': '1p_browser_browser_type',
  'browser_type': '1p_browser_browser_type',
  'click': '1p_browser_click',
  'navigate': '1p_browser_navigate',
  'open_browser': '1p_browser_open_browser',
  'close_browser': '1p_browser_close_browser',
  'execute_javascript': '1p_browser_execute_javascript',
  'snapshot': '1p_browser_snapshot',
  'list_tabs': '1p_browser_list_tabs',
  'open_tab': '1p_browser_open_tab',
  'close_tab': '1p_browser_close_tab',
  'switch_tab': '1p_browser_switch_tab',
  'start_recording': '1p_browser_start_recording',
  'stop_recording': '1p_browser_stop_recording',
  'open_electron': '1p_browser_open_electron',
  'focus_browser': '1p_browser_focus_browser',

  // Terminal tools
  'open_terminal': '1p_terminal_open_terminal',
  'terminal_type': '1p_terminal_terminal_type',
  'view_terminal': '1p_terminal_view_terminal',
  'close_terminal': '1p_terminal_close_terminal',
  'terminal_snapshot': '1p_terminal_terminal_snapshot',
  'terminal_file_write': '1p_terminal_file_write',
  'terminal_file_update': '1p_terminal_file_update',
  'analyze_file_and_folder': '1p_terminal_analyze_file_and_folder',
  'code_feature': '1p_terminal_code_feature',

  // Agent Builder tools
  'create_tool': '1p_agent_builder_create_tool',
  'update_tool': '1p_agent_builder_update_tool',
  'test_tool': '1p_agent_builder_test_tool',
  'create_agent': '1p_agent_builder_create_agent',
  'update_agent': '1p_agent_builder_update_agent',
  'list_agents': '1p_agent_builder_list_agents',
  'get_agent': '1p_agent_builder_get_agent',
  'list_tool_names': '1p_agent_builder_list_tool_names',
  'get_tool_details': '1p_agent_builder_get_tool_details',
  'execute_tool': '1p_agent_builder_execute_tool',
  'clear_evaluation': '1p_agent_builder_clear_evaluation',
  'get_evaluation': '1p_agent_builder_get_evaluation',
  'integrate_with_mcp': '1p_agent_builder_integrate_with_mcp',

  // GitHub tools
  'github_operations': '1p_github_github_operations',
  'github_create_pr_with_media': '1p_github_github_create_pr_with_media',

  // Apple tools
  'create_calendar_event': '1p_apple_create_calendar_event',
  'list_calendars': '1p_apple_list_calendars',
  'delete_calendar_event': '1p_apple_delete_calendar_event',
  'create_reminder': '1p_apple_create_reminder',
  'list_reminders': '1p_apple_list_reminders',
  'search_reminders': '1p_apple_search_reminders',
  'complete_reminder': '1p_apple_complete_reminder',
  'delete_reminder': '1p_apple_delete_reminder',
  'list_reminder_lists': '1p_apple_list_reminder_lists',
  'create_reminder_list': '1p_apple_create_reminder_list',
  'create_note': '1p_apple_create_note',
  'list_notes': '1p_apple_list_notes',
  'read_note': '1p_apple_read_note',
  'search_notes': '1p_apple_search_notes',
  'update_note': '1p_apple_update_note',
  'delete_note': '1p_apple_delete_note',
  'list_note_folders': '1p_apple_list_note_folders',
  'create_contact': '1p_apple_create_contact',
  'get_contacts_database': '1p_apple_get_contacts_database',
  'send_email': '1p_apple_send_email',
  'send_message': '1p_apple_send_message',
  'execute_applescript': '1p_apple_execute_applescript',
  'open_location': '1p_apple_open_location',
  'make_call': '1p_apple_make_call',

  // Google tools
  'google_drive_list': '1p_google_google_drive_list',
  'google_drive_read_file': '1p_google_google_drive_read_file',
  'gmail_list_messages': '1p_google_gmail_list_messages',
  'gmail_send_message': '1p_google_gmail_send_message',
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
