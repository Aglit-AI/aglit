type Data = Record<string, unknown>;
const record = (value: unknown): Data | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Data : null;

function readSchema(value: unknown, depth = 0): Data | null {
  if (depth > 8 || value == null) return null;
  if (typeof value === 'string') {
    const payload = value.trim().replace(/^Callable schema for [^\n]+:\s*/u, '')
      .replace(/\s*\[Tool Execution ID: [^\]]+\]\s*$/u, '');
    try { return readSchema(JSON.parse(payload), depth + 1); } catch { return null; }
  }
  if (Array.isArray(value)) {
    for (const item of value) { const found = readSchema(item, depth + 1); if (found) return found; }
    return null;
  }
  const data = record(value);
  if (!data) return null;
  if (record(data.inputSchema)) return data;
  for (const key of ['structuredContent', 'result', 'content', 'text']) {
    const found = readSchema(data[key], depth + 1);
    if (found) return found;
  }
  return null;
}

/** Schema inspection is documentation, not a wall of serialized JSON. */
export function ToolSchemaPreview({ result }: { result: unknown }) {
  const data = readSchema(result);
  const schema = record(data?.inputSchema);
  if (!schema) return <p className="text-[10px] tool-preview-secondary">Schema details unavailable.</p>;
  const variants = Array.isArray(schema.oneOf) ? schema.oneOf.map(record).filter(Boolean) : [];
  const required = new Set<string>();
  const properties: Data = { ...record(schema.properties) };
  for (const variant of [schema, ...variants]) {
    if (!variant) continue;
    if (Array.isArray(variant.required)) for (const name of variant.required) {
      if (typeof name === 'string' && (variant === schema || variants.every(item =>
        Array.isArray(item?.required) && item.required.includes(name)))) required.add(name);
    }
    Object.assign(properties, record(variant.properties));
  }
  const fields = Object.entries(properties)
    .filter(([name]) => !name.startsWith('x_aglit_ai_'))
    .sort(([a], [b]) => Number(required.has(b)) - Number(required.has(a)));
  return <section aria-label="Tool schema" className="min-w-0 text-[10px] leading-[14px]">
    <p className="mb-2 tool-preview-secondary">{fields.length} inputs · {fields.filter(([name]) => required.has(name)).length} required
      {variants.length > 1 ? ` · ${variants.length} input variants` : ''}</p>
    <dl className="max-h-36 divide-y tool-preview-divide overflow-y-auto">
      {fields.slice(0, 8).map(([name, value]) => {
        const field = record(value);
        const description = typeof field?.description === 'string' ? field.description : '';
        const type = Array.isArray(field?.type) ? field.type.join(' / ') : typeof field?.type === 'string' ? field.type : 'value';
        return <div key={name} className="py-1.5 first:pt-0">
          <dt className="flex flex-wrap gap-x-2"><span className="break-all font-mono tool-preview-text">{name}</span>
            <span className="tool-preview-secondary">{type}{required.has(name) ? ' · required' : ' · optional'}</span></dt>
          {description ? <dd className="mt-0.5 break-words tool-preview-secondary">{description.length > 180 ? description.slice(0, 180) + '…' : description}</dd> : null}
        </div>;
      })}
    </dl>
    <p className="mt-2 tool-preview-secondary">{fields.length > 8 ? `${fields.length - 8} more inputs. ` : ''}Full schema in Response.</p>
  </section>;
}
