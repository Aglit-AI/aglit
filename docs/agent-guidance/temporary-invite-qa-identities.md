# Temporary invite QA identities

The production email-code login supports exactly `invite-member@qa.aglit.invalid`
and `invite-other@qa.aglit.invalid` when the private Worker secret
`AGLIT_INVITE_QA_LOGIN_ACCOUNTS` supplies valid credentials. These addresses have
no mailbox. Configuration cannot enable an arbitrary email or a domain wildcard.

The secret is JSON with numeric epoch-millisecond `issuedAt` and `expiresAt`, and
an `accounts` object mapping either reserved email to its own six-digit code.
The validity window must be positive, already started, and at most 24 hours.
Malformed, expired, future-issued, or unrecognized-account configuration fails
closed. Generate codes with cryptographic randomness; never commit or print them.
Normal email login rate limits apply before verification, including review codes.

Configuration establishes authentication only. Create an explicit invitation
through the signed-in team administrator's supported product control for the
member identity; leave the other identity uninvited to verify denial. Do not add
these identities to managed-device allowlists, grant admin roles, or alter team
domain policies. Check pending membership, accept once as the invited identity,
switch accounts, and confirm the uninvited identity cannot accept or see the
member's chat. Validate cold and warm app links on the authorized physical phone.

After QA, sign out of each identity, revoke the test membership through the
administrator control, and delete the QA secret from each configured Worker.
Credential expiry prevents new sign-ins; it does not revoke existing sessions.
Membership revocation is required to close their team access. Record these
cleanup outcomes in the existing release checkpoint. Preserve real accounts,
review accounts, and device identity checks.
