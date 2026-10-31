export const flattenStructuredData = (value: unknown, prefix: string): string[] => {
  const lines: string[] = [];

  const append = (linePrefix: string, primitive: unknown) => {
    if (primitive === undefined) {
      lines.push(`${linePrefix}: undefined`);
    } else if (primitive === null) {
      lines.push(`${linePrefix}: null`);
    } else if (primitive instanceof Date) {
      lines.push(`${linePrefix}: ${primitive.toISOString()}`);
    } else if (typeof primitive === 'object') {
      lines.push(`${linePrefix}: ${JSON.stringify(primitive, null, 2)}`);
    } else {
      lines.push(`${linePrefix}: ${String(primitive)}`);
    }
  };

  const walk = (current: unknown, currentPrefix: string) => {
    if (current === null || current === undefined) {
      append(currentPrefix, current);
      return;
    }

    if (Array.isArray(current)) {
      if (current.length === 0) {
        append(currentPrefix, '[]');
        return;
      }
      current.forEach((item, index) => {
        const nextPrefix = `${currentPrefix}[${index}]`;
        if (typeof item === 'object' && item !== null) {
          walk(item, nextPrefix);
        } else {
          append(nextPrefix, item);
        }
      });
      return;
    }

    if (current instanceof Date) {
      append(currentPrefix, current.toISOString());
      return;
    }

    if (typeof current === 'object') {
      const entries = Object.entries(current as Record<string, unknown>);
      if (entries.length === 0) {
        append(currentPrefix, '{}');
        return;
      }
      entries.forEach(([key, nested]) => {
        const nextPrefix = currentPrefix ? `${currentPrefix}.${key}` : key;
        if (typeof nested === 'object' && nested !== null && !(nested instanceof Date)) {
          walk(nested, nextPrefix);
        } else {
          append(nextPrefix, nested);
        }
      });
      return;
    }

    append(currentPrefix, current);
  };

  walk(value, prefix);
  return lines;
};

export default flattenStructuredData;
