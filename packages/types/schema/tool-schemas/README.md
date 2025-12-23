# Tool Schema Definitions

This directory contains **SOURCE FILES** that define input/output schemas for first-party tools.

## File Organization

Each YAML file defines schemas for tools from a specific provider:

| File | Provider | Description |
|------|----------|-------------|
| `terminal.yaml` | p1_terminal | Terminal session tools |
| `browser.yaml` | p1_browser | Browser automation tools |
| `desktop.yaml` | p1_desktop | Desktop automation tools |
| `file.yaml` | p1_file | File operation tools |
| `system.yaml` | p1_system | System-level tools |
| `app.yaml` | p1_app | macOS app automation tools |

## Action-Based Tool Convention

Tools are consolidated using **action-based discriminated unions**. Instead of many separate tools, we use one tool per domain with an `action` parameter:

```yaml
p1_file_session:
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
| `p1_file_session` | p1_file_view, p1_file_write, etc. | view, write, update, delete, search, annotate |
| `p1_system_core` | p1_system_speak, p1_system_wait, p1_system_finalize_message | speak, wait, finalize |
| `p1_system_tool` | p1_system_execute_tool, p1_system_list_tools, etc. | execute, list, list_names, approval |
| `p1_system_agent` | p1_system_create_agent, p1_system_list_agents, etc. | create, list, get, update, delete, preview |
| `p1_browser_session` | (browser tools) | open, navigate, click, type, etc. |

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
const schema = getToolSchema('p1_terminal_session');
console.log(schema.displayName);  // "Open Terminal"
console.log(schema.inputSchema);  // { type: 'object', properties: {...} }
console.log(schema.outputSchema); // { type: 'object', properties: {...} }
```
