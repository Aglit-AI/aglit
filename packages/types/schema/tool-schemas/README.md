# Tool Schema Definitions

This directory contains **SOURCE FILES** that define input/output schemas for first-party tools.

## File Organization

Each tool now lives in its own folder:
- Entry schema: `<tool-folder>/p1_<tool-folder>.yaml`
- Action schemas: `<tool-folder>/<action>.yaml`

| File | Tool ID | Description |
|------|---------|-------------|
| `terminal/p1_terminal.yaml` | p1_terminal | Terminal session tools |
| `browser/p1_browser.yaml` | p1_browser | Browser automation tools |
| `desktop/p1_desktop.yaml` | p1_desktop | Desktop automation tools |
| `file/p1_file.yaml` | p1_file | File operation tools |
| `photos/p1_photos.yaml` | p1_photos | Native Photos library actions |
| `system/p1_system.yaml` | p1_system | Core system actions |
| `office/p1_office.yaml` | p1_office | Office content + app actions + transcription |
| `music/p1_music.yaml` | p1_music | Music create/edit jobs with background auto-install |
| `video/p1_video.yaml` | p1_video | Local video generation with optional start image |

## Action-Based Tool Convention

Tools are consolidated using **action-based discriminated unions**. Instead of many separate tools, we use one tool per domain with an `action` parameter:

```yaml
p1_file:
  inputSchema:
    type: object
    oneOf:
      - properties:
          action: { const: view }
          file_path: { type: string }
      - properties:
          action: { const: write }
          file_path: { type: string }
          content: { type: string }
    discriminator:
      propertyName: action
  outputSchema:
    type: object
    oneOf:
      - properties:
          success: { type: boolean }
          content: { type: string }
      - properties:
          success: { type: boolean }
```

### Key Conventions

1. **Input uses `action`** - discriminator on input schema
2. **Outputs include `success: boolean`** - consistent success indicator
3. **Use `oneOf` with `discriminator`** - enables TypeScript type narrowing on input

### Consolidated Tool Domains

| Consolidated Tool | Replaces | Actions |
|------------------|----------|---------|
| `p1_file` | p1_file_view, p1_file_write, etc. | view, write, update, delete, search, annotate |
| `p1_system` | p1_system_speak, p1_system_wait | speak, wait, respond_to_user |
| `p1_tool` | p1_system_execute_tool and other legacy tool-management wrappers | execute, list, list_names, approval |
| `p1_agent` | p1_system_create_agent, p1_system_list_agents, etc. | create, list, get, update, delete, preview |
| `p1_browser` | browser tools | navigate, execute_javascript, list_tabs, open_tab, etc. |

### Removed Tools

Legacy tools are prefixed with `_` and suffixed with `_REMOVED`:

```yaml
_p1_file_view_REMOVED:  # Consolidated into p1_file_session action: view
```

These are kept in the schema for reference but are not generated into TypeScript types.

## Schema Structure

Each tool entry follows this structure:

```yaml
p1_provider_tool_name:
  displayName: Human Readable Name
  x_aglit_ai_autoexecute:
    - list
    - get
  inputSchema:
    type: object
    properties:
      param1:
        type: string
        description: Parameter description
    required: [param1]
  outputSchema:
    type: object
    properties:
      result:
        type: string
        description: Result description
    required: [result]
```

### Tool Metadata Extensions

`x_aglit_ai_autoexecute` defines which actions can run without manual approval.
Use `true` to auto-execute all actions, or provide a string list of action names.
Defaults to requiring approval when omitted.

`x_aglit_ai_action_os` limits specific action enum entries to a list of supported OS
values (e.g., darwin, win32, linux). Actions not matching the current OS are
omitted from schemas returned by list-tools.

`x_aglit_ai_action_presentation` provides per-app, per-action UI presentation overrides
with optional OS splits. Use this to set action-specific display names, action labels,
resolved tool IDs, app IDs, and app icon hints that downstream clients can render in
tool pills and timelines.

## Generated Files

These source files are used to generate:

- `packages/types/src/generated/tool-schemas.ts` - TypeScript types and schema map

## Regenerating Types

After editing any YAML file, run:

```bash
node scripts/sync-tool-interface.js
```

Or rebuild the types package:

```bash
pnpm --filter @aglit-ai/types run build
```

## Usage

The generated `tool-schemas.ts` exports:

```typescript
import {
  getToolSchema,           // Get schema by tool ID
  getToolSchemasByProvider, // Get all schemas for a provider
  TOOL_SCHEMAS,            // Full schema map
  TOOL_IDS_WITH_SCHEMAS,   // List of tool IDs
  PROVIDERS_WITH_SCHEMAS   // List of providers
} from '@aglit-ai/types';

// Example
const schema = getToolSchema('p1_terminal');
console.log(schema.displayName);  // "Open Terminal"
console.log(schema.inputSchema);  // { type: 'object', properties: {...} }
console.log(schema.outputSchema); // { type: 'object', properties: {...} }
```
