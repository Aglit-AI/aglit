# Git on a newly enrolled device

A newly enrolled device should receive the synced project and be able to
use ordinary Git in that checkout. Confirm Folder Sync has materialized
the project, check `git --version`, and run `git ls-remote origin HEAD`
to verify GitHub access from the receiving device.

Enrollment supports automatic project sync. Private GitHub access currently
requires a one-time authorization when the device has no working credentials.
Reuse existing access where available. To make this step automatic, the
enrollment flow needs to provision a repository-scoped GitHub credential from
an authorized integration and configure Git on the new device.

## Per-device key location

Store a project-specific private key under `.aglit-ai/ssh/` inside the checkout.
For `Aglit-AI/monorepo`, use `.aglit-ai/ssh/github-aglit-monorepo`. The root
`.gitignore` and `.aglitignore` both exclude this directory. Check both rules
in the local checkout before saving a key. Keep the directory and private key
accessible only to the device's OS account.

Generate a key for each device that needs one. Register its public key with
GitHub for the exact repository and grant write access only if the device
needs to push.

## Use the key with Git

Add an alias to the device's `~/.ssh/config` with that device's absolute path.

```sshconfig
Host github-aglit-monorepo
    HostName github.com
    User git
    IdentitiesOnly yes
    IdentityFile /absolute/path/to/monorepo/.aglit-ai/ssh/github-aglit-monorepo
```

For a checkout with the standard SSH origin, map that URL in the device's Git
config. Folder Sync includes `.git`, so keep device-specific paths in the OS
account's SSH config and leave the shared origin in place.

```sh
git config --global url."git@github-aglit-monorepo:Aglit-AI/monorepo.git".insteadOf \
  git@github.com:Aglit-AI/monorepo.git
git ls-remote origin HEAD
```

Keep GitHub's host verification enabled. Once the read succeeds, use
`git fetch`, `git pull`, and `git push` as usual with the device's granted
permissions. Pull requests and comments use the connected GitHub API account.
