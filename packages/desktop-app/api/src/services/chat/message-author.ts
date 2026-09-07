import { DEFAULT_REVIEWER, reviewerAuthor } from '../task/workspace-reviewers';

/** Presentation metadata only; never an authentication or routing credential. */
export const COMPLETION_REVIEWER_AUTHOR = reviewerAuthor(DEFAULT_REVIEWER);
