import { getAllToolIds } from '@aglit-ai/types';
import { collectFirstPartyToolIds } from './tool-manifest';

/**
 * Expected first-party tool IDs that should be registered.
 * This is the source of truth for the number of tools available to agents.
 *
 * If you add or remove tools, update this list AND the YAML schemas in
 * packages/types/schema/tool-schemas/ then run `pnpm --filter @aglit-ai/types run build`
 * to regenerate the tool types.
 */
const EXPECTED_TOOL_IDS = [
  // App tools (7)
  'p1_app_calendar',
  'p1_app_call',
  'p1_app_contacts',
  'p1_app_mail',
  'p1_app_notes',
  'p1_app_photos',
  'p1_app_reminders',

  // Browser tools (2)
  'p1_browser', // consolidated browser automation
  'p1_browser_profile', // browser profile management

  // Desktop tools (2)
  'p1_desktop', // consolidated desktop automation
  'p1_desktop_profile', // desktop profile management

  // File tools (1)
  'p1_file', // consolidated file operations

  // Model management (1)
  'p1_model', // consolidated model + provider management

  // System tools (18)
  'p1_approvals', // approval requests
  'p1_agent', // agent management
  'p1_avatar', // avatar control and animation
  'p1_camera', // camera streams
  'p1_chat', // chat + config + public chat
  'p1_custom', // custom tools runner
  'p1_mcp', // MCP server management
  'p1_memory', // memory operations
  'p1_remote', // remote access management
  'p1_system', // core utilities + update
  'p1_system_emulate_voice_input', // emulate voice input
  'p1_system_execute_app_js', // execute app JS
  'p1_system_get_learning_proposals', // learning proposals
  'p1_system_transcribe_speech', // speech-to-text transcription
  'p1_system_view_app_logs', // view app logs
  'p1_task', // task management
  'p1_todo', // todo operations
  'p1_tool', // tool discovery/execution
  // Device tools (3)
  'p1_smart_home', // smart home control
  'p1_tv', // TV provider
  'p1_printers', // printer provider

  // Terminal tools (2)
  'p1_terminal', // terminal operations
  'p1_terminal_profile', // terminal profile management
] as const;

