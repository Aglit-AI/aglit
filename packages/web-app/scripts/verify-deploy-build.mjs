import { statSync } from 'node:fs';

// Check both Pages projects before the first upload can change either site.
for (const entry of ['../dist/index.html', '../dist-app/index.html']) {
  const file = new URL(entry, import.meta.url);
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Missing built page at ${file.pathname}. Run pnpm run build first.`);
  }
}
