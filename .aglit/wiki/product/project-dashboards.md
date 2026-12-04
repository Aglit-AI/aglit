---
type: feature
title: Project dashboard definitions
description: Define a dashboard page and its refresh prompt in the project source.
tags: [projects, dashboards]
---

The Dashboard source contract is `.aglit/dashboards.json` at the registered project root. The file is optional. Use the optional `webBase` setting for relative routes. Other keys are stable lowercase dashboard IDs; each entry has exactly two fields:

```json
{
  "webBase": "https://example.com/team/",
  "team-summary": {
    "url": "./reports/summary?period=week",
    "refreshPrompt": "Summarize when the source revision for the team report was committed."
  },
  "service-status": {
    "url": "https://status.example.com/overview",
    "refreshPrompt": "Confirm the current source revision for this dashboard."
  }
}
```

An absolute URL must be HTTPS and cannot include credentials. A relative route such as `reports/summary` or `./reports/summary` resolves under `webBase`, treated as a directory. The example resolves the first URL to `https://example.com/team/reports/summary?period=week`. Queries and fragments are allowed on dashboard URLs. Without `webBase`, a relative route cannot open. Root-relative paths, protocol-relative URLs, traversal, local filesystem paths, and other URL schemes are not supported. A repository path is not automatically hosted. These settings choose the destination of an explicit **Open dashboard** click; neither provides a server or refresh agent with permission to fetch it.

Commit the file before using it. Dashboard links come from the registered source computer's committed revision, not the working copy. Dashboard opens these links separately and does not deploy or register a website.

**Refresh** loads `refreshPrompt` from the same authorized source revision as the link and uses the owner's selected model connection. If the source revision advances, reload the Dashboard before refreshing. The model uses one read-only tool, `read_project_revision`, with no arguments. It returns only the pinned Git revision and commit timestamp after checking project access. The model connection must support function calling. The prompt cannot access arbitrary files, secrets, the opened page, or the network. Generated text is discarded; the Dashboard shows whether the run is active or failed, and the last successful time during the current source runtime session. Refresh does not update the linked page. Saving, rendering, or publishing generated output requires a separately approved project mechanism.
