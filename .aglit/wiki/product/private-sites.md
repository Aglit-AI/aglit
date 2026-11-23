---
type: feature
title: Private sites
description: A website, dashboard, or streamed app that an employee hosts on their own computer for the team.
tags: [sites, teams]
---

A private site is a normal website, a dashboard, or a streamed app that an employee hosts on their own computer, for their team. People on that team open it after they sign in. It is not the public marketing site. It is not a second public address for the computer.

```mermaid
flowchart LR
  Team[Someone on the team] --> Sign[Signs in]
  Sign --> Site[The private site]
  Site --> Computer[The employee's computer serves it]
```

The site's files stay in the project. The employee's computer is the one that serves them. Being on the team lets you open the site. It does not let you drive the computer, and it does not let you into someone else's account.

A native app can play inside the page through the same kind of stream the Console already uses. You only get the view and the input that stream allows. A local server that answers on the computer is not proof the page plays for a visitor.

There is no separate public host for these sites. Registration stays on the original employee's computer.

## Related

- [Computer Use](computer-use.md)
- [Console and site](console.md)
- [Projects](projects.md)
- [Employees](teams.md)
