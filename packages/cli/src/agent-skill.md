---
name: aglit
description: Set up remote control of Mac and Windows computers with Aglit. Use when the user wants to control a computer remotely, control many computers at once, let an AI agent use another computer's browser and desktop, or reach their computer from a phone or the web. Installs the Aglit CLI, which grants browser and desktop control, then the user controls the computers from the Aglit Console or the mobile app.
---

<!-- Installed by Aglit setup (`aglit`). Running setup again replaces this file with the current version. Latest copy: https://aglit.ai/skill.md -->

# Aglit: remote control for your computers

Three steps. Do them on each computer the user wants to control.

## 1. Install

```sh
npm install -g @aglit-ai/cli
```

This needs Node.js 22 or later. Without Node.js, the user runs the one-line
installer for Mac or Windows from https://aglit.ai/docs/ instead.

## 2. Set up with `aglit`

```sh
aglit
```

Guided setup signs the user in and offers **Remote Control** and **Project Sync** separately.
If the user chooses incoming control, setup asks the
operating system for screen capture and keyboard and mouse control. It then
connects the Chrome extension for browser control. The user signs in, picks
a model provider and approves the permission prompts themselves; do not do
those steps for them. Client-only setup can finish with Remote Control off.
Check with:

```sh
aglit status --json
```

## 3. Control the computers

- **Console (web):** run `aglit console`, or open https://console.aglit.ai.
  Every computer the user set up is there: watch its live desktop, take over
  the mouse and keyboard, or give its AI agent a task.
- **Mobile app:** [iPhone and iPad](https://apps.apple.com/app/id6754395814) or
  [Android](https://play.google.com/store/apps/details?id=ai.aglit.mobile).
  Sign in with the same account to control the same computers.

For anything more, `aglit --help` lists commands and https://aglit.ai/docs/ has
the full guide.
