# Contributing to Aglit

Thanks for helping improve Aglit. This guide covers what you need before your
first pull request.

## Contributor License Agreement (required)

Every contribution needs a signed [Contributor License Agreement](./CLA.md)
before we can merge it:

- **Individuals** sign Part A (Individual CLA).
- **Companies** whose employees or contractors contribute on the company's
  behalf sign Part B (Entity CLA) and list those people on Schedule A.

**To sign**, add one line to [`CLA-SIGNATURES.md`](./CLA-SIGNATURES.md) in
your first pull request: your full name, GitHub username, the date, and
`individual` or `entity: <legal name>`. You sign once; it covers all later
contributions. There is no bot: a maintainer checks for your line before
merging.

We use a CLA rather than a Developer Certificate of Origin because Aglit
offers the code under several licenses (AGPL-3.0, Apache-2.0 and the Aglit
Enterprise License) and must be able to relicense contributions. You keep the
copyright in your work.

## Licenses at a glance

| Path | License |
| --- | --- |
| Everything not listed below (the core) | AGPL-3.0-only |
| `packages/cli`, `packages/sdk`, `packages/types`, `packages/crypto`, `packages/public-api-client` | Apache-2.0 |
| `ee/` (team features: seats, invites, team management, roles) | Aglit Enterprise License |

The core must work as a complete single-person product without `ee/`. Core
code must not import from `ee/`. Don't copy code between directories under
different licenses. Details: [`LICENSE`](./LICENSE), [`ee/README.md`](./ee/README.md).

## Before you start

- For anything bigger than a small fix, open an issue first to agree on the
  approach.
- Security problems: do **not** open a public issue. See [`SECURITY.md`](./SECURITY.md).
- Keep changes focused. One fix or feature per pull request.
- Don't add third-party code without its license notice, and say in the pull
  request where it came from and under what license.

## Checking your change

We don't use an automated test suite or formatters to accept changes, and we
don't take pull requests that add them. A few older test files remain in the
tree. Every change is checked two ways:

1. **Targeted compile checks.** Type-check only the packages you touched, for
   example:

   ```sh
   pnpm --dir packages/<package> run type-check
   ```

   Packages without a `type-check` script have a `build` or `check` script;
   run that instead.

2. **Real product checks.** Run the affected app and use the feature the way
   a user would. For UI changes, check both the desktop app and the browser
   Console (they share one web UI), and check touch, trackpad and mouse input
   on anything that scrolls horizontally. Include screenshots or a short
   recording in the pull request.

Say in the pull request what you checked and how.

## Commit messages

Use a short conventional subject (`fix(cli): …`, `feat(chat): …`). Every
commit carries a **review guide** after the subject's blank line:

```text
fix(cli): quote the pipeline ID in a forwarded pipeline command

Guide: pipeline-forward-quoting | Pipeline CLI works from another computer
Short overview of what changed and why, in a few lines.

* packages/cli/src/management.cjs
  Quote the pipeline ID in the forwarded command.
```

- `Guide: <stable-key> | <feature or fix>`: a stable key and a one-line title.
- A short overview.
- One `* path` line per changed file, with an indented summary.

`node scripts/dev/commit-guide.cjs --template -- <paths>` prints a template
for the files you changed.

## Pull requests

- Describe the problem, the change and how you checked it.
- Keep the pull request up to date with the main branch by merging; don't
  force-push over review comments.
- A maintainer reviews every change, and checks `CLA-SIGNATURES.md` for
  your line before merging.

## Code of conduct

This project follows the [Contributor Covenant 2.1](./CODE_OF_CONDUCT.md).
Report unacceptable behavior to legal@aglit.ai.

## Trademarks

Forks must not use the Aglit™ name or logo as their own. See
[`TRADEMARKS.md`](./TRADEMARKS.md).
