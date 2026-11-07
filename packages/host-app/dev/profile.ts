import fs from 'node:fs';
import path from 'node:path';

/** Persistent per-checkout development data. Never borrow another checkout's
 * native owner or the installed customer's profile. */
export function hostDevelopmentRoot(): string {
  // A packaged Windows parent can virtualize AppData while native filesystem
  // queries report its physical LocalCache path. Own development data beside
  // the generated entry, outside both roaming-data namespaces.
  return path.join(fs.realpathSync.native(__dirname), 'profiles-current');
}
