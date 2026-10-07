# Standup project email updates

Manager standups may send proactive project/task digests under the user's existing notification authorization. Before sending, the manager reviews at least seven days of Sent history and the relevant thread, compares delivered milestones and replies, and suppresses unchanged or duplicate updates. If history cannot be verified, it skips sending. Related outcomes are combined per recipient; the prompt normally limits routine digests to one per 24 hours, with a genuinely new urgent decision/blocker as an exception. Opt-outs, quiet periods, pauses and send approvals still apply. After delivery, the standup records the Gmail message/thread IDs and covered outcomes and verifies Sent before an uncertain retry.

The manager prompt asks for polished, personal summaries, relevant generated imagery or verified feature-video links, and one or two useful follow-up suggestions. These are agent instructions, not automatic image/video generation in the email renderer. Media must be authorized and email-readable; essential progress remains readable with images blocked. Engagement comes from useful next steps, not repeated reminders or fabricated urgency.

`custom_web_gmail` accepts `email_template` on `send_email`:

```json
{
  "action": "send_email",
  "to": "authorized-user@example.com",
  "subject": "Your project update",
  "autoSend": false,
  "email_template": {
    "id": "aglit_task_update",
    "agent_name": "Milly",
    "headline": "Your plan is ready to review",
    "body_markdown": "## Progress\n\nThe reviewed plan is ready.\n\n## Next step\n\nChoose the first milestone.",
    "audit_url": "https://console.aglit.ai/your-authorized-task-link",
    "follow_up_suggestions": ["Plan the first milestone"]
  }
}
```

The tool rejects unknown template fields, invalid links and conflicting body inputs before OAuth/browser work. `autoSend=false` prepares the rendered draft for review. Template selection grants no sending or resource-access authority. The optional `reply_to_email` is an existing configured employee mailbox for suggestion links; it does not change the Gmail sender. Without it, suggestions remain readable text.

Both Gmail templates and email-triggered task replies use `@aglit-ai/types/task-email-template`. The task relay resolves authenticated audit/mobile links and reply routing before invoking the shared renderer; the Gmail tool retains its existing OAuth, delivery and Sent-proof flow. The shared renderer owns presentation only.

Task and Project settings expose a Header icon picker: Project, Meeting, Work, Launch, Code, Analytics or Checklist. Updates use the existing authorized task scope; delegated and managed definitions remain read-only. Managed standups declare the Meeting icon in their source definition. Both full and compact chat headers use the persisted choice, including authorized parent Project icons.
