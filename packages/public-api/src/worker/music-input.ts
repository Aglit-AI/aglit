import contract from './music-contract.generated.json';
// These contracts deliberately use only this JSON Schema subset. Fail closed if
// the source starts using another keyword rather than silently ignoring it.
export function validMusicInput(schema: any, value: unknown): boolean {
  const supported = new Set(['type','oneOf','discriminator','properties','required','additionalProperties','const','minLength','maxLength','minimum','maximum','exclusiveMinimum','description','enum','items','minItems','maxItems','pattern']);
  if (Object.keys(schema).some(k => !supported.has(k))) return false;
  if (schema.oneOf) return schema.oneOf.filter((s: any) => validMusicInput(s, value)).length === 1;
  if (schema.enum && !schema.enum.includes(value)) return false;
  if (schema.type === 'array') return Array.isArray(value) && value.length >= (schema.minItems??0) && value.length <= (schema.maxItems??Infinity) && value.every(v=>validMusicInput(schema.items,v));
  if (schema.pattern && (typeof value !== 'string' || !new RegExp(schema.pattern).test(value))) return false;
  if ('const' in schema && value !== schema.const) return false;
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const v = value as Record<string, unknown>;
    if ((schema.required || []).some((k: string) => !(k in v))) return false;
    if (schema.additionalProperties === false && Object.keys(v).some(k => !(k in (schema.properties || {})))) return false;
    return Object.entries(schema.properties || {}).every(([k, s]) => !(k in v) || validMusicInput(s, v[k]));
  }
  if (schema.type === 'string') return typeof value === 'string' && value.length >= (schema.minLength ?? 0) && value.length <= (schema.maxLength ?? Infinity);
  if (schema.type === 'integer' || schema.type === 'number') return typeof value === 'number' && Number.isFinite(value) && (schema.type !== 'integer' || Number.isInteger(value)) && value >= (schema.minimum ?? -Infinity) && value <= (schema.maximum ?? Infinity) && (schema.exclusiveMinimum === undefined || value > schema.exclusiveMinimum);
  return false;
}
export function parseMusicInput(value: unknown, worker: boolean): Record<string, any> | null {
  if (!validMusicInput(worker ? contract.MusicWorkerRequest : contract.MusicRequest, value)) return null;
  const v = value as Record<string, any>;
  if (v.action === 'replace_lyrics' && (v.end_seconds <= v.start_seconds || v.end_seconds - v.start_seconds > 12)) return null;
  return v;
}
