import { getRecommendedSkillsForSources } from './agent-skills-recommendation-service';

describe('agent-skills-recommendation-service', () => {
  it('matches individual action names and returns action-scoped recommendation', () => {
    const results = getRecommendedSkillsForSources(
      [
        {
          name: 'Meshy Workflow',
          description: '3d model generation',
          actions: [
            {
              id: 'a1',
              name: 'create_3d_from_image',
              description: 'Upload source image and generate model',
              content: 'navigate, select_file, click generate',
            },
          ],
        },
      ],
      'create_3d_from_image',
      5
    );

    expect(results.length).toBeGreaterThan(0);
    expect(results[0]?.title).toContain('Meshy Workflow');
    expect(results[0]?.title).toContain('create_3d_from_image');
  });

  it('uses action content keywords for matching', () => {
    const results = getRecommendedSkillsForSources(
      [
        {
          name: 'ChatGPT Edit Recipe',
          actions: [
            {
              name: 'edit_image',
              content: 'download png and run p1_file view on output path',
            },
          ],
        },
      ],
      'download png',
      5
    );

    expect(results.length).toBeGreaterThan(0);
    expect(results[0]?.title.toLowerCase()).toContain('edit_image');
  });

  it('keeps 3d tokens so "create a 3d image of this image" surfaces both recipes', () => {
    const results = getRecommendedSkillsForSources(
      [
        {
          name: 'ChatGPT Image Cleanup',
          actions: [
            {
              name: 'edit image for 3d',
              content: 'remove background and export transparent png',
            },
          ],
        },
        {
          name: 'Meshy Image To 3D',
          actions: [
            {
              name: 'create 3d model from image',
              content: 'upload png then press generate',
            },
          ],
        },
      ],
      'create a 3d image of this image',
      5
    );

    const titles = results.map(result => result.title.toLowerCase());
    expect(titles.some(title => title.includes('chatgpt'))).toBe(true);
    expect(titles.some(title => title.includes('meshy'))).toBe(true);
  });

  it('keeps multi-line workflow steps for action recommendations', () => {
    const results = getRecommendedSkillsForSources(
      [
        {
          name: 'Meshy Workflow',
          website: 'meshy.ai',
          actions: [
            {
              name: 'create_3d_from_image',
              tags: ['meshy', '3d', 'glb'],
              content: [
                '1. Open https://www.meshy.ai/workspace',
                '2. Upload cleaned PNG',
                '3. Click Generate',
                '4. Wait and download GLB',
                '5. Call p1_file view on model path',
              ].join('\n'),
            },
          ],
        },
      ],
      'create a 3d image of this image',
      5
    );

    expect(results.length).toBeGreaterThan(0);
    expect(results[0]?.description).toContain('1. Open https://www.meshy.ai/workspace');
    expect(results[0]?.description).toContain('\n');
    expect(results[0]?.description.toLowerCase()).toContain('action tags');
  });
});
