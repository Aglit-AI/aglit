# Reusable email templates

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
