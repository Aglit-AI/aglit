---
type: feature
title: Voice
description: Speak a new chat. The app turns the words into text, then starts the conversation.
tags: [voice, chat, mobile]
---

On a new chat you can speak instead of type. The app listens, writes down what you said, and only then opens the conversation and sends that text.

Silence does not start a chat. Cancel does not start a chat. The first real sentence does.

```mermaid
flowchart TD
  Speak[You tap speak] --> Listen[The app listens]
  Listen -->|Silence or cancel| Nowhere[No chat is created]
  Listen -->|A real sentence| Text[That sentence becomes the message]
  Text --> Chat[One new chat]
```

If the microphone fails, the same sentence can still be sent as text.

On a phone, an active voice call belongs to the app, not to the web page inside it. Leaving the page does not hang up. Stopping voice releases the microphone. The phone still has to have granted the microphone permission.

## Related

- [Chat](chat.md)
- [Mobile](mobile.md)
