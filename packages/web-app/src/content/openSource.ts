import { DOMAIN_NAME } from '../config';
import openSourceMarkdown from './openSource.md?raw';
import { SOURCE_REPO_PUBLIC } from './sourceRelease';

/** While the repository is private its links return 404, so only the internal sites show them. */
export const showOpenSource = SOURCE_REPO_PUBLIC ||
  import.meta.env.DEV || ['staging.aglit.ai', 'dev.aglit.ai'].includes(DOMAIN_NAME);

/** Appended to the guide on /docs. Empty while hidden, so it adds no heading or navigation entry. */
export const openSourceGuide = showOpenSource ? `\n\n${openSourceMarkdown}` : '';
