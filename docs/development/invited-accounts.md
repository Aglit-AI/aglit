# Invited accounts: the identity exists before the person signs in

An owner invites someone by email address. From that moment the address has an Aglit
identity, and the team's administrators can see it on the roster. What the person does
not have is access: that still arrives only when they accept, from an authenticated
session, which is what keeps the device-bound model intact.

This page is the written answer to one question: **what can an invited account that
nobody has claimed do?**

## What happens at invite

`POST /api/team/access` with `action: 'invite'` commits the membership row
(`status: 'pending'`, with the role the inviter chose) inside the team's policy
transaction. After the commit, `committed()` in
[`ee/packages/team-api/src/people/transaction.ts`](../../ee/packages/team-api/src/people/transaction.ts)
reserves an identity for the address when no account holds it yet: a per-email Durable
Object, `pending-account:v1:<email>`, stores an `InvitedAccountRecord` — the public user
id, who invited the person, which team, when, and when the reservation expires.

When that person later signs up, `UserInformationService.createUser` looks the
reservation up and adopts its id as the new account's `userId`, then clears it. So they
land on the identity the team was already pointed at, rather than a second account
beside it.

## What an unclaimed invited account can do

- Hold one stable public user id for the address.
- Appear on the team roster as **Invited**, with the role chosen for it, visible to the
  team's administrators.
- Receive the invitation email, and be resent or revoked.
- Be the subject of an access-audit entry.

## What it cannot do

- **Authenticate.** There is no credential, no session, nothing to sign in as. The
  record is reached only by internal RPC from the Worker; no route exposes it.
- **Hold access to anything.** Every grant goes through `hasAcceptedTeamAccess`, which
  requires `status === 'accepted'`. A pending row is never authorized for a device, a
  project chat, a simulator, a model grant or a restricted route.
- **Appear in the signed device feed**, so no enrolled computer will answer to it.
- **Own or enroll a computer.**
- **Count as a person** for the seat or trial policy: `checkAddedPerson` starts the team
  trial on the second *accepted* person, not on an invitation.
- **Receive team notifications**: the invitation-changed notice is sent to an account,
  and an unclaimed reservation is not one.

In short, pre-creation settles *who an address will be*. It never settles *what they may
do*, and there is no code path that promotes it without the person's own authenticated
acceptance.

## Why it expires

The reservation is keyed on the email address alone. Addresses change hands —
an institutional alias is reassigned, a domain lapses — so an identity promised
indefinitely to an address is an identity waiting for the wrong person. An unclaimed
reservation therefore expires after `INVITED_ACCOUNT_LIFETIME_MS` (30 days). Past that,
the next read discards it and a later sign-up on that address gets a new account with a
new id, inheriting nothing. Inviting again renews the window and keeps the id already
promised, so a resend never splits the identity.

Two further guards were already in place and still hold:

- The reservation is claimed only by a sign-up whose **email the provider verified**.
  An unverified provider sign-in on an address that holds a reservation is refused with
  `email_verification_required` rather than being allowed to take it.
- An invitation only reserves when an accepted **team administrator** sent it.

## Two addresses for one person

An institutional address and a personal one are two invitations, two reserved
identities and two roster rows. The person accepts with whichever they sign in as.
They are deliberately not linked: merging two pre-created identities into one account
is exactly the primitive an attacker would want, so the product does not offer it.
Revoke the row that is not wanted once the person has accepted on the other.

## What the Console shows

Each pending row carries `accountState` for administrators:

| Value | Roster line | Meaning |
| --- | --- | --- |
| `invited` | Account reserved — never signed in | The identity is held for the address; nobody has used it. |
| `active` | Has an account — not accepted yet | An account exists and has been signed into; the invitation is still unanswered. |
| absent | (no line) | Not looked up: the viewer is not an administrator, the row is not pending, or the view hit its per-view lookup cap. |

An absent value never asserts that there is no account.
