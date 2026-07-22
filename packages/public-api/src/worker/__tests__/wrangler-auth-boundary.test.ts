import fs from 'node:fs';
import path from 'node:path';

const CONFIG_FILES = ['wrangler.toml', 'wrangler.public-api.dev.toml'] as const;
const PROTECTED_NAMESPACE_PATTERNS = [
  'app.aglit.ai/api/*',
  'app.aglit.ai/auth/*',
  'app.aglit.ai/oauth/*',
  'app.aglit.ai/users/*',
  'app.aglit.ai/me/*',
  'app.aglit.ai/companies/*',
  'app.aglit.ai/session/*',
] as const;

describe('Public API Cloudflare auth boundary', () => {
  it.each(CONFIG_FILES)(
    'routes every protected namespace through the parent worker in %s',
    file => {
      const config = fs.readFileSync(path.resolve(__dirname, '../../../', file), 'utf8');

      for (const pattern of PROTECTED_NAMESPACE_PATTERNS) {
        expect(config).toContain(`pattern = "${pattern}"`);
      }
    }
  );
});
