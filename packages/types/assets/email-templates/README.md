# Reusable email templates

## Outbound mail limits

These layouts are for requested service messages. A template does not determine
whether the message is promotional. Do not use these senders for marketing.

**Blocked for marketing - physical postal address: [REQUIRED: verified Aglit AI, Inc. mailing address].**
This placeholder is documentation only. Never render it in an email.

Before enabling promotional delivery, require a real postal address, a visible
unsubscribe link, an HTTPS List-Unsubscribe URL and a List-Unsubscribe-Post
header with the value List-Unsubscribe=One-Click. Authenticate the headers with
DKIM. Accept an idempotent one-click POST without a login, persist suppression
immediately and check it before every promotional delivery, including retries.
A GET from a link scanner must not change preferences.

## Service mail inventory

The product uses Gmail for these transactional messages. Keep each message limited to the event that triggered it.

| Trigger | Content and source | Recipient |
| --- | --- | --- |
| Email sign-in request | Login code from `email-login-shared.ts` | Address entered for sign-in |
| Team administrator invites a member | Current and legacy invitations from `ee/packages/team-api/src/people/welcome-email.ts` | Invited member |
| Demo or access request | Internal summary from `public-api-worker.ts` | Configured request inbox |
| Task update or reply | Task HTML and plain text from `task-email-relay-service.ts` | Requested notification recipient or inbound thread |
| Android pipeline failure | Failure alert from `android-pipeline-failure-email.ts` | Owner who enabled alerts |

The standup layout is a template, not a mailing list. Messages composed by users
through their own Gmail or Microsoft 365 accounts are separate from product mail.
No promotional campaign is authorized through these senders.

## Template use

The shared task, invitation and reply layout lives in `aglit-task-update.html`.
Its fragment slots are filled only by the shared `renderAglitTaskEmail` renderer,
which owns Markdown rendering, escaped labels, links and branding. The asset is
compiled into a standard string for browser, worker and packaged-tool consumers:
run `node scripts/sync/sync-email-template-assets.mjs`; use `--check` to detect drift.
Gmail's existing `id: "aglit_task_update"` behavior is preserved.

Gmail `send_email` also accepts an optional template file or string. No hardcoded
template registry is required for custom templates. Keep reusable templates in
owned asset storage and pass the exact absolute owning-device path returned by
the file tool. The native file reader enforces existing permissions; a reference
never grants cross-user or cross-device access. It refuses partial reads.

```json
{
  "email_template": {
    "file_path": "/absolute/owned/assets/standup-summary.html",
    "substitutions": {
      "headline": "Team progress",
      "summary": "Two tasks accepted. One task needs review.",
      "session_url": "https://your-verified-original-chat-url",
      "agent_name": "Mike"
    }
  }
}
```

Or use `{"template":"<p>Hello {{name}}</p>","substitutions":{"name":"Allen"}}`.
Substitutions are optional and use only `{{name}}` placeholders. Values must be
strings, finite numbers or booleans. HTML values are escaped; templates are never
evaluated and replacements are not recursively expanded. Missing values fail
before account lookup or delivery. For link slots, supply a verified HTTPS URL.
A template file or rendered HTML remains authored email content; inspect it
before sending.

Supported formats are `html`, `markdown` and `text`. File extensions html/htm,
md and txt supply the default; other files require explicit `format`. Inline
strings default to HTML. Templates and rendered results are limited to 256 KiB
and 100 substitutions. Choose exactly one source: existing layout ID, file path
or string. Do not combine a template with other body inputs.

Templates do not select recipients, grant send permission, change sender identity
or replace delivery verification. API sends select an already connected account
through `userEmail`; employee aliases are not Google login accounts.
