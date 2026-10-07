/** Plain placeholders only: no evaluation, includes, helpers, or recursive substitution. */
export type EmailTemplateSubstitutions = Record<string, string | number | boolean>;
export const EMAIL_TEMPLATE_MAX_BYTES = 262144;

export function substituteEmailTemplate(
  template: string,
  substitutions: EmailTemplateSubstitutions = {},
  escapeValues = true
): string {
  if (
    typeof template !== 'string' ||
    !template.trim() ||
    new TextEncoder().encode(template).length > EMAIL_TEMPLATE_MAX_BYTES
  )
    throw new Error('Email template must be nonempty and at most 256 KiB.');
  if (
    !substitutions ||
    typeof substitutions !== 'object' ||
    Array.isArray(substitutions) ||
    Object.keys(substitutions).length > 100
  )
    throw new Error('Email substitutions must be an object with at most 100 entries.');
  for (const [key, value] of Object.entries(substitutions)) {
    if (
      !/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key) ||
      !['string', 'number', 'boolean'].includes(typeof value) ||
      (typeof value === 'number' && !Number.isFinite(value)) ||
      String(value).length > 65536
    )
      throw new Error('Invalid email substitution.');
  }
  const result = template.replace(
    /\{\{\s*([A-Za-z_][A-Za-z0-9_.-]*)\s*\}\}/g,
    (_match, key: string) => {
      if (!Object.prototype.hasOwnProperty.call(substitutions, key))
        throw new Error(`Missing email substitution: ${key}`);
      const value = String(substitutions[key]);
      return escapeValues
        ? value
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;')
        : value;
    }
  );
  if (new TextEncoder().encode(result).length > EMAIL_TEMPLATE_MAX_BYTES)
    throw new Error('Rendered email template exceeds 256 KiB.');
  return result;
}
