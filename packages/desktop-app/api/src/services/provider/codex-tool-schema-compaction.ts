/**
 * Shrinks the model-facing copy of the Aglit dynamic tool catalogue. Codex resends the
 * catalogue on every request, so redundant schema text is paid for on every tool call.
 * Only the copy shown to the model changes: the owning executor still validates each
 * call against the exact canonical action schema.
 */
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Schema = { [key: string]: Json };
type ToolDefinition = { type: string; name: string; description: string; inputSchema: unknown };
type Namespace = { type: string; name: string; description: string; tools: ToolDefinition[] };

// UI-only annotations; the model never needs them.
const PRESENTATION_KEYS = new Set(['x_aglit_ai_action_presentation']);
const SHARED_PARAMETER_PREFIX = 'x_aglit_ai_';
const SHARED_PARAMETER_NOTE = 'See the aglit namespace notes.';

const isSchema = (value: unknown): value is Schema =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const humanized = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');

/** A string `anyOf` whose branches are only const/enum values becomes one enum. */
function mergeStringBranches(node: Schema): Schema {
  const branches = node.anyOf;
  if (!Array.isArray(branches) || branches.length < 2 || node.type !== 'string') return node;
  if (!branches.every(branch => isSchema(branch) && (branch.type ?? 'string') === 'string' &&
      Object.keys(branch).every(key => ['type', 'const', 'enum', 'description'].includes(key)) &&
      ('const' in branch || Array.isArray(branch.enum)))) return node;
  const values: Json[] = [];
  const notes: string[] = [];
  for (const branch of branches as Schema[]) {
    const own = 'const' in branch ? [branch.const] : branch.enum as Json[];
    values.push(...own);
    if (typeof branch.description === 'string' && branch.description.trim())
      notes.push(`${own.join('/')}: ${branch.description.trim()}`);
  }
  const { anyOf: _anyOf, ...rest } = node;
  const description = [typeof rest.description === 'string' ? rest.description : '', ...notes]
    .filter(Boolean).join('\n');
  return { ...rest, enum: [...new Set(values)], ...(description ? { description } : {}) };
}

function compactNode(value: Json, parentKey?: string): Json {
  if (Array.isArray(value)) return value.map(item => compactNode(item));
  if (!isSchema(value)) return value;
  const out: Schema = {};
  for (const [key, child] of Object.entries(value)) {
    if (parentKey !== 'properties' && PRESENTATION_KEYS.has(key)) continue;
    out[key] = compactNode(child, key);
  }
  if (parentKey === 'properties') {
    // Drop placeholder descriptions such as "ID." on property `id`.
    for (const [name, property] of Object.entries(out)) {
      if (isSchema(property) && typeof property.description === 'string' &&
          humanized(property.description) === humanized(name)) {
        const { description: _description, ...rest } = property;
        out[name] = rest;
      }
    }
    return out;
  }
  return mergeStringBranches(out);
}

/** Moves identical shared-parameter descriptions into the namespace description. */
export function compactCodexToolCatalogue<T extends Namespace>(namespace: T): T {
  const tools = namespace.tools.map(tool => ({ ...tool, inputSchema: compactNode(tool.inputSchema as Json) }));
  const shared = new Map<string, { description: string; count: number }>();
  for (const tool of tools) {
    const properties = isSchema(tool.inputSchema) && isSchema(tool.inputSchema.properties)
      ? tool.inputSchema.properties : {};
    for (const [name, property] of Object.entries(properties)) {
      if (!name.startsWith(SHARED_PARAMETER_PREFIX) || !isSchema(property) ||
          typeof property.description !== 'string') continue;
      const entry = shared.get(name);
      if (!entry) shared.set(name, { description: property.description, count: 1 });
      else if (entry.description === property.description) entry.count += 1;
    }
  }
  const hoisted = [...shared].filter(([, entry]) => entry.count > 1);
  if (!hoisted.length) return { ...namespace, tools } as T;
  const hoistedNames = new Map(hoisted.map(([name, entry]) => [name, entry.description]));
  for (const tool of tools) {
    const properties = isSchema(tool.inputSchema) && isSchema(tool.inputSchema.properties)
      ? tool.inputSchema.properties : undefined;
    if (!properties) continue;
    for (const [name, property] of Object.entries(properties)) {
      if (isSchema(property) && hoistedNames.get(name) === property.description)
        properties[name] = { ...property, description: SHARED_PARAMETER_NOTE };
    }
  }
  const notes = hoisted.map(([name, entry]) => `- ${name}: ${entry.description}`).join('\n');
  return { ...namespace, tools,
    description: `${namespace.description}\n\nParameters shared by these tools:\n${notes}` } as T;
}
