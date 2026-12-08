# Rolling dev-swarm PR

Keep the overview short with optional links to individual proof comments. Each owner updates one comment per coherent change. Use the compact format below; normally 100-200 words of explanation excluding media. Replace all placeholders. Use the canonical ticket ID, otherwise the native chat ID, and a real workflow-provided URL. If none exists, write the exact ID and “task link unavailable”; never invent a ticket or URL.

## [TASK_ID](TASK_URL) — screen / change

**Change:** one sentence explaining the problem and result. **Code:** commit/diff link.

| Before — source/build | After — source/build |
|---|---|
| ![Before: screen](ACTUAL_BASELINE_ATTACHMENT_URL) | ![After: screen](ACTUAL_UPDATED_ATTACHMENT_URL) |

**Recording:** actual playable attachment for animation, navigation, slowness or other multi-step behavior. Include comparable before/after clips and observed timings for performance claims. Otherwise explain briefly why still images suffice.

**Tested:** revision/build · device/platform · date · verified source binding.

**E2E:** requested action → observed result; relevant persistence/reconnect and adjacent regression result. State pass/fail/not run explicitly.

**Limits:** concrete remaining failures, missing baseline/video or untested devices. Missing evidence means **unfinished**, not accepted. Old-revision media and local paths do not qualify as current proof.

Keep table rows on single Markdown lines. Put prose, videos and lists outside cells; escape literal pipes. Do not manufacture a missing baseline or replay an uncertain mutation. Preserve private information and authentication/approval handoffs.

Before delivery, open this published comment and verify attachments load/play and demonstrate the named behavior/source/device. Link this exact proof comment in the final response. Upload useful partial captures during validation, not only at the end. Builds/health/text claims are not E2E. Use native request-input for a concrete user-only blocker; retain resource waits as resource waits. No new proof/status documents, automatic merge or production deployment.

For Aglit's project review, include one metadata line per exact commit when the comment publishes completed todo proof. Use the original evidence from the completed todo, with its actual todo title and GitHub attachment URL. Include the real chat URL when available. Replace the placeholders and omit this line if there is no shareable todo proof.

```html
<!-- aglit-todo-proof {"commit":"FULL_COMMIT_SHA","chat_url":"ACTUAL_CHAT_URL","proofs":[{"title":"COMPLETED_TODO_TITLE","kind":"image","url":"GITHUB_USER_ATTACHMENT_URL"}]} -->
```

For each feature you contribute, attach genuine evidence of the behavior at the exact feature revision. Use `image` for screenshots, `video` for recordings, `audio` for sound, or `artifact` for another relevant attachment. List multiple attachments in the same array. Review shows commit-level evidence on the feature preview only when the commit describes one feature. Keep the visible proof above so GitHub reviewers can inspect it directly. If you could not capture evidence, say so and include the smallest reliable reproduction steps in the Guide overview.

### Guide for Code → Changes

Write the feature guide in the commit body before publishing. Use the same `Guide:` title on follow-up commits that belong to the chapter. Include a short explanation of the result, then list repository-relative paths with an indented summary. Use the destination path for a rename. For example:

```text
fix: restore the selected project on reload

Guide: Project selection survives reload

The Code page reopens the project selected on this computer.

* packages/runtime-ui/src/pages/NewChatPage.tsx
  Resolve the remembered selection before requesting its changes.
```

Do not write a commit SHA into its own body. Code calculates which commit owns each file in the selected range. Keep diff text and line feedback out of the guide. A chat URL in the GitHub proof metadata is a reference for reviewers, not authorization to send a message.
