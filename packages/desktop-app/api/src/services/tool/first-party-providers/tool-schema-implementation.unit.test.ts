import { getAllToolIds, getToolActionInputSchema, getToolSchema } from '@aglit-ai/types';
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
  // Browser tools (1)
  'p1_browser', // consolidated browser automation

  // Desktop tools (1)
  'p1_desktop', // consolidated desktop automation

  // Draw tools (1)
  'p1_draw', // draw and whiteboard operations

  // File tools (1)
  'p1_file', // consolidated file operations
  'p1_pdf', // inspect, coordinate-match, and fill local PDF forms

  // Model management (1)
  'p1_model', // consolidated model + provider management

  // System tools
  'p1_workspaces', // package resources and publishing operations
  'p1_approvals', // approval requests
  'p1_agent', // agent management
  'p1_camera', // camera streams
  'p1_chat', // chat + config + public chat
  'p1_code', // launch Claude/Codex/Gemini coding CLIs
  'p1_custom', // custom tools runner
  'p1_device', // device control (smart home/tv/printers)
  'p1_android', // physical Android device control and streams
  'p1_iphone', // physical iPhone device control and streams
  'p1_livestream', // live stream listing, labeling, creation, and expansion
  'p1_mcp', // MCP server management
  'p1_memory', // memory operations
  'p1_passwords', // managed login credentials for expected sign-in pages
  'p1_photos', // native Photos library actions
  'p1_profile', // profile management (browser/terminal/desktop)
  'p1_remote', // remote access management
  'p1_system', // core utilities + update
  'p1_task', // local task management
  'p1_employee', // roster and employee delegation
  'p1_todo', // todo operations
  'p1_tool', // tool discovery/execution
  // Terminal tools (1)
  'p1_terminal', // terminal operations
] as const;

describe('First-party tool schema coverage', () => {
  const isConsolidatedBrowserActionImplementation = (id: string): boolean =>
    id.startsWith('p1_browser_') && id !== 'p1_browser';

  it('ensures every schema tool id has an implementation', () => {
    const schemaIds = getAllToolIds();
    const implementationIds = collectFirstPartyToolIds();
    const implementationSet = new Set(implementationIds);

    const missingImplementations = schemaIds.filter(id => !implementationSet.has(id)).sort();

    expect(missingImplementations).toEqual([]);
  });

  it('verifies the schema has the expected first-party tools', () => {
    const schemaIds = getAllToolIds();

    // Filter to only p1_ (first-party) tools
    const firstPartyIds = schemaIds.filter(id => id.startsWith('p1_'));

    expect(firstPartyIds.length).toBe(EXPECTED_TOOL_IDS.length);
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
      .filter(id => !EXPECTED_TOOL_IDS.includes(id as (typeof EXPECTED_TOOL_IDS)[number]));
    expect(missingInList).toEqual([]);
  });

  it('keeps the p1_chat input boundary uniformly snake_case', () => {
    const inputSchema = getToolSchema('p1_chat')?.inputSchema as
      | { properties?: Record<string, unknown> }
      | undefined;
    const inputProperties = Object.keys(inputSchema?.properties ?? {});
    const camelCaseProperties = inputProperties.filter(property => /[A-Z]/.test(property));

    expect(camelCaseProperties).toEqual([]);
  });

  it('keeps request_clarification on the raw text reply contract', () => {
    const inputSchema = getToolActionInputSchema('p1_system', 'request_clarification');
    const properties = inputSchema?.properties ?? {};

    expect(properties.actions).toBeUndefined();
    expect(inputSchema?.additionalProperties).toBe(false);
    expect(properties.summary?.description).toContain('raw text');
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
      // Legacy individual file tools - replaced by p1_file_session
      'p1_file_view',
      'p1_file_write',
      'p1_file_update',
      'p1_file_delete',
      'p1_file_revert',
      'p1_file_search',
      'p1_file',

      // Legacy asset annotation tool retained only for old execution compatibility.
      'p1_asset_annotate_asset',

      // Legacy individual desktop tools - replaced by p1_desktop_app/p1_desktop_input/p1_desktop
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
      'p1_system',
      'p1_system_speak',
      'p1_system_wait',
      'p1_system_chat_history',
      'p1_system_create_api_key',
      'p1_system_preview_agent',

      // Remote MCP only tools (not exposed to agents)
      'p1_system_start_session',
      'p1_system_copy_user_message',
      'p1_system_copy_assistant_response',
      'p1_system_stop_session',
      'p1_system_tool_approval',

      // Removed legacy office tools
      'p1_slides',
      'p1_spreadsheets',
      'p1_plot',

      // Legacy device tools - replaced by p1_device
      'p1_smart_home',
      'p1_tv',
      'p1_printers',

      // Legacy individual browser tools - not yet consolidated to schema
      'p1_browser_action',
      'p1_browser_click',
      'p1_browser_query_dom',
      'p1_browser_scroll',
      'p1_browser_type_text',
      'p1_browser_update_script',
      'p1_browser_view',
      'p1_browser_view_logs',

      // Legacy individual desktop tools - not yet consolidated to schema
      'p1_desktop_accessibility',
      'p1_desktop_app',
      'p1_desktop_input',
      'p1_desktop_key',
      'p1_desktop_menu_structure',
      // Legacy file tools - not yet consolidated to schema
      'p1_file_image_analyze',
      'p1_file_session_write',
      // Legacy model management tools - not yet consolidated to schema
      'p1_model_management_model',
      'p1_model_management_test_registration',

      // Legacy system tools - not yet consolidated to schema
      'p1_system_desktop_session',
      'p1_system_get_chat_config',
      'p1_system_task_webhook',
      'p1_system_update_chat_config',
      'p1_system_update_system',

      // Legacy debug tools - replaced by p1_system actions
      'p1_system_execute_app_js',
      'p1_system_view_app_logs',
      'p1_system_emulate_voice_input',
    ]);

    const unexpectedNonSchemaTools = implementationIds
      .filter(id => !schemaIds.has(id))
      // Browser is now consolidated under p1_browser actions; individual p1_browser_* ids
      // are implementation details and should not be treated as standalone tools.
      .filter(id => !isConsolidatedBrowserActionImplementation(id))
      .filter(id => !KNOWN_NON_SCHEMA_TOOLS.has(id))
      .sort();

    if (unexpectedNonSchemaTools.length > 0) {
      console.log('Found unexpected non-schema tools:', unexpectedNonSchemaTools);
      console.log('If these are intentional, add them to KNOWN_NON_SCHEMA_TOOLS');
    }

    expect(unexpectedNonSchemaTools).toEqual([]);
  });

  it('keeps lookup-style memory, custom-tool, and skill reads auto-executable', () => {
    expect(getToolSchema('p1_memory')?.isReadOnly).toBe(true);
    expect(getToolSchema('p1_tool')?.isReadOnly).toEqual([
      'list',
      'get',
      'list_versions',
      'get_metadata',
    ]);
    expect(getToolSchema('p1_agent')?.isReadOnly).toEqual([
      'get',
      'list',
      'list_versions',
      'get_version',
      'get_skills',
    ]);
  });
});
