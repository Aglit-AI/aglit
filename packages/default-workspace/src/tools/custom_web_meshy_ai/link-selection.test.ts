import { __internal_isTexturedModelUrl, __internal_pickLinkByFormat } from './main.ts';

describe('Meshy link selection', () => {
  test('detects textured model urls', () => {
    expect(__internal_isTexturedModelUrl('https://x/tasks/1/output/textured.glb')).toBe(true);
    expect(__internal_isTexturedModelUrl('https://x/tasks/1/output/model.glb')).toBe(false);
  });

  test('requires textured output when configured', () => {
    const links = [
      { url: 'https://cdn.meshy.ai/tasks/abc/output/model.glb' },
      { url: 'https://cdn.meshy.ai/tasks/abc/output/model.fbx' },
    ];
    const picked = __internal_pickLinkByFormat(links, 'glb', { requireTextured: true });
    expect(picked).toBeNull();
  });

  test('prefers textured output for image-like flows', () => {
    const links = [
      { url: 'https://cdn.meshy.ai/tasks/abc/output/model.glb' },
      { url: 'https://cdn.meshy.ai/tasks/abc/output/textured.glb' },
    ];
    const picked = __internal_pickLinkByFormat(links, 'glb', { preferTextured: true });
    expect(picked?.url).toContain('/output/textured');
  });

  test('does not enforce textured filtering for stl', () => {
    const links = [{ url: 'https://cdn.meshy.ai/tasks/abc/output/model.stl' }];
    const picked = __internal_pickLinkByFormat(links, 'stl', { requireTextured: true });
    expect(picked?.url).toContain('.stl');
  });
});
