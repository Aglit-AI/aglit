<p align="center">
  <a href="https://aglit.ai">
    <img src="docs/readme/banner.png" alt="Aglit" width="100%">
  </a>
</p>

<h1 align="center">Aglit AI · Run your computers through your agent</h1>

<p align="center">
  <strong>Start with Claude, Grok or Codex.</strong> Ask your agent to set up Aglit, connect your computers and get to work.<br>
  Follow progress from your phone or browser, approve requests and take control when you need to.
</p>

<p align="center">
  <a href="#start-with-your-agent"><b>Start with your agent</b></a>
  &nbsp;·&nbsp;
  <a href="https://aglit.ai/docs"><b>Docs</b></a>
  &nbsp;·&nbsp;
  <a href="https://console.aglit.ai"><b>Console</b></a>
  &nbsp;·&nbsp;
  <a href="#self-host-on-your-tailnet"><b>Self-host</b></a>
  &nbsp;·&nbsp;
  <a href="#development"><b>Development</b></a>
  &nbsp;·&nbsp;
  <a href="https://aglit.ai"><b>Website</b></a>
</p>

## Start with your agent

Aglit is agent-first. The easiest way to get started is to open Claude Code,
Grok, or Codex with terminal access on the Mac or PC you want to connect.
Paste this into the chat.

```text
Set up Aglit on this computer. Read https://aglit.ai/docs/index.md
and https://aglit.ai/skill.md. If Aglit is already installed, use it.
Otherwise, install it for this operating system and run guided setup.
Pause for me to sign in, choose a provider and approve permissions.
Run aglit status --json, summarize what’s ready and open the Console.
```

Keep using the same chat to get work done. For example, once your computers
are connected, ask your agent to compare them.

> Check the Chrome version on each of my online computers. Give me a table
> with the computer name, operating system and browser version. Flag any
> computers you couldn’t reach. Don’t install or update anything.

Your agent handles the commands and collects the results. You decide which
computers to connect and whether to enable Remote Control and Project Sync.

