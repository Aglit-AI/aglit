import fs from 'node:fs';
import path from 'node:path';

const CONFIG_FILES = ['wrangler.toml', 'wrangler.public-api.dev.toml'] as const;
const PROTECTED_NAMESPACE_PATTERNS = [
  'app.aglit.ai/api/*',
  'app.aglit.ai/auth/*',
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

  it.each(CONFIG_FILES)(
    'leaves the frontend OAuth callback on the aglit-app Pages bundle in %s',
    file => {
      const config = fs.readFileSync(path.resolve(__dirname, '../../../', file), 'utf8');

      expect(config).not.toContain('pattern = "app.aglit.ai/oauth/*"');
      expect(config).not.toContain('"/oauth/*"');
    }
  );
});
