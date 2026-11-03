'use strict';
/** Input must come from the operator's authoritative Headscale user registry,
 * never requested roles, email claims or a public request body. Keeping one
 * explicit same-user rule per owner also permits upstream global policy checks. */
function ownerSshPolicy(registeredUsers) {
  if (!Array.isArray(registeredUsers) || registeredUsers.length > 10000 ||
      registeredUsers.some(user => typeof user !== 'string' || !/^[a-z][a-z0-9._-]{1,79}$/.test(user)))
    throw Error('Authoritative Headscale user names required');
  return {
    grants: [...new Set(registeredUsers)].sort().map(user => ({ src: [user + '@'], dst: [user + '@'], ip: ['tcp:22'] })),
    // Ordinary OpenSSH handles OS-account authentication. No implicit Tailscale
    // SSH grant is created, and omitting all owners produces explicit deny-all.
    ssh: [],
  };
}
module.exports = { ownerSshPolicy };
