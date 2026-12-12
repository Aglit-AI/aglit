'use strict';

/** Shared Teams runtime API. The host supplies authenticated HTTP transport.
 * No credentials, device trust, or native approval are manufactured here.
 * Console and the native CLI import this same factory.
 */
function createTeamAccessClient(request) {
  const list = () => request();
  const update = body => request(body);
  return {
    list,
    update,
    async invite(teamId, email, role = 'operator') {
      const snapshot = await list();
      if (!snapshot.humanSession) throw Error('Sign in to Aglit on your own device and invite people in Teams.');
      const team = snapshot.teams.find(team => team.teamId === teamId);
      if (!team || !team.canManage) throw Error('Current team administrator required');
      // Use the revision actually observed; conflicts require an explicit retry.
      return update({ action: 'invite', teamId, role, expectedRevision: team.revision, email: email.trim().toLowerCase() });
    },
  };
}
function isPersonalTeam(team) {
  return team.kind === 'personal' || (team.kind === undefined && team.teamId.startsWith('personal:'));
}
function formatTeamDisplayName(name, ownerEmail) {
  const owner = typeof ownerEmail === 'string' ? ownerEmail.trim() : '';
  return owner ? `${owner}'s ${name.trim()}` : name.trim();
}
const noApprovalDevicesMessage = 'No trusted computer could receive the approval request. Bring a trusted computer online and retry. If every original computer is permanently gone, create a new team on a newly registered computer. The team owner can retire the old team once its data is no longer needed.';
module.exports = { createTeamAccessClient, isPersonalTeam, formatTeamDisplayName, noApprovalDevicesMessage };

/** One physical code authorizes this client. Existing team trust authorizes
 * peers; the issuer broadcasts, and the client carries its signed grant offline.
 */
function createTeamEnrollmentClient(adapter) {
  const each = async (items, run, done = () => false) => {
    let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(4, items.length) }, async () => {
      while (cursor < items.length && !done()) await run(items[cursor++]);
    }));
  };
  return {
    async enroll(proposal, codes, progress = { approvals: [], activated: [] }) {
      const entries = typeof codes === 'string' ? [] : Object.entries(codes);
      if (entries.length > 1 || entries.some(([id]) => !proposal.computers.some(peer => peer.deviceId === id)))
        throw Error('Enter one security code.');
      const code = typeof codes === 'string' ? codes : entries[0]?.[1] || '';
      if (!code) {
        const requested = [];
        await each(proposal.computers, async peer => {
          try { await adapter.requestCode?.(proposal, peer.deviceId); requested.push(peer.deviceId); }
          catch { /* Offline computers do not block approval on an available peer. */ }
        });
        if (!requested.length) throw Error(noApprovalDevicesMessage);
        const next = { approvals: [], activated: [], requested };
        await adapter.save?.(next);
        return { ...next, pending: [], complete: false };
      }
      if (!/^\d{6}$/.test(code)) throw Error('Enter the six-digit security code.');
      const candidates = proposal.computers.filter(peer => entries.length
        ? peer.deviceId === entries[0][0] : !progress.requested?.length || progress.requested.includes(peer.deviceId));
      let certificate;
      // The code may come from any notified computer. Bounded PAKE attempts
      // identify its issuer without asking the user to choose a computer or
      // sending the code itself to the provider. No background polling.
      await each(candidates, async peer => {
        try { const approved = await adapter.approve(proposal, peer.deviceId, code); certificate ??= approved; }
        catch (error) {
          if (entries.length) throw error;
          // An unqualified code may belong to another notified computer.
        }
      }, () => Boolean(certificate));
      if (!certificate) throw Error('Code expired or incorrect. Approve sign-in on a trusted device and try its code.');
      const next = { approvals: [certificate], activated: [certificate.issuerDeviceId], requested: progress.requested };
      await adapter.save?.(next);
      // The issuer broadcasts. Other peers recover from the client-carried grant.
      return { ...next, pending: [], complete: true };
    },
  };
}
module.exports.createTeamEnrollmentClient = createTeamEnrollmentClient;