describe('First-party tool schema coverage', () => {
  it('ensures every schema tool id has an implementation', () => {
    const schemaIds = getAllToolIds();
    const implementationIds = collectFirstPartyToolIds();
    const implementationSet = new Set(implementationIds);

    const missingImplementations = schemaIds
      .filter(id => !implementationSet.has(id))
      .sort();

    expect(missingImplementations).toEqual([]);
  });

  it('verifies the schema has exactly 36 first-party tools', () => {
    const schemaIds = getAllToolIds();

    // Filter to only p1_ (first-party) tools
    const firstPartyIds = schemaIds.filter(id => id.startsWith('p1_'));

    expect(firstPartyIds.length).toBe(36);
    expect(firstPartyIds.sort()).toEqual([...EXPECTED_TOOL_IDS].sort());
  });

  it('verifies EXPECTED_TOOL_IDS matches schema exactly', () => {
    const schemaIds = getAllToolIds();
    const schemaSet = new Set(schemaIds);

    // Check no extra tools in EXPECTED list
    const unexpectedInList = EXPECTED_TOOL_IDS.filter(id => !schemaSet.has(id));
    expect(unexpectedInList).toEqual([]);

    // Check no missing tools in EXPECTED list (that are in schema)
    const missingInList = schemaIds
      .filter(id => id.startsWith('p1_'))
      .filter(id => !EXPECTED_TOOL_IDS.includes(id as typeof EXPECTED_TOOL_IDS[number]));
    expect(missingInList).toEqual([]);
  });

  it('documents tools that are implemented but intentionally not in schema', () => {
    const schemaIds = new Set<string>(getAllToolIds());
    const implementationIds = collectFirstPartyToolIds();

    // These are tools that exist in source code but are intentionally NOT exposed
    // because they're either:
    // - Legacy/deprecated (replaced by consolidated tools)
    // - Internal-only (used by remote MCP server, not exposed to agents)
    // - Removed from schema (marked as _REMOVED in YAML)
    const KNOWN_NON_SCHEMA_TOOLS = new Set([
      // Legacy individual message tools - replaced by consolidated Messages tool (which is REMOVED)
      'p1_app_send_message',
      'p1_app_list_messages',

      // Legacy phone tools - replaced by p1_app_call
      'p1_app_phone_list_calls',
      'p1_app_make_call',

      // Legacy individual file tools - replaced by p1_file_session
      'p1_file_annotate',
      'p1_file_view',
      'p1_file_write',
      'p1_file_update',
      'p1_file_delete',
      'p1_file_search',
      'p1_file',

      // Legacy asset tool - replaced by p1_file_session with action: annotate
      'p1_asset_annotate_asset',

      // Legacy individual browser tools - replaced by p1_browser_action/p1_browser_session
      'p1_browser_check_download_progress',
      'p1_browser_close_tab',
      'p1_browser_download_file',
      'p1_browser_execute_javascript',
      'p1_browser_list_browsers',
      'p1_browser_list_tabs',
      'p1_browser_navigate',
      'p1_browser_navigate_with_debugger',
      'p1_browser_navigate_with_network_logs',
      'p1_browser_open_tab',
      'p1_browser_select_file',
      'p1_browser_switch_tab',
      'p1_browser',

      // Legacy individual desktop tools - replaced by p1_desktop_app/p1_desktop_input/p1_desktop_window
      'p1_desktop_click',
      'p1_desktop_close',
      'p1_desktop_drag',
      'p1_desktop_focus_window',
      'p1_desktop_get_cursor_position',
      'p1_desktop_get_displays',
      'p1_desktop',
      'p1_desktop',
      'p1_desktop_move_cursor',
      'p1_desktop_open',
      'p1_desktop',
      'p1_desktop_scroll',
      'p1_desktop_select_menu',
      'p1_desktop_set_bounds',
      'p1_desktop_start_recording',
      'p1_desktop_stop_recording',
      'p1_desktop_type',
      'p1_desktop_view',

      // Legacy individual memory tools - replaced by p1_system_memory
      'p1_system_app_memory',
      'p1_system_website_memory',
      'p1_system_list_app_memories',
      'p1_system_get_app_memories',
      'p1_system_create_app_memory',
      'p1_system_update_app_memory',
      'p1_system_delete_app_memory',
      'p1_system_list_website_memories',
      'p1_system_get_website_memories',
      'p1_system_create_website_memory',
      'p1_system_update_website_memory',
      'p1_system_delete_website_memory',

      // Legacy system tools - replaced by consolidated tools
      'p1_system_list_tools',
      'p1_system_list_tool_names',
      'p1_system_execute_tools',
      'p1_system_get_system_prompt',
      'p1_system',
      'p1_system_speak',
      'p1_system_wait',
      'p1_system_view_live_streams',
      'p1_system_chat_history',
      'p1_system_create_api_key',
      'p1_system_preview_agent',

      // Remote MCP only tools (not exposed to agents)
      'p1_system_start_session',
      'p1_system_copy_user_message',
      'p1_system_copy_assistant_response',
      'p1_system_stop_session',
      'p1_system_tool_approval',

      // Maps tool - marked as REMOVED in schema
      'p1_app_maps',

      // Legacy individual browser tools - not yet consolidated to schema
      'p1_browser_action',
      'p1_browser_view_logs',

      // Legacy individual desktop tools - not yet consolidated to schema
      'p1_desktop_accessibility',
      'p1_desktop_app',
      'p1_desktop_input',
      'p1_desktop_list_open_applications',
      'p1_desktop_menu_structure',
      'p1_desktop_screenshot',

      // Legacy file tools - not yet consolidated to schema
      'p1_file_image_analyze',

      // Legacy model management tools - not yet consolidated to schema
      'p1_model_management_model',
      'p1_model_management_test_registration',

      // Legacy system tools - not yet consolidated to schema
      'p1_system_desktop_session',
      'p1_system_get_chat_config',
      'p1_system_task_webhook',
      'p1_system_update_chat_config',
      'p1_system_update_system',
    ]);

    const unexpectedNonSchemaTools = implementationIds
      .filter(id => !schemaIds.has(id))
      .filter(id => !KNOWN_NON_SCHEMA_TOOLS.has(id))
      .sort();

    if (unexpectedNonSchemaTools.length > 0) {
      console.log('Found unexpected non-schema tools:', unexpectedNonSchemaTools);
      console.log('If these are intentional, add them to KNOWN_NON_SCHEMA_TOOLS');
    }

    expect(unexpectedNonSchemaTools).toEqual([]);
  });
});
