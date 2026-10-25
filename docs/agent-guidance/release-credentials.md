# Local release credentials

Signing helpers read `~/.config/aglit/release-credentials.env`. This private file
lives outside Git and survives task-worktree cleanup. Use a `0700` parent directory
and an owned `0600` regular file. An explicit `AGLIT_RELEASE_CREDENTIALS_FILE` may
select another absolute, private file. Symlinks, duplicate or unknown keys and
changed files are rejected before unlocking.

Each value is a JSON-quoted string, one assignment per line. Blank values are
unconfigured. Never source the file in a shell or print its contents.

```dotenv
AGLIT_MANAGED_MAC_CODE_SIGN_KEYCHAIN="/Users/your-user/Library/Keychains/aglit-signing.keychain-db"
AGLIT_MANAGED_MAC_CODE_SIGN_KEYCHAIN_PASSWORD=""
AGLIT_MANAGED_MAC_LOGIN_KEYCHAIN_PASSWORD=""
```

Run `node scripts/deploy/release-credentials.cjs --check` for configured key names
only, or `--unlock-signing` to unlock the existing signing keychain. Passwords go
to the native helper over stdin; they are not placed in process arguments.
Existing explicit signing environment variables remain supported. There is no
built-in password fallback. A missing password leaves an already-unlocked
keychain usable without guessing a credential.

Apple signing private keys stay in their existing keychains. Unlocking does not
change key-item permissions or approve a pending SecurityAgent request. Preserve
existing ACLs and verify an actual signing operation separately. App Store tester
password creation and Apple account authentication remain their native flows.
