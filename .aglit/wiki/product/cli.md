---
type: feature
title: CLI
description: The aglit command installs a computer, opens Desktop and Console, and is the source of the public docs.
tags: [cli, setup, docs]
---

`packages/cli` is the `aglit` command. The installer puts it on the account and starts setup. `aglit init` starts or resumes setup. An account is optional for local use. Sign-in and Anywhere Access are what let another computer reach this one.

The same command opens Desktop (`aglit ui`), the Console (`aglit console`), browser setup, device lists, project registration, and access status. `packages/cli/README.md` is the public command guide. The website renders that file. It is not a second copy maintained in the web app.

Repair (`aglit init --repair`) checks the running installation and reports missing desktop or browser permissions. It does not sign in, change the model, or turn Anywhere Access on.

`packages/sdk` is the client other programs use to call the same device APIs. `packages/types` holds the shared contracts, including the tool schemas the desktop API validates.

## Related

- [Computer Use](computer-use.md)
- [Projects](projects.md)
- [Console and site](console.md)
