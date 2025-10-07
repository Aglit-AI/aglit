const base = import.meta.env.BASE_URL ?? '/';

export function getAssetPath(fileName: string): string {
  if (!fileName) {
    return base;
  }

  // Avoid duplicate slashes when BASE_URL already ends with '/'
  if (base.endsWith('/')) {
    return `${base}${fileName}`;
  }

  return `${base}/${fileName}`;
}
