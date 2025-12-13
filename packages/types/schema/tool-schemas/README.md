# Tool Schema Definitions

This directory contains **SOURCE FILES** that define input/output schemas for first-party tools.

## File Organization

Each YAML file defines schemas for tools from a specific provider:

| File | Provider | Description |
|------|----------|-------------|
| `terminal.yaml` | p1_terminal | Terminal session tools |
| `browser.yaml` | p1_browser | Browser automation tools |
| `browser-debugger.yaml` | p1_browser-debugger | Chrome DevTools Protocol tools |
| `code-debugger.yaml` | p1_code-debugger | Node.js V8 Inspector tools |
| `desktop.yaml` | p1_desktop | Desktop automation tools |
| `file.yaml` | p1_file | File operation tools |
| `system.yaml` | p1_system | System-level tools |
| `app.yaml` | p1_app | macOS app automation tools |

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
const schema = getToolSchema('p1_terminal_open_terminal');
console.log(schema.displayName);  // "Open Terminal"
console.log(schema.inputSchema);  // { type: 'object', properties: {...} }
console.log(schema.outputSchema); // { type: 'object', properties: {...} }
```