[Install manually](#use-the-hosted-service) · [Connect another agent](#use-aglit-from-your-coding-agent) · [Open the Console](https://console.aglit.ai)

<p align="center">
  <a href="https://aglit.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/readme/hero-console-mobile-dark.webp">
      <img src="docs/readme/hero-console-mobile.webp" alt="The Aglit Console in a browser and the Aglit phone app, side by side on the same live Mac desktop. The Console shows its top bar, the streamed screen, the new-chat composer and agent chats, one of them working in Chrome; the phone shows the same desktop above its composer." width="100%">
    </picture>
  </a>
</p>

<p align="center">
  <a href="#get-started"><img alt="Runs on macOS and Windows" src="https://img.shields.io/badge/runs%20on-macOS%20%7C%20Windows-111111?style=flat-square"></a>
  <a href="#from-your-phone"><img alt="Phone app for iOS and Android" src="https://img.shields.io/badge/phone-iOS%20%7C%20Android-111111?style=flat-square"></a>
  <a href="#use-aglit-from-your-coding-agent"><img alt="Works with Claude, GPT, Grok, Gemini and any other model" src="https://img.shields.io/badge/works%20with-Claude%20%7C%20GPT%20%7C%20Grok%20%7C%20Gemini%20%7C%20any%20model-111111?style=flat-square"></a>
  <a href="#self-host-on-your-tailnet"><img alt="Self-host on Tailscale" src="https://img.shields.io/badge/self--host-Tailscale-111111?style=flat-square"></a>
  <a href="#license"><img alt="License: AGPL-3.0 core, Apache-2.0 clients, Aglit Enterprise License for ee/" src="https://img.shields.io/badge/license-AGPL--3.0%20%2F%20Apache--2.0%20%2F%20Enterprise-111111?style=flat-square"></a>
</p>

## Documentation

The full guide lives at **[aglit.ai/docs](https://aglit.ai/docs)**.

| Topic | What it covers |
| --- | --- |
| [Your first week](https://aglit.ai/docs#your-first-week-with-aglit) | Install, sign in, turn on Remote Control, try it from your phone |
| [Initialize a device](https://aglit.ai/docs#initialize-a-device) | Install on Mac or Windows, set up a computer, use Aglit from your coding agent |
| [Mobile app control](https://aglit.ai/docs#mobile-app-control) | Control computers from the iOS and Android app |
| [Phones and connected equipment](https://aglit.ai/docs#phones-and-connected-equipment) | Register and control iPhones, Android phones and other devices |
| [Shared project folders](https://aglit.ai/docs#shared-project-folders) | Keep one project in sync across the team's computers |
| [Project wikis](https://aglit.ai/docs#project-wikis) | Shared notes for a project |
| [Creating pipelines](https://aglit.ai/docs#creating-pipelines) | Build and release pipelines that run on your own devices |
| [Command reference](https://aglit.ai/docs#command-reference) | Every `aglit` command: devices, teams, chats, tasks, approvals and more |
| [Self-hosting](https://aglit.ai/docs#self-hosting) | Run your own Aglit server |

## Why Aglit

Give your agent a task in plain language. It can find the right computer,
delegate work to agents on other machines, wait for them to finish and bring
the results back to your chat.

Aglit combines those agents with an open-core remote desktop. Your team can
watch the work live, answer an approval from a phone, or take over a shared
Mac or Windows PC. You can use Claude, GPT, Grok, Gemini, a local model or
your own model endpoint.

<table>
  <tr>
    <td width="33%" valign="top">
      <h3>One workspace, every machine</h3>
      <p>Macs, Windows PCs and phones sit side by side. Open any of them from a laptop, a phone or a browser tab.</p>
    </td>
    <td width="33%" valign="top">
      <h3>Multiplayer, with agents</h3>
      <p>Agents work on the team's machines. A teammate can watch the live desktop, take control, fix what's stuck and hand it back.</p>
    </td>
    <td width="33%" valign="top">
      <h3>Your machines, your rules</h3>
      <p>Files and apps stay on the machines you connect, and each one checks access itself. Agents send what they need to the model provider you choose. Use the hosted service or run the server on your own tailnet.</p>
    </td>
  </tr>
</table>

Teams use Aglit to:

- give an AI agent its own computers to work on (computer use on real desktops), with a person able to watch and take over
- replace TeamViewer or AnyDesk for the team's shared Macs and Windows PCs
- run the same browser or desktop task on many Macs and PCs at once
- control several remote computers from Claude Code, Codex, Gemini CLI, Grok or any other coding agent
- run shell commands on the team's computers without opening ports

## What you can do

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Connect a computer in minutes</h3>
      <p>Paste one command on a Mac or Windows PC, sign in and turn on Remote Control. The computer then opens in the Console and on your phone.</p>
      <img src="docs/readme/console-setup.webp" alt="The Console's Connect your first computer screen, with the install command and three setup steps" width="100%">
    </td>
    <td width="50%" valign="top">
      <h3>From your phone</h3>
      <p>Open results, answer approvals, or jump into a computer from the Aglit app for <a href="https://apps.apple.com/app/id6754395814">iPhone and iPad</a> or <a href="https://play.google.com/store/apps/details?id=ai.aglit.mobile">Android</a>.</p>
      <p align="center">
        <img src="docs/readme/mobile-stream.webp" alt="The phone app showing a Mac's live desktop full screen, with Take control and the device controls" width="46%">
      </p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Take over any shared computer</h3>
      <p>Remote desktop in the browser: watch a team Mac or Windows PC live, then click, type and take control from your laptop, phone or browser.</p>
      <img src="docs/readme/desktop-stream.webp" alt="The full-screen remote desktop viewer showing a live Mac desktop, with the remote control toolbar along the bottom" width="100%">
      <h3>Work alongside your agents</h3>
      <p>Agents work on the team's machines. When one pauses, anyone on the team can step in, fix it and hand it back.</p>
    </td>
    <td width="50%" valign="top">
      <h3>From your terminal</h3>
      <p>The <code>aglit</code> CLI sends work to many computers, waits for results and tells you when one needs a person.</p>
      <p>
        <code>aglit employees list</code><br>
        <code>aglit chats send --employee EMPLOYEE_ID --message "Summarize this week’s activity."</code><br>
        <code>aglit chats wait --any --all-employees</code><br>
        <code>aglit ssh DEVICE_ID --command "hostname"</code>
      </p>
      <p>See the <a href="https://aglit.ai/docs#command-reference">command reference</a>.</p>
    </td>
  </tr>
</table>

### Follow progress across the team

When several agents work in parallel, completion notifications show who finished
each task, what they found, and a preview of the result. You can follow the work
without opening each chat.

<p align="center">
  <a href="docs/readme/team-progress.png"><img src="docs/readme/team-progress.png" width="300" alt="Notifications from Miki, Mike, Eglit and Iris showing completed Berkeley tasks, summaries and image previews"></a>
  <br>
  <sub>Aglit Staging · Four agents report progress on Berkeley buildings in Aglit World.</sub>
</p>

### More features

| Feature | What you get |
| --- | --- |
| [**Shared project folders**](https://aglit.ai/docs#shared-project-folders) | One project, open on every team computer and in the phone app's Files |
| [**Project wikis**](https://aglit.ai/docs#project-wikis) | Markdown pages in `.aglit/wiki/`, shown in the project's Wiki tab |
| [**Pipelines**](https://aglit.ai/docs#creating-pipelines) | Build and release pipelines that run on your own devices, defined in `.aglit/pipelines.yaml` |
| [**Phones and connected equipment**](https://aglit.ai/docs#phones-and-connected-equipment) | Register iPhones, Android phones, and printers or other equipment with a control app, then view and control them |
| [**Private SSH**](https://aglit.ai/docs#command-reference) | `aglit ssh` reaches a team computer over its private tunnel |
| [**Approvals**](https://aglit.ai/docs#command-reference) | Tool approvals and questions from agents reach you in the Console and on your phone |

## How it works

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme/how-it-works-dark.svg">
    <img src="docs/readme/how-it-works-light.svg" alt="You and your team use a laptop, phone or browser. Aglit handles sign-in, teams, device verification and an encrypted relay, hosted at aglit.ai or self-hosted on your tailnet. It connects you to your team's Macs, Windows PCs and phones, where agents do the work." width="100%">
  </picture>
</p>

1. **Ask your agent to connect a computer.** Sign in and approve the access you want to grant.
2. **Describe the outcome.** Your agent can work on one machine or split the task across several and collect the results.
3. **Follow along from anywhere.** Open the Console or phone app to check progress, answer requests or take control.

## Get started

[Ask your agent to handle setup](#start-with-your-agent) or follow the manual steps below.

### Use the hosted service

Install Aglit on each computer you want to reach. Remote Control supports
Apple silicon Macs running macOS 14 or later and x64 PCs running Windows 10
or later. Intel Mac and Linux (x64 and ARM64) builds are in development
and unavailable through the public installer.

After installation, use `aglit` for setup, `aglit status` to check the
computer, `aglit console` to open the Console and `aglit update` to update.

**Apple silicon Mac** (Terminal):

```sh
curl -fsSL https://aglit.ai/install.sh | sh
```

**Windows x64** (PowerShell, as your regular user):

```powershell
irm -UseBasicParsing https://aglit.ai/install.ps1 | iex
```

During setup, choose **Sign in to Aglit** and turn on **Remote Control**. Then
open the same account from the Aglit phone app or <https://console.aglit.ai>.
The full guide is at <https://aglit.ai/docs>.

### Use Aglit from your coding agent

Setup adds the Aglit skill to Claude Code and Codex when detected. Restart
the agent to load it. For Grok, Gemini CLI or another agent with terminal
access, ask it to read [the same skill](https://aglit.ai/skill.md).

To add the skill yourself, without running setup, use the
[skills](https://github.com/vercel-labs/skills) installer:

```sh
npx skills add Aglit-AI/aglit-skill
```

The skill's source is at <https://github.com/Aglit-AI/aglit-skill>.

### Self-host on your tailnet

Run your own self-hosted Aglit server inside your [Tailscale](https://tailscale.com)
network (your tailnet), and sign in with Tailscale. You need no public domain, reverse proxy,
wildcard DNS, or Apple, Google or other sign-in account. Each computer serves
itself at its own tailnet name, such as `https://my-laptop.your-tailnet.ts.net:9443`.

**Preview:** the server package is not on npm yet, so step 3 needs a server built from
this repository, and Node.js 24 on Linux or macOS. See [packages/server](packages/server/README.md).

1. In the Tailscale admin console, turn on MagicDNS and HTTPS certificates.
2. Sign in to Tailscale on the server and on every computer and phone you will use.
3. On the server, with the Aglit CLI installed:

   ```sh
   aglit server init local      # choose Tailscale, then the tsidp sign-in preset
   aglit server validate local
   aglit server start local
   ```

The wizard runs a private [tsidp](https://github.com/tailscale/tsidp) identity
for sign-in and writes a profile like
[`examples/self-host/tailscale.env.example`](examples/self-host/tailscale.env.example).
`aglit server --help` covers the one tailnet policy step it needs.

### Free for one person, paid for teams

Aglit is open core: the core is AGPL-3.0, the CLI and SDK are
Apache-2.0, and the team features in `ee/` use the Aglit Enterprise License.
One person can use it on up to five devices for free.
Teams pay per seat.

## Development

```sh
pnpm install
pnpm run dev
```

You need Node.js 24 and pnpm 12. `pnpm run dev` stops whatever is already listening on the
development ports it uses.

<details>
<summary><b>Linux</b>: build tools and window utilities</summary>
<br>

```sh
sudo apt install -y build-essential python3 make g++ pkg-config libxtst-dev libpng++-dev wmctrl x11-xserver-utils
```

</details>

<details>
<summary><b>Windows</b>: build in WSL</summary>
<br>

Windows builds run in WSL. Keep the checkout on the Linux filesystem and
install `build-essential python3 make g++ pkg-config` there.

</details>

### Repository layout

| Path | What it is |
| --- | --- |
| `packages/desktop-app` | Desktop app for Mac and Windows, with its local API |
| `packages/mobile-app` | iOS and Android app (React Native) |
| `packages/runtime-ui`, `packages/shared-ui` | The Console UI, shared by the phone app and the browser |
| `packages/web-app` | Website and Console |
| `packages/public-api` | Account, team and device relay service |
| `packages/server` | Self-hosted server: Console, API, sign-in and device routing |
| `packages/cli`, `packages/sdk`, `packages/types` | Command line, SDK and API types |
| `packages/chrome-extension` | Browser control on connected computers |
| `packages/pipeline-app` | Device-run build and release pipelines |
| `examples/` | Self-hosting samples |

## Contributing

Issues and pull requests are welcome. Every outside contribution needs a signed
[contributor license agreement](CLA.md). Start with
[CONTRIBUTING.md](CONTRIBUTING.md).

## Security

Report vulnerabilities privately through GitHub's **Report a vulnerability**
button on this repository, not in public issues. See [SECURITY.md](SECURITY.md).

## License

Aglit is open core:

| Path | License |
| --- | --- |
| Everything not listed below (the core) | [AGPL-3.0-only](LICENSE) |
| `packages/cli`, `packages/sdk`, `packages/types`, `packages/crypto`, `packages/public-api-client` | [Apache-2.0](packages/cli/LICENSE) |
| `ee/` (team features: invitations, members, roles, squads, access for other people) | [Aglit Enterprise License](ee/LICENSE) |

One person on up to five devices is free, including self-hosted. A second person starts a 30-day team trial, then each person needs a seat. The hosted service is also covered by the [Terms of Service](https://aglit.ai/terms/). Details are in [LICENSE](LICENSE). Earlier commits stay under the license files in that commit: before December 21, 2026 this code was proprietary, and the licenses above do not apply to those versions. "Aglit" and the Aglit logo are trademarks of Aglit Labs ([TRADEMARKS.md](TRADEMARKS.md)).

<p align="center">
  <a href="https://aglit.ai"><img src="docs/readme/logo.png" alt="Aglit" width="40" height="40"></a>
  &nbsp;&nbsp;
  <a href="https://github.com/Aglit-AI/aglit"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/github-dark.svg"><img src="docs/readme/github-light.svg" alt="Aglit on GitHub" width="40" height="40"></picture></a>
</p>

<p align="center">
  <a href="https://aglit.ai">aglit.ai</a>
  &nbsp;·&nbsp;
  <a href="https://aglit.ai/docs">Docs</a>
  &nbsp;·&nbsp;
  <a href="https://console.aglit.ai">Console</a>
  &nbsp;·&nbsp;
  <a href="https://github.com/Aglit-AI/aglit">GitHub</a>
  &nbsp;·&nbsp;
  <a href="https://www.youtube.com/@aglit-ai">YouTube</a>
</p>
