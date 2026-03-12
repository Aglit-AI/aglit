import { runMinimalNewsWebAction } from '../../../shared/minimal-news-web';
import { runTool, sleep, unwrapToolResult } from '../../../../shared-runtime/web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  return await runMinimalNewsWebAction(
    context,
    { runTool, sleep, unwrapToolResult },
    {
      appId: 'bbc',
      baseUrl: 'https://www.bbc.com',
      newsUrl: 'https://www.bbc.com/news',
      headlineLimit: 10,
      headlineSelectors: [
        'main article h1 a[href]',
        'main article h2 a[href]',
        'main article h3 a[href]',
        'main h2 a[href]',
        'main h3 a[href]',
        'article a[href]',
      ],
    }
  );
};
