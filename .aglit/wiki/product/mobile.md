---
type: feature
title: Mobile
description: The iPhone and Android app is the signed-in product in your pocket.
tags: [mobile, ios, android]
---

The phone app is the same product you use in the browser. Sign-in, the home screen, and the controls match, because the phone shows that experience inside its own window.

```mermaid
flowchart LR
  Phone[iPhone or Android] --> App[Aglit app]
  App --> Same[The same signed-in product]
  Same --> Computer[The computer that owns the work]
```

Touch has to work. A trackpad has to work. A mouse has to work when the same screen is on a larger display. A row that scrolls sideways needs a finger swipe, a horizontal trackpad gesture, and a scrollbar you can drag. Scrolling up and down inside the page still works.

Sending the app to the Apple or Google store is separate from publishing the website. Store pictures and the words on the listing are their own job. Changing the app does not update those.

The app lives in `packages/mobile-app`.

## Related

- [Console and site](console.md)
- [The screen](screen.md)
- [Chat](chat.md)
- [Invitations](invitations.md)
