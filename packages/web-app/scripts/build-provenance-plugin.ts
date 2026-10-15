import { execFileSync } from 'node:child_process';
import type { Plugin } from 'vite';

/** Public build identity only; never serialize operator configuration or env. */
export function buildProvenancePlugin(entry: 'app' | 'website', root: string): Plugin {
  return {
    name: 'aglit-release-provenance',
    apply: 'build',
    generateBundle() {
      const revision = process.env.AGLIT_DEPLOY_SOURCE_REVISION ||
        execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
      if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error('Invalid release source revision');
      this.emitFile({ type: 'asset', fileName: 'release.json', source: JSON.stringify({ version: 1, entry, revision }) + '\n' });
    },
  };
}
