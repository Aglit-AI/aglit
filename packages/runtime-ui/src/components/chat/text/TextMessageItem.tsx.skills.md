---
name: Keep task completion on the reply card
kind: code
target: packages/desktop-app/src/components/chat/text/TextMessageItem.tsx
description: A completed tracked task ends on the respond_to_user reply card, not a green Task complete banner.
---

# Keep task completion on the reply card

## Preconditions

- Use the authenticated local product at `https://console.aglit.app/`.
- Open a tracked task chat that has at least one completed todo with proof and a final `respond_to_user` reply.

## Journey

1. Scroll the live chat timeline to the end of the completed task.
2. Confirm each completed todo still has exactly one green proof card with the todo name and summary.
3. Confirm the last user-visible assistant card is the `respond_to_user` reply text, not a green **Task complete** banner.
4. Confirm any final proof image or video is on that reply card as an attachment or inline media.
5. Refresh the same chat and confirm the reply remains the final card with no green task-complete banner.
