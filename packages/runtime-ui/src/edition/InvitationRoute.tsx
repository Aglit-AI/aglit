import type { ComponentType } from 'react';

// Loads only this page. The website uses this route and must not pull in the whole
// team extension, which needs the app's stores.
const pages = import.meta.glob<ComponentType<{ teamId: string }>>('../../../../ee/packages/team-ui/src/TeamInvitationPage.tsx',
  { eager: true, import: 'TeamInvitationPage' });

/** Opens a team invitation link. Joining a team needs the team edition. */
export default function InvitationRoute({ teamId }: { teamId: string }) {
  const Page = Object.values(pages)[0];
  if (Page) return <Page teamId={teamId} />;
  return <main className="flex min-h-[100dvh] flex-col items-center justify-center gap-3 p-6 text-center">
    <h1 className="text-xl font-semibold">Team features are not included in this build</h1>
    <p>This Aglit server is for one person. Ask whoever invited you for a link to a server with teams.</p>
  </main>;
}
