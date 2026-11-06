import type { ReactNode } from 'react';
/** The existing transcript on one flat paper surface, without extra labels or cards. */
export function StorybookDialogue({ active, children }: { active: boolean; name?: string; children: ReactNode }) {
  return <div className={active ? 'storybook-dialogue' : 'contents'}>{children}</div>;
}
