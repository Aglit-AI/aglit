// Exercise current template source without overwriting shared compiled type artifacts.
const esbuild = require('esbuild');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-invitation-consent-'));
(async () => {
  try {
    await esbuild.build({
      entryPoints: [path.join(root, 'packages/public-api/src/worker/team-invitation-consent.test.ts')],
      outfile: path.join(output, 'test.cjs'), bundle: true, platform: 'node', format: 'cjs',
      alias: { '@aglit-ai/types/task-email-template': path.join(root, 'packages/types/src/task-email-template.ts') },
    });
    execFileSync(process.execPath, ['--test', path.join(output, 'test.cjs')], { stdio: 'inherit' });
    const team = { teamId: 'example', managerName: 'Manager', managerEmail: 'manager@example.com', managerMailboxEmail: 'mailbox@example.com', teamName: 'Example' };
    await esbuild.build({
      entryPoints: [path.join(root, 'packages/desktop-app/api/src/services/chat/invitation-email-sender.ts')],
      outfile: path.join(output, 'sender.cjs'), bundle: true, platform: 'node', format: 'cjs',
      alias: { '@aglit-ai/types/task-email-template': path.join(root, 'packages/types/src/task-email-template.ts') },
      plugins: [{ name: 'device-boundaries', setup(build) {
        build.onResolve({ filter: /managed-team-email-access|managed-invitation-team|user-oauth-router/ }, args => ({ path: args.path, namespace: 'fixture' }));
        build.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents:
          args.path.includes('managed-invitation-team') ? `export const managedInvitationTeam=()=>(${JSON.stringify(team)});` :
          args.path.includes('user-oauth-router') ? 'export class UserOAuthRouter {}' :
          'export const checkManagedTeamEmailAccess=async()=>{throw new Error("Unavailable")};'
        }));
      } }],
    });
    const assert = require('node:assert/strict');
    const { sendInvitationEmail } = require(path.join(output, 'sender.cjs'));
    // Use the canonical legacy welcome, keeping all delivery boundaries inert.
    await esbuild.build({ entryPoints: [path.join(root, 'packages/public-api/src/worker/team-welcome-email.ts')],
      outfile: path.join(output, 'welcome.cjs'), bundle: true, platform: 'node', format: 'cjs',
      alias: { '@aglit-ai/types/task-email-template': path.join(root, 'packages/types/src/task-email-template.ts') } });
    const input = { teamId: 'example', recipientEmail: 'guest@example.com', inviterEmail: 'admin@example.com', inviterName: 'Admin' };
    input.welcome = require(path.join(output, 'welcome.cjs')).buildTeamWelcomeEmail(team, { email: input.recipientEmail, invitedBy: input.inviterEmail, inviterName: input.inviterName }).text;
    for (const accepted of [async () => false, async () => { throw new Error('Offline'); }]) {
      const result = await sendInvitationEmail(input, {}, { accepted,
        tokens: async () => assert.fail('Pending recipients must not reach mailbox credentials'),
        fetch: async () => assert.fail('Pending recipients must not send email') });
      assert.equal(result.delivery, 'failed');
    }
    console.log('PASS: legacy sender blocks pending recipients and authorization outages before mailbox access.');

  } finally {
    fs.rmSync(output, { recursive: true, force: true });
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
