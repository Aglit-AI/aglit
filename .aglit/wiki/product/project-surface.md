---
type: feature
title: Project surface
description: Show a project's own page beside the live device, and switch between Project and Device.
tags: [projects, screen]
---

A project can have two things to look at. **Device** is the shared computer: one screen that everyone watching sees, streamed as video. **Project** is the product itself: its page runs in your own browser, at full quality, and each person has their own copy.

Add `.aglit/surface.json` to the project folder:

```json
{
  "title": "Aglit World",
  "url": "https://example.com/play/"
}
```

If the project runs in more than one place, list its environments instead of `url`. Give any of the three:

```json
{
  "title": "Aglit World",
  "environments": {
    "dev": "https://dev.example.com/play/",
    "staging": "https://staging.example.com/play/",
    "production": "https://example.com/play/"
  }
}
```

A menu beside the switch then picks Dev, Staging or Prod. It starts on the first one listed above and remembers your choice.

Select the project on the Console's main screen, or open the computer view of a chat that uses it. A **Project / Device** switch appears at the top of the picture. An open chat shows its own project's page. It starts on Project and remembers your last choice in that browser. Switching to Device leaves the page loaded, so a game or a half-filled form is still there when you come back. Projects without the file look the same as before.

## A page that only runs on the computer

Any of the addresses can be a server on the project's own computer:

```json
{
  "title": "Aglit World",
  "environments": {
    "staging": "https://staging.example.com/play/",
    "production": "http://localhost:8781/"
  }
}
```

Nothing is published. In the Production Console, people who can open that computer see the page, and Aglit carries it over the same encrypted connection as the rest of the Console. For anyone else than the computer's owner, the project must belong to the computer's team. Everywhere else, a localhost address is left out of the menu.

- The server must send the header `Aglit-Page: allow` with every answer. Without it Aglit refuses, so a project file cannot expose some other service on the computer.
- Aglit only reads: pages, scripts, images and other files. Forms that send data and live connections (WebSockets), such as multiplayer, do not work this way.
- Send an `ETag` with each file. Your browser then keeps files and only downloads the ones that changed.
- One file can be at most 16 MB. The computer must be on and the server running.
- There is no link to copy or open in a new tab. The page only opens inside the Console.

## Buttons

- **Full screen** hides the rest of the Console. Press the button again, or Escape, to return.
- **Reload** restarts the page.
- **Open in a new tab** and **Copy link** use the address of the environment you are looking at. Anyone you send it to still needs their own access to that address.

## Let an agent use a live project page

In a chat on the project's source computer, the owner can choose **Project → Agent control → Allow this view**. This lets the chat read the page and make changes, including clicks that submit forms. **Stop control**, switching away from the Project tab, reloading the pane or hiding the browser tab disconnects it. Actions already sent may still take effect.

Agents with the standard system tool can use `p1_system` with `action: project_page`. Choose `operation: snapshot` to read text and controls, or `inspect`, `click` or `type` with a unique CSS selector. Typing replaces the field with `text`. Never enter secrets. For `evaluate`, supply JavaScript in `code`. The viewer reviews the code and chooses **Run once** for each request. JavaScript can access the project's data. Disconnecting does not undo code already run.

The localhost loader handles these commands directly. An HTTPS project can also opt in without proxying its traffic. The Console sends `aglit-project-probe` to the configured origin on load. Check the exact parent window and trusted Console origin, then reply `aglit-project-ready` on the supplied MessagePort. After viewer consent, handle `aglit-project-control` requests on fresh ports and return a JSON string. Allow only operations appropriate to that project. Frame navigation ends consent. The agent has no access to other tabs or the desktop. The snapshot describes the page and is not a pixel capture.

## Rules

- Give a title and either `url` or `environments`. Other fields are refused. The title has at most 80 characters.
- Every URL must use HTTPS, or be `http://localhost` with a port from 1024 up, and cannot contain credentials. An HTTPS site must allow itself to be framed.
- Aglit does not host the page. Run it on the project's computer, publish it with the project's own Pipeline, or point the URL at a server your team can reach.
- The URL is only an address. It gives the page no access to the chat, the device or your Aglit account, and it gives viewers no access to the page if the page needs its own sign-in.
- The page may use sound, full screen, game controllers and mouse capture. It cannot use the camera or microphone, or move the Console to another address.
- The file is read from the project folder when the project is listed or opened, and when a chat loads. Reload the Console after changing it. If the file is wrong, the switch does not appear and the computer's log says why.

## Related

- [The screen](screen.md)
- [Projects](projects.md)
- [Project dashboard definitions](project-dashboards.md)
