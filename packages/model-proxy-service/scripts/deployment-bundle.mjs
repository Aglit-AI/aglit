import { cpSync, existsSync } from 'node:fs';
import { join } from 'node:path';

// The server now imports sibling runtime modules. Shipping just server.js
// produces a release that cannot boot, even when the local build succeeds.
export function copyModelProxyRuntime(source, destination) {
  for (const file of ['server.js', 'glm-fallback.js']) {
    if (!existsSync(join(source, file))) throw new Error(`Missing built runtime module: ${file}`);
  }
  cpSync(source, destination, { recursive: true });
}
