---
type: feature
title: Invitations
description: How someone joins a team. Signing in does not join them. They accept.
tags: [teams, invitations]
---

An invitation is how a person joins a team. They open the link, sign in if they need to, and accept. The accept button is the step that joins them.

```mermaid
flowchart TD
  Link[Open the invitation] --> Account{Signed in as the right person?}
  Account -->|No| Switch[Switch account or sign in]
  Switch --> Account
  Account -->|Yes| Accept[Accept the invitation]
  Accept --> Welcome[Open the welcome conversation]
```

Signing in does not accept the invitation. Switching accounts does not accept it either. Both leave the invitation where it was, so the person can accept after they are on the right account.

The browser and the phone use the same invitation. The phone can offer to open the installed app. After a successful accept, they continue into the welcome conversation for that team.

If accepting fails, the button stays available. The invitation is not used up by a failed attempt.

## Related

- [Employees](teams.md)
- [Mobile](mobile.md)
- [Console and site](console.md)
