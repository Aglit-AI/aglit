# Git on a newly enrolled device

Enrollment can sync project source. Private Git access uses the receiving
device's existing OS account, SSH configuration and credential helper.

Confirm the project is materialized, check `git --version`, and run
`git ls-remote origin HEAD` to verify the original repository access.
Keep GitHub's host verification enabled and preserve the shared origin URL.
Device-specific credential paths belong in the OS account's configuration.

## Credential custody

Project sync keeps `.env` credentials, OAuth tokens, managed-device secrets and
the project's `.aglit-ai` directory on their original computer.
Automatic private-key copying into a global Pipeline key file is disabled.
Automatic Git provisioning needs an owner- and repository-scoped, revocable
integration; an existing copied key file does not establish current access.

Existing explicit team credential sharing uses website `github` (the tool
normalizes `github.com` to `github`). That channel does not provision a global
Pipeline Git key or change project sync exclusions.

When the receiving device has no working repository credential, complete its
normal authorized Git integration. Pull requests and comments use the connected
GitHub API account.
