---
type: feature
title: Chat
description: A chat is the conversation with one employee on one computer.
tags: [chat, employees]
---

A chat is where you talk to an employee. The employee belongs to a computer. The desktop app on that computer is what runs the tools the conversation asks for. The Console and the phone open the same conversation when you are allowed to reach that computer.

A short answer can stay a chat. A greeting, the time, or "what can you do?" does not need a task. Work you would want to find later, such as research, a fix, or a change in the product, becomes a [task](tasks.md).

```mermaid
flowchart TD
  You[You send a message] --> Kind{What kind of ask?}
  Kind -->|A short answer| Chat[Stay in the chat]
  Kind -->|Work to track| Task[Open or continue a task]
  Task --> Same[The same chat is where the work happens]
```

The thread keeps the employee's replies, the tools it used, and the cards that ask you something. A thought is the working notes. The reply is the message meant for you. Finishing a turn does not invent a second copy of that reply. A card is how a tool, a question, or a piece of [proof](proof.md) shows up in the thread.

Recent chats opens on every employee, and only the chats you are in. That is a filter on your screen. It does not grant access, and it does not close a chat you filtered out. Choosing one employee narrows the list to that employee. Reset puts the list back to every employee and only you.

A later message to a chat that already exists continues that chat. A later message to a task continues that task. If a send is uncertain, retrying the same request does not start a second chat.

## Related

- [Tasks](tasks.md)
- [Approvals](approvals.md)
- [Voice](voice.md)
- [Proof](proof.md)
- [Computer Use](computer-use.md)
