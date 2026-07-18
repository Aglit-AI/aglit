import { describe, expect, it, jest } from '@jest/globals';
import { renderToStaticMarkup } from 'react-dom/server.node';

import { FileUpdateResponse } from './index';

jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({ t: (key: string) => key }),
}));

jest.mock('@/components/shared/SecureMedia', () => ({
  resolveSessionAssetSrc: () => null,
  SecureImage: () => null,
}));

jest.mock('./Model3DPreview', () => ({
  Model3DPreview: () => null,
}));

describe('FileUpdateResponse', () => {
  it('uses the shared semantic diff surface for raw patch detail output', () => {
    const patch = [
      '*** Begin Patch',
      '*** Update File: /Users/admin/Projects/aglit-ai/packages/desktop-app/src/example.tsx',
      '@@',
      ' const unchanged = true;',
      '-const oldValue = "old";\u200b',
      '+const newValue = "new";\u0007',
      '*** End Patch',
    ].join('\n');

    const markup = renderToStaticMarkup(
      <FileUpdateResponse
        args={{ action: 'patch', patch }}
        result={{ success: true, linesModified: 2 }}
      />
    );

    expect(markup).toContain('.../desktop-app/src/example.tsx');
    expect(markup).not.toMatch(/Begin Patch|End Patch|Update File:/iu);
    expect(markup).toContain('bg-card/60');
    expect(markup).toContain('bg-card/70');
    expect(markup).toContain('bg-rose-100/95');
    expect(markup).toContain('bg-emerald-100/95');
    expect(markup).toContain('text-slate-950');
    expect(markup).not.toContain('text-sky-700');
    expect(markup).not.toContain('border-slate-800');
  });
});
