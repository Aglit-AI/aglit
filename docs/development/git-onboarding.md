# Git on a newly enrolled device

A team is one machine. A newly enrolled device gets the synced project and the
team's GitHub access with no per-device keys and no manual copying.

## Team GitHub key

The team has one GitHub SSH key, shared once through the team credential
channel (`p1_passwords`, website `github`, username `git`; the tool normalizes `github.com` to `github`). The sharing
device keeps the key in its own managed accounts file and shares it with
`p1_passwords share_file` (`credential_source: private_file`). Other devices
read it over the enrolled private channel. Nothing goes through Cloudflare
storage or Git.

The Desktop Pipeline runtime on every device (Mac and Windows) fetches the
shared key at startup and every 10 minutes, then keeps it in a private file:

- `~/.aglit-ai/pipelines/repository-access/github-team-key`
- Mode 0600 on macOS. On Windows the ACL is limited to the current user.

The private file means steps still fetch while the sharing device is briefly
offline. `scripts/deploy/pipeline-git-environment.cjs` offers this key to every
Pipeline git command when the file exists. The device's own SSH config still
applies after it.

To rotate the key, share the new one under the same website and username. Each
device picks it up on its next refresh.

## Interactive Git on a device

Pipelines need nothing more. For ordinary `git` in a checkout, point the OS
account's SSH config at the same file:

```sshconfig
Host github.com
    IdentityFile ~/.aglit-ai/pipelines/repository-access/github-team-key
```

Then confirm access with `git ls-remote origin HEAD`. Keep GitHub's host
verification enabled. Pull requests and comments use the connected GitHub API
account.

## Checking a device

A missing key file means the device has not read the shared credential yet. The
API log shows `[Pipelines] Team GitHub key unavailable:` with the reason, such
as the device not being enrolled in the team or the sharing device being
offline. The log never includes key material.
