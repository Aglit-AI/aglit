const DEFAULT_TYPES: Record<string, string> = {
  json: 'application/json',
  form: 'application/x-www-form-urlencoded',
  urlencoded: 'application/x-www-form-urlencoded',
  'form-data': 'application/x-www-form-urlencoded',
};

const mime = {
  define: () => undefined,
  getType: (type: string) => {
    if (!type) {
      return 'application/octet-stream';
    }
    if (type.includes('/')) {
      return type;
    }
    return DEFAULT_TYPES[type] ?? 'application/octet-stream';
  },
  getExtension: () => null,
};

export default mime;
