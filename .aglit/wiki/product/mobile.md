---
type: feature
title: Mobile
description: The iOS and Android app presents the signed-in web experience on a phone.
tags: [mobile, ios, android]
---

The mobile app is a React Native client in `packages/mobile-app`. It shows the web experience inside a WebView, so the home screen, sign-in, and agent controls stay the same as the browser. iOS and Android builds and store submission are separate from the web deploy.

Shared WebView surfaces still have to work with touch, a trackpad, and a mouse. Horizontal scrolling needs a swipe, a trackpad gesture, and a scrollbar a mouse can drag. Vertical scrolling inside the page stays available.

Store screenshots and listing text are a separate workflow from changing the app.

## Related

- [Console and site](console.md)
- [Chat and tasks](chat-and-tasks.md)
