# Shared employee resources
> Readable guide: [Skills](../.aglit/wiki/product/skills.md). This file remains the working note.


`@aglit-ai/root-workspace` contains reusable prompts, roles, skills and tool source.
Its package name is retained for existing resource imports. It does not define
employee rosters, accounts, device assignments, package manifests or access grants.
The runtime reads saved employee profiles and code-managed skill exports directly;
resources do not hydrate or override an installed employee from a package snapshot.

Use the canonical saved Task ticket in a Conventional Commit when a task is associated
with the work. Never infer a ticket from an internal UUID or a pull request number.
Normal dependency manifests and lockfile links describe build dependencies only.

Resource exports and source compilation do not establish installed-runtime adoption.
Verify prompt/skill readback and actual behavior on the authorized original runtime
when changing those resources. Preserve existing profiles, accounts and saved chats.
