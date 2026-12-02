# Chat

Persisted session events own the timeline. Order tools by persisted start time when available, and merge tool lifecycle records under the same execution identity. Finalization updates lifecycle and suggestions; it does not create a second reply. Distinct persisted messages can contain identical text.

One uninterrupted assistant segment has one thought card. User, other-agent, and system input break the segment. Speech, clarifications, replies, and todo proof keep their own cards. Open reasoning from the thought card without intercepting links, tool controls, or text selection.

Use backend participant metadata for names, initials, and sender treatment; never infer the requester from the device account. Incoming participants share a card style, distinct from the primary agent's plain surface.

The saved open-chat list controls floating chat visibility. The minimized header shows unread and active state; restoring it acknowledges the update without changing whether the chat is open.

## Sending and resuming

An open chat owns its agent, session, and device. Page-level employee selection cannot retarget direct or queued sends. Existing-chat tools require an exact canonical agent/session match; they neither create a chat nor fall back to another agent's or a legacy directory. Routing metadata does not grant access.

Saved dock entries restore layout, not access. Wait for sign-in and check the saved chat's scope before restoring it across devices.

The web and mobile chat dock consumes backend attention events for task chats and chat activity. Deliver events only to their authenticated scope, deduplicate replays by event identity, and open the exact authorized chat rather than inferring it from the current page. Dock visibility does not start or stop a task run.

An explicit follow-up can resume a task chat through its scheduler lease. The composer follows live session state, not historical summaries. Finalization ends the turn; tool completion alone does not. A pending send can start the next turn optimistically, but a newer stop or finalization wins and a failed delivery restores the previous state.

An active turn does not prove a follow-up was delivered. Human follow-ups use [native provider input](provider-runtime.md#complete-human-input-delivery) and remain pending until the provider confirms receipt. The active-session stream follows the authenticated device and workspace; switching agents within that scope does not restart it.

New chats use the new-chat composer. Existing conversations use their session composer so employee selection and task reassignment stay scoped to the active chat.

## Viewed state and motion

Viewed receipts are scoped to the authenticated participant and session. Prefetch, restore, and credential refresh are not intentional views. Acknowledging an update does not close a chat.

Search results do not depend on the paginated recent-chat list. For a loaded conversation, show the latest visible message and activity; use the search response as a fallback when the conversation is not loaded.

Recent Chats defaults to All employees and Me. Filters are saved per signed-in account and only narrow the authorized list.

## Settings and streams

Web and mobile share chat settings. Renaming updates the existing chat or linked task rather than creating a replacement. Approval settings belong to the exact chat: Smart approval is the default, Auto-approve read-only asks for other actions, and Manually approve all asks for every action. The backend enforces the policy.

For a floating task chat, select its title and edit the name in Task settings → Name.

The stream rail opens the selected stream in the chat's viewer. Settings → Audit opens recorded frames and actions separately. Thumbnails keep their order by creation time; frame updates do not move them.

Tool previews show saved proof for that execution, not a newer live frame. Opening an image or a tool detail does not focus the source. Offer a separate focus control only when the backend supplies both proof and an exact target; do not infer the target from the title or URL. The tool pill opens details when the timeline preview is clipped.

Animate newly appended messages and transitions between tool previews, not initial or backfilled history. Respect reduced motion.

See [Chat](../.aglit/wiki/product/chat.md) and [Proof](../.aglit/wiki/product/proof.md) in the project wiki, and [current runtime tools](agent-guidance/current-runtime-tools.md).
