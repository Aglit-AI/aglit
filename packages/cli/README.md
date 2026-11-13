# Aglit Computer Use

Connect your devices to Aglit so AI can work across them. Start with a laptop
or desktop, then connect phones and use compatible integrations to control
equipment such as 3D printers and robots.

## Quick start

On an Apple silicon Mac or Windows x64 PC with Node.js 22 or later, run:

```sh
npm install -g @aglit-ai/cli
aglit init
```

If the CLI is already installed, run `aglit init` to start setup. Follow the
prompts to name the computer, choose an AI provider, and grant local
permissions. Aglit installs Desktop if needed and opens it when setup finishes.
An Aglit account is optional for local use.

On Windows, use Command Prompt. If PowerShell blocks the script wrappers, use
`npm.cmd install -g @aglit-ai/cli` and `aglit.cmd init`.

## Control this computer with AI

Use Aglit Desktop to let your AI provider work with apps on this computer.
Run `aglit ui` to reopen Desktop or `aglit browser setup` to set up the Chrome
extension for browser control.

## Open the web Console and control other devices

Run `aglit web` to open Aglit in your browser using your signed-in Desktop
account. This shortcut requires a registered computer and locally approved
Anywhere Access. In Console, use the device selector to open and control
another computer you’re authorized to access.

To make another supported computer available remotely, run `aglit init` on
that computer, sign in, and approve Anywhere Access there.

## Share projects and run pipelines

- Use `aglit projects init` to register the current folder and sync it across your devices.
- Use `aglit teams list` to see your teams. Invite a teammate with `aglit teams invite EMAIL --team TEAM_ID`.
- Use `aglit pipelines list` to see pipelines and `aglit pipelines devices` to see their available computers.

## Manage this installation

- `aglit status` shows the local installation and connection status.
- `aglit update` installs an available update without closing active chats or screen capture. A running Desktop keeps its current version until its next normal launch; the CLI updates immediately.
- `aglit uninstall` removes the runtime and its local Aglit profile, including its history. Run `npm uninstall -g @aglit-ai/cli` afterward to remove the CLI.
- `aglit --help` lists all commands and options.

[Aglit AI Terms of Service](https://aglit.ai/terms/)
