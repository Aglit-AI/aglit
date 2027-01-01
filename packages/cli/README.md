# Aglit Computer Use

Aglit lets you control your Macs and Windows PCs from a phone or any browser,
and hand work to AI employees that run on those computers. Share computers with
your team and pick up the same chats from anywhere.

Aglit is open core. The source is at
[github.com/Aglit-AI/aglit](https://github.com/Aglit-AI/aglit).

Remote Control supports Apple silicon Macs running macOS 14 or later and
x64 PCs running Windows 10 or later. Browser control uses Google Chrome.
The installer includes the command-line tools you need.

Intel Mac and Linux (x64 and ARM64) builds are in development and unavailable
through the public installer. The same commands work on both supported platforms.
Run `aglit` for setup, `aglit status` to check the computer, `aglit console`
to open the Console and `aglit update` to update.

The CLI is licensed under the [Apache License 2.0](./LICENSE). Use of Aglit customer applications and services is also subject to the [Aglit Terms of Service](https://aglit.ai/terms/).

## Get started

1. **Install Aglit on the computer you want to use.** On a Mac, open Terminal
   and run `curl -fsSL https://aglit.ai/install.sh | sh`. On Windows, open
   PowerShell as your regular user (not Administrator) and run
   `irm -UseBasicParsing https://aglit.ai/install.ps1 | iex`. If you prefer
   not to use a terminal, download Aglit Setup from
   [aglit.ai/download](https://aglit.ai/download/).
2. **Finish guided setup.** Choose **Sign in to Aglit**. To allow incoming control,
   approve **Remote Control** on that computer and grant the requested screen permissions. Run
   `aglit` to resume setup at any time. [Set up or edit this computer](#set-up-or-edit-this-computer)
   explains each step.
3. **Open the Console.** When **Remote Control connected** appears, setup opens
   the Console in your browser. Run `aglit console` to open it again. If you
   sign in to the Console before any computer is set up, it shows the same
   steps and opens your computer as soon as setup finishes.

   <img src="docs/console-setup.webp" alt="The Console's Connect your first computer screen, with the Mac install command and the three setup steps" width="720">

4. **Start a chat.** Type a request in the box at the top of the Console. Use
   **Employee** and **Project** to choose who does the work and in which
   folder. Each chat opens in its own window, so several can run at once.
   Select **Open desktop** in a chat to watch the computer live and take control.

   <img src="docs/console-workspace.webp" alt="The Aglit Console over a live view of a Mac showing a Wikipedia article, with two finished chats in front" width="720">

5. **Continue on your phone.** Install the Aglit app and sign in with the same
   account. **Recent chats** lists your conversations so you can continue any
   of them. See [Mobile app control](#mobile-app-control).

   <img src="docs/phone-recent-chats.webp" alt="The Aglit phone app showing Recent chats with five conversations" width="300">

## Your first week with Aglit

**Start on your computer.** Follow [Get started](#get-started). You can select
**Choose a model later** during setup and add an AI provider afterwards with
`aglit models setup`.

**Try it from your phone.** When you’re ready, follow [Mobile app control](#mobile-app-control).
Open a blank document on your computer, then use your phone to type a few words
in it. Later in the week, try a task you’d normally need to return to your desk for.

**At the end of the week**, decide whether you use remote access often enough
to keep it. New accounts get 30 days of Remote Control from signup. The account
trial doesn’t automatically start a subscription. After the trial, Anywhere
Access requires Pro. Local personal use stays free. AI usage is billed separately.

## Initialize a device

### Install Aglit

**Apple silicon Mac** — Press Command + Space, type **Terminal** and press
Return. Paste this line and press Return.

```sh
curl -fsSL https://aglit.ai/install.sh | sh
```

**Windows x64** — Open Start, type **PowerShell** and open it as your regular
user (not Administrator). Paste this line and press Enter.

```powershell
irm -UseBasicParsing https://aglit.ai/install.ps1 | iex
```

Run the command once on the computer you want to control. It installs the
Aglit CLI and the software that runs on that computer, then starts guided setup.
Keep the terminal open until setup finishes. If the terminal cannot find `aglit`
afterward, open a new terminal. To use an installer instead, download Aglit
Setup for Mac or Windows from [aglit.ai/download](https://aglit.ai/download/).

Aglit checks for updates automatically while running. If a VM is starting or
running, Aglit waits for it to shut down normally before updating. If Aglit
cannot confirm VM activity, it defers the restart. You can leave the VM running.

On Windows, if an older npm install says PowerShell has disabled scripts,
use the explicit launcher to update (`aglit.cmd update`, `aglit-dev.cmd update`,
or `aglit-staging.cmd update`). Once updated, run the same `.cmd` launcher with
`status` once to repair the old shim. You do not need to change the execution policy.

### Set up or edit this computer

The tray and `aglit init` offer **Enable Remote Control** and **Enable Project Sync**.
Both default to yes on first setup. Press Enter to keep each saved choice.
To control other computers without letting them control this one, choose **No**
when asked to allow remote control of this computer. You can also run
`aglit init --remote-control off --project-sync off`. Choose `--project-sync on`
if you want to sync team projects. The client skips local model selection,
screen permissions and Chrome extension setup. The web Console lists your own
computers. To share a project, both participants must enroll their computers
on the same team and use the signed project connection. Signing in to the
website alone does not authorize a shared connection.
Each flag accepts `on` or `off`. Enabling access requires local approval.
Turning off sync closes shares and mounts and keeps the files.

```sh
aglit init
```

Run `aglit`, `aglit init` or `aglit setup` to start or resume. Use the arrow
keys to choose and Enter to confirm. Choose **This computer** to continue
with the steps below. For a virtual machine, select a guest OS instead, or
run `aglit setup --os linux`, `aglit setup --os macos` or `aglit setup --os windows`
on a supported host. See `aglit vm --help` for requirements.

1. Choose **Sign in to Aglit**. Choose **Remote Control** and **Project Sync** separately.
   To enable incoming control, approve the local system dialog. Only you and the
   teammates you invite can control this computer, and remote session traffic
   is end-to-end encrypted.
   Only choose a company server if your team gave you its HTTPS address.
2. When asked, keep the suggested computer name or enter your own. Choose an AI provider
   or select **Choose a model later**. You can run `aglit models setup` later.
3. On Mac, permissions can appear before or after the name prompt. Screen
   Recording lets Aglit see the screen. Accessibility lets it use the keyboard
   and mouse. Return to Terminal after each approval. If macOS asks you to quit
   and reopen, run `aglit init` again.
4. Follow the Chrome extension instructions and keep Chrome open until it connects.
   Setup still finishes if Chrome is not ready; run `aglit browser setup` later.

Look for **Client enrolled. Remote Control is off.** or **Remote Control connected**.
Run `aglit status` to check. Guided setup opens the Console in your browser. Run `aglit console` to reopen it.

### Set up with an AI agent

Give your agent this prompt:

```text
Help me set up Aglit on this computer. Read https://aglit.ai/docs/index.md. Run aglit if it is already installed. Otherwise, use the installer for my operating system. Let me handle account sign-in, the Remote Control approval, provider selection, and permission prompts. When setup is complete, run aglit status --json and summarize what is configured.
```

### Use Aglit from your coding agent

Setup adds an Aglit skill for Claude Code and Codex when they are on the
computer. It teaches them to install Aglit, run guided setup and point you to
the Console or the phone app. Restart the agent after setup to load it. Running
`aglit` again updates the skill. A skill file you wrote yourself is never
replaced. Other agents can read it at https://aglit.ai/skill.md.

## Mobile app control

Use the Aglit app for [iPhone and iPad](https://apps.apple.com/app/id6754395814)
or [Android](https://play.google.com/store/apps/details?id=ai.aglit.mobile)
to view and control an enrolled computer. On your phone, search for **Aglit AI**
in the App Store or Google Play.

1. Set up Aglit on the computer you want to control. Sign in, enable
   **Remote Control**, and approve the device verification prompts.
2. Sign in on your phone with the same Aglit account. Select the team and
   computer you have access to, then open a chat on that computer.
3. Tap **Open desktop** to see the live stream. Open the viewer full screen
   and tap **Take control** if prompted. Use touch gestures and the viewer
   keyboard to interact with the computer. Keep it online while you work.

## Phones and connected equipment

### Register a device in production

1. Set up Aglit Computer Use on the computer that will own the device. Run
   `aglit init`, sign in to the hosted Aglit service and enable **Anywhere
   Access** if the device will be controlled from another computer. Approve
   the local access request and any device verification prompt.
2. In [Teams](https://console.aglit.ai/?settings=teams), verify the computer belongs to
   the intended production team. If it appears under Personal Team, a team
   administrator can move it from Teams. Already enrolled computers can keep
   their current setup. Inside a VM, use the CLI for the same enrollment shown
   in the Console. Check the computer and team with `aglit status --json`
   before attaching anything.
3. Connect the phone, start the simulator, or open the equipment's control
   app. For simulators running on the physical host of a VM, configure the
   host-to-guest connection before discovery. The owning computer must stay
   awake and connected while viewers use the device.
4. Attach the device using the production `aglit` CLI on the owning computer.
   For a phone or simulator, use [discovery and registration](#register-and-verify-either-phone).
   For a printer or other control app, use the [Device SPI](#device-spi).
   In the [production Console](https://console.aglit.ai/), open a chat with
   that employee, select the device, and verify video and input.

Use `aglit-staging` for Staging and `aglit-dev` for Dev. Each CLI uses its own
enrollment and attached devices. A managed guest's own CLI can register devices
when both it and its running Computer Use runtime support the device commands;
use the Console device settings if the installed guest CLI is older.

### Control an iPhone or Android phone

#### iPhone and iPad

1. Use a Mac with Aglit's iPhone bridge and its signed **Aglit iPhone Video**
   helper installed. On the Mac, grant that helper **Camera** access for USB
   display capture. If it has never requested access, run the installed launcher
   from the Mac desktop session and approve the prompt.

   ```sh
   "$HOME/Library/Application Support/Aglit AI/host-ios-bridge/iphone-video-capture" --authorize-capture
   ```

   Input requires the Mac's iOS developer tools, its local USB developer tunnel,
   the bridge's Appium/XCUITest driver, and a compatible, signed WebDriverAgent
   runner on the phone or tablet. Have the host administrator provision these
   before registering the phone. The runner's signing profile must include the
   target device and its bundle ID must match the bridge configuration.
   Use pymobiledevice3 11.20.0 or a newer qualified version for recent iOS
   releases. The bridge installer accepts the executable path in
   `PYMOBILEDEVICE3_BIN`. If video works and the device refuses control,
   the host administrator can reconnect the USB developer tunnel after updating
   the client.
   [WebDriverAgent signing and provisioning](https://appium.github.io/appium-xcuitest-driver/latest/getting-started/provisioning-profile/),
   [pymobiledevice3 RSD compatibility fix](https://github.com/doronz88/pymobiledevice3/releases/tag/v11.20.0)
2. Connect the unlocked phone with a USB data cable. Select the device in
   Finder and complete the trust prompts on both the Mac and the phone.
   [Apple's USB trust instructions](https://support.apple.com/en-us/109054)
3. Pair the device in Xcode's device manager and enable Developer Mode on the
   phone. Complete Apple's restart and confirmation prompts, then unlock the
   phone. Enable **UI Automation** in the phone's Developer settings if your
   iOS version exposes that switch.
   [Apple's Developer Mode instructions](https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device/)
4. In the Console, open **Employee Settings → Devices** for the owning
   employee. Select the phone under **Phone or existing simulator**, then choose
   **Add device**. You can also register it with the CLI commands below.

Video and input use separate services. If video plays and the phone ignores
input, keep the phone unlocked and check Developer Mode and bridge control
readiness on the host. The first control action can start XCTest. If the phone
displays **Enter iPhone Passcode for “XCTest”** with **Enable UI Automation**,
enter the passcode directly on the phone while that prompt is open. Once it
closes, try a new harmless tap and verify the phone responds. If the prompt keeps
returning, have the host administrator check the USB developer tunnel and
WebDriverAgent session for that phone. Aglit keeps a healthy control session
available while idle and across viewer reconnects. iOS can require fresh
approval after a phone restart, a lost USB connection, or the end of its
automation session.

#### Android

1. Install [Android SDK Platform-Tools](https://developer.android.com/tools/releases/platform-tools)
   on the host. Aglit uses the host's authorized Android Debug Bridge (ADB)
   connection and a compatible Aglit-configured scrcpy encoder for live video.
   If the host can see the phone but the stream cannot start, check the
   encoder installation on that host. With Aglit source available, run
   Aglit's checksum-verified installer from the source root.

   ```sh
   node packages/desktop-app/scripts/android/install-video-server.cjs
   ```
2. Turn on **Developer options → USB debugging** on the phone. Connect it with
   a USB data cable, unlock it, and accept the debugging key for the host.
   Run `adb devices -l` on the host. The phone should show status `device`.
   For `unauthorized`, complete the prompt on the phone. For `offline`, check
   the cable and reconnect. [Android's ADB setup instructions](https://developer.android.com/tools/adb#Enabling)
3. In **Employee Settings → Devices**, choose the phone under **Phone or
   existing simulator** and select **Add device**, or use the CLI below. On
   Windows, check the manufacturer's USB driver if the phone is missing in ADB.

#### Register and verify either phone

Run discovery on the Aglit computer that will own the device. For a VM-backed
employee, run it inside the enrolled VM after configuring its private connection
to the physical host. In the Console, you can also use **Employee Settings →
Devices → Phone or existing simulator → Add device**.

```sh
aglit devices discover --json
```

Read these fields under `inventory`:

- `connections` reports each platform's connection status. `unconfigured`
  means this Aglit runtime needs the iOS bridge or Android ADB setup.
  `unavailable` means it has a configured connection that the discovery probe
  could not use. `ready` means the probe ran successfully. Check the device
  lists for the specific phone or simulator.
- `available` lists devices you can attach. Use the entry's Aglit `deviceId`
  exactly as printed. A booted simulator on a physical host appears here only
  after the enrolled VM can discover it through its own connection.
- `devices` lists the computer and its existing assignments. If `available`
  is empty, check here for a device you already attached. An `offline`
  simulator needs to be started before you can use its viewer.

Register a candidate and confirm that the same ID appears in the saved
assignments:

```sh
aglit devices register DEVICE_ID --json
aglit devices attached --json
```

In the attachment response, find the registered ID under the owning employee’s
`employees[].devices` array. This confirms the saved assignment. Use a fresh
discovery result to check live availability before opening the viewer.

In the Console, open a chat with the owning employee, choose the attached
device from the viewer's **Device** menu, and select **Take control** if
prompted. Use the account that owns the enrolled computer for physical phones
and app-backed devices. On compatible releases, a host administrator can share
specific simulators with people who already have access to that computer.
Registration saves the assignment. The viewer enforces the computer's access
policy separately.
Confirm a live picture, tap a control, type in an empty field, and drag on a
scrollable screen. Each action should visibly affect the phone or simulator.
If an input times out, check the live screen before sending it again. A delayed
action may still take effect. If device controls reconnect, wait for the live
viewer and try a new action. The Console does not replay the rejected input. If
iOS requests XCTest approval, complete the prompt on the original iPhone,
then try a new action.
Use `aglit devices detach DEVICE_ID` to remove the assignment.

#### iOS Simulator and Android Emulator

Create or choose a simulator in Xcode or Android Studio and start it on its host
before opening the viewer. A VM-backed employee needs a private connection from
its VM to the simulator's original host. Have the host administrator configure
that connection before you register a simulator for a shared team.

For an iOS simulator, boot it in Xcode on the Mac that hosts it. Install the
[idb client and companion](https://fbidb.io/idb/installation/) on that Mac. Set
`AGLIT_IOS_SIMULATOR_IDB_PATH` for the Aglit iOS bridge to the absolute path of
the installed `idb` client. Set `AGLIT_IOS_SIMULATOR_COMPANIONS` to a JSON
object mapping the simulator's uppercase UDID to its running
`idb_companion` endpoint, a private Unix socket or a loopback
`127.0.0.1:PORT` address. Without a configured companion the simulator can
be view-only. For an Android emulator, boot an existing Android Virtual Device
in Android Studio and confirm it shows status `device` in the host's
`adb devices -l` output. Register the simulator or emulator using its Aglit
`deviceId` and verify the same three inputs. For guest-host setups, configure
the guest to reach the intended host's iOS bridge or ADB service through the
existing private transport. On a compatible simulator-only iOS bridge, set
`AGLIT_HOST_IOS_BRIDGE_BIND` to the host-side VM interface,
`AGLIT_HOST_IOS_BRIDGE_GUEST_ADDRESS` to the enrolled guest's private address,
and `AGLIT_IOS_SIMULATOR_ALLOWED_UDIDS` to the exact IDs to share. Provision the
same `AGLIT_HOST_IOS_BRIDGE_TOKEN` in the host and guest's private configuration.
On a Mac without an existing Aglit iOS bridge, the administrator can install the
simulator-only bridge from an Aglit source checkout with these settings.

```sh
node packages/desktop-app/scripts/iphone/install-host-ios-device-bridge.js --simulators-only
```

For Android, set `AGLIT_ANDROID_ADB_HOST` to the private ADB endpoint and
`AGLIT_ANDROID_ADB_PATH` to the installed ADB client if it is outside the usual
paths. Install the configured scrcpy encoder where Aglit runs the viewer's
capture service. Keep ADB off public networks.

To share a dedicated simulator on a compatible Desktop build, the host
administrator creates `shared-simulators.json` in the enrolled computer's
private Desktop profile. For a standalone production CLI installation on
macOS, the profile is `~/Library/Application Support/Aglit Computer Use/profile`.
Save a JSON array of the exact Aglit `deviceId` values from
`aglit devices discover --json`. Give only the Desktop OS user access to the file
(`chmod 600` on macOS), then restart Desktop through its normal launcher.

Only assigned iOS simulators and Android emulators on that computer are
eligible. Existing Desktop access determines whether a viewer can view or
control the simulator. The owning account performs registration and attachment
changes. To stop sharing a simulator, remove its ID and restart Desktop.
On older Desktop builds, open attached simulators using the owning account.

### Device SPI

The Device SPI lets you register a native control app as a device. Use a vendor
app such as Bambu Studio, or build a control UI and open it in a dedicated native
browser window on the host. Your app handles the actual device operations. Aglit
supplies the live viewer, access checks, pointer and keyboard forwarding, and
any toolbar actions you declare. It sends input to the exact registered window.
On macOS, Aglit may bring that window forward to deliver pointer input to controls
drawn by the app. Keep the window visible so the host can verify where input will land.

1. On the original computer, open the device's control window and run
   `aglit devices interfaces --json`. Copy its exact `app_id` and `window_id`
   from the result. The result also includes a suggested `control_interface`
   that lists the inputs Aglit can forward. On macOS, allow screen capture and
   Accessibility for Aglit Computer Use when prompted.
2. Register the exact window with the suggested control interface. Keep `--key`
   stable so re-registering a relaunched window updates the same device.

   ```sh
   aglit devices register --app com.bambulab.bambu-studio --window WINDOW_ID \
     --key bambu-studio --name "Bambu Studio" --kind printer --json
   ```

   The CLI uses the pointer and keyboard controls suggested by `devices interfaces`. `--kind` defaults to `peripheral`. Use the JSON form below to
   narrow the supported inputs or define custom toolbar actions.
3. Run `aglit devices attached --json` and select the device from the viewer's
   **Device** menu. Verify the picture and input on a harmless control, such
   as a printer's status view or an empty workspace.
4. Verify that the control app can still reach the hardware. For a Bambu printer,
   check that Bambu Studio shows the paired printer online and displays its live
   status. If Studio reports a connection error, restore the connection between
   Studio and the printer on the original host before testing hardware controls.

#### Customize a Device SPI registration

Save a descriptor like the one below as `device.json`, then run
`aglit devices register --file device.json --json`. Keep `device_key`
stable for that device on this computer. Use `printer` or `peripheral` for
`kind`. Replace the example window ID with the observed window ID.

```json
{
  "device_key": "bambu-studio",
  "display_name": "Bambu Studio",
  "kind": "printer",
  "app_id": "com.bambulab.bambu-studio",
  "window_id": "12345",
  "control_interface": {
    "inputs": ["click", "drag", "scroll", "type", "key"],
    "actions": []
  }
}
```

If the app relaunches with a different window ID, run `devices interfaces`
again and register the new window ID with the same `device_key`.

- `click`, `drag` and `scroll` forward clicks, completed drags and scrolling.
- `mouseDown`, `mouseDrag` and `mouseUp` forward a held-pointer sequence.
  Declare all three to receive individual pointer events.
- `focus` and `move` forward focus and pointer tracking where supported.
- `type`, `key` and `clipboard` forward text entry, key presses and
  clipboard updates.

Declare only inputs the window handles. When a registered app declares both
`click` and `drag`, the viewer uses completed gestures. For an adapter that
requires individual pointer events, declare the full held-pointer sequence
instead of the completed gestures. A custom toolbar action requires
`key` in `inputs` and an event with `type: "key"` and the shortcut your app
handles. For example, if your own app uses F5 to refresh its status panel, use
`{"id":"refresh","label":"Refresh status","icon":"refresh","event":{"type":"key","key":"F5"}}`
in `actions`. The icon labels the action. Your app implements the shortcut.

## Shared project folders

Register the project on the Mac that holds the original files. Run the
command with the team that should have access.

```sh
aglit repos register ./website --team TEAM_ID
```

Choose the project from the project picker. Other Macs and Windows computers
open the original folder over encrypted SMB. On iOS and Android, use **Files**
in the Aglit app. Keep the source Mac online. Edits and deletions affect
the original files, including the Git working tree shared by all clients.

### Project configuration

Place `.aglitignore` and `.aglit-config` at the project root, next to the
files you want to share. Use `.aglitignore` for exclusions on every client.
It uses Git ignore syntax. Rules in `.gitignore` only apply to Git.
Exclude local secrets before sharing.

```gitignore
/.env
/.env.*
!/.env.example
/node_modules/
```

Use the JSON file `.aglit-config` for client-specific exclusions. The
`sync.platforms` keys are `darwin`, `win32`, `linux`, `ios`, and `android`.
Use forward slashes in paths. Aglit applies these patterns after
`.aglitignore`.

```json
{
  "sync": {
    "platforms": {
      "darwin": { "exclude": ["/build/windows/"] },
      "win32": { "exclude": ["/build/macos/"] },
      "ios": { "exclude": ["/build/"] },
      "android": { "exclude": ["/build/"] }
    }
  }
}
```

Keep Git's index and lock files accessible if clients need to commit. To
keep a registered folder out of project pickers, set
`"project": { "kind": "credentials" }` in `.aglit-config`. This controls
picker visibility. Use the project's access rules to restrict shared files.

### Display your project in Aglit

To keep your app beside the chat, create `.aglit/surface.json` in the registered
project root. This file is separate from `.aglit-config`. For one page, use
a title and a URL.

```json
{
  "title": "Team dashboard",
  "url": "https://example.com/dashboard/"
}
```

For an environment switcher, replace `url` with `environments`. Include only
the environments you use. This example opens a local preview in Dev and a
hosted page in Production.

```json
{
  "title": "Team dashboard",
  "environments": {
    "dev": "http://localhost:5173/",
    "production": "https://example.com/dashboard/"
  }
}
```

1. Start the site on the project computer or use an existing HTTPS site
   that allows the Console to embed it. Aglit does not start a server or
   publish your site. Viewers still need access to the site.
2. Reload the Console, select the project in New Chat and choose **Project**.
   Switch to **Device** to see the computer and back to **Project** to resume
   the page. **Reload** restarts the embedded page.
3. If you supplied environments, choose **Dev**, **Staging** or **Prod**.
   Aglit starts with the first available environment in that order and
   remembers your choice in this browser.

If the switch is missing, check the filename and JSON. Use a title of up to
80 characters and exactly one of `url` or `environments`. Only `dev`,
`staging` and `production` are valid environment keys. Extra fields are
rejected. Use HTTPS or `http://localhost` with an explicit port of 1024 or
higher. Keep credentials and tokens out of the file. For localhost, keep
the project computer online and the server running.

**Local previews require the Production Console**, even when the environment
is named Dev. Other Consoles skip localhost entries. The server must return
`Aglit-Page: allow` on every response, including scripts and images. Set
this header only on files you intend to share. Each file can be up to 16 MB.
Use an `ETag` for caching. The local preview supports reads only. Use an
HTTPS site for form submissions or WebSockets. Viewers need access to the
computer, and team viewers also need the project to belong to that team.

## Project wikis

Put Markdown pages under `.aglit/wiki/` at the project root. Select the
project and open its **Wiki** tab. The tab reads from the selected
employee's checkout.

```text
website/
  .aglit/
    wiki/
      overview.md
      guides/
        release.md
```

Start each page with YAML front matter containing `type`, `title`,
`description`, and `tags`, then write the page body in Markdown.

```markdown
---
type: guide
title: Website releases
description: How to check and approve a website release.
tags: [website, release]
---

Start with the [project overview](../overview.md).
```

Use relative `.md` paths to link pages. The Wiki tab supports tables,
code blocks, Mermaid diagrams, and callouts such as `> [!NOTE]`.

## Creating pipelines

1. On the computer that will run the pipeline, sign in to Aglit and make
   sure it can fetch your repository and run the commands in your stages.
2. Save the [minimal pipeline example](#pipelines) as
   `.aglit/pipelines.yaml` at the repository root, or at the package root
   in a monorepo. Commit it and push it to the branch Aglit should watch.
3. In your checkout, run `aglit pipelines init --branch main`, replacing
   `main` with your branch. Aglit fetches the committed definition from
   the Git remote. Run `aglit pipelines list` or open **Pipelines** in
   Console settings to inspect the run and its stage results.
4. In the example, **Verify Node** runs first. When **Approval check** is
   waiting, approve that run from Pipelines or use the
   [CLI promotion example](#pipelines).

## Remove Computer Use on Windows

Save your work and back up anything you want to keep from the local profile.
In a regular PowerShell window under the account that installed Computer Use,
run `aglit uninstall`. This requests access revocation, waits for the app to
quit and removes this installation, including its profile and old runtimes.
If Windows reports a locked file, close the app and retry the same command.
If revocation fails, keep the installation intact until revocation succeeds.

For a manual check, look for `installation.json` under
`%APPDATA%\Aglit Computer Use Runtime` or, on older installs,
`%APPDATA%\Aglit Computer Use`. Confirm its root and environment first.
After revocation and shutdown, leftover software folders are `runtime`,
`runtimes` and `cli` under that root. Leave shared identity files, other
environments and any separate Store app alone. To remove a separately
installed npm command, run `npm uninstall -g @aglit-ai/cli` last.

## Command reference

Run the examples individually. Replace uppercase IDs and paths with your own
values. `aglit --help` shows common commands. `aglit help all` shows this guide.
`aglit --version` prints your CLI version.
`aglit server --help` shows the self-hosting section.

### Local app

```sh
aglit console
aglit status
aglit status --json
aglit status --transport --json
aglit rename --name "Studio Mac"
aglit uninstall
aglit account reset
```

- `aglit console` opens the web Console.
- `aglit status` checks whether Aglit is installed and running on this
  computer. When running, it reports the computer name, runtime version,
  sign-in, provider, permissions, and Remote Control state. Use `--json`
  for scripts and agents.
- `aglit status --transport` checks the enrolled computer's gateway route and
  reports active desktop connections by their selected media path. Run it on
  the computer or inside the VM you want to inspect. The gateway can use a
  shared relay or a private tunnel while WebRTC uses direct ICE or TURN.
  The command reports negotiating and unknown sessions separately.
- `aglit rename --name NAME` changes this computer's name.
- `aglit uninstall` removes this installation and its local history.
- `aglit account reset` clears a stuck sign-in on this computer without asking
  the account server: it turns off Remote Control, signs out locally, forgets
  the team registration and returns to the default account server. Chats,
  settings and device keys are kept. Run `aglit init` afterwards to sign in.
  Use it when the computer still looks signed in but the server rejects it
  (for example, "account session expired" or "request denied (401)").

### Updates

```sh
aglit update --check
aglit update
aglit updates status
aglit updates status --json
```

Aglit updates itself while it runs. `aglit update --check` reports the
installed and available CLI and runtime versions without changing anything.
`aglit update` installs the newest release now. `aglit updates status` shows
whether automatic updates are on, whether the update worker is running and
whether an update is staged and waiting for a restart.

### Repair an existing computer

```sh
aglit init --repair
aglit init --repair --json
```

Repair checks the running original installation and preserves its account/server,
employee/device identity, team, name, model/provider/account selection and Anywhere
Access setting. Use it for missing desktop or browser control prerequisites.
It does not update, restart, enroll, sign in, change model choices or enable access.
The selected native runtime must support the repair capability; an older or stopped
runtime is reported as a blocker.

Interactive repair asks before opening the supported permission/setup flow.
macOS grants and protected prompts retain their normal user consent. JSON repair
only reads status and reports exact blockers; it opens no permission screens.

The result is scoped to desktop/browser control. Check `controls.complete` or
`repair.complete`; model availability and inference remain `not-checked`.
These are status-based prerequisite checks. Verify actual harmless desktop and
browser actions before claiming end-to-end control. An incomplete control result
exits unsuccessfully; success does not establish model inference or every
onboarding step.

### Browser

```sh
aglit browser setup
aglit browser status --json
```

In `aglit status --json`, `connected` describes Remote Control. Check
`browser.connected` separately. Only `true` confirms the extension connection.
When disconnected or unconfirmed, follow `browser.hint`. The tray shows a warning
until the next successful check. Open its menu for the Chrome repair action.

Browser setup first verifies Computer Use screen capture and input permissions,
then guides you through installing or connecting the Chrome extension. On macOS,
setup and status do not inspect Chrome's profile preferences or ask for Chrome
Files & Folders access. Setup finishes only when the extension's native connection
is confirmed. If it is not connected, install or enable the Aglit AI extension if
needed, then open it in its original Chrome profile. An older Desktop runtime that
still requires Chrome profile access should be updated rather than granted access
for CLI setup.

### Console

```sh
aglit console
aglit console --device DEVICE_ID
aglit console --employee EMPLOYEE_ID
aglit console --employee EMPLOYEE_ID --device DEVICE_ID
```

On an enrolled client with Remote Control off, `aglit console` opens the
Console in your browser. Choose a computer or specify a target with `--device`
or `--employee`. Complete browser sign-in and target verification if prompted.

With Remote Control on, `aglit console` uses the account signed in to Desktop.
This computer supplies the device verification itself, so no code is typed. The
result reports `signed_in` once the browser profile is ready and `browser`:
`default` for your system browser or `automation` for the Chrome profile
connected by `aglit browser setup`. An agent's terminal uses the automation
profile, so tabs the agent opens afterwards are already signed in. Set
`AGLIT_CONSOLE_BROWSER=automation` or `default` to choose.

With Remote Control on and no flags it opens this computer. Use `--employee` to open an employee on
the enrolled computer. When Desktop signs in with a computer credential,
`--device` must match that computer. Sign in to the Console on your own device
to switch between computers you can access.

### Access

```sh
aglit access status --json
aglit access enable
aglit access disable --dry-run
aglit access disable --expect-device DEVICE_ID
```

Remote Control lets other devices control this computer. Before signing in, uncheck
**Enable Remote Control** in the tray to save Off. A checked setup default does
not start a listener. Use **Enable Project Sync** separately for registered projects.
For a client that only initiates connections, use `aglit init --remote-control off`.
The target of an incoming SSH connection must have Remote Control enabled.
The CLI opens the local system approval dialog on the computer being enabled.
Approve it there, then wait for the terminal to verify the device connection.
Run `aglit access codes` on that computer when another device requests a
verification code.

Before disconnecting, run `aglit access disable --dry-run` on the computer.
Check its device ID against the intended computer in the Console. Use
`--expect-device` to require that ID when disabling access. On a VM, use the
guest's enrolled device ID. The VM ID identifies the host's VM record.
A disconnect can end your remote session and SSH. If you lose the reply,
check the original computer's status before retrying. A local disconnect
does not confirm removal from the team. For a team move, leave access on.

### Desktop

```sh
aglit desktop status --json
aglit desktop setup
aglit desktop capture > screen.jpg
```

Check or grant screen-control permissions with `status` and `setup`.
`capture` writes a JPEG from the running Desktop to standard output.

### VM

For a guest on another computer, use `aglit ssh list` to find the enrolled host.
Use its unique name or device ID. The host keeps the guest key and connects
on its private network. Omit `--command` for a shell.

```sh
aglit vm ssh VM_ID --device HOST --command whoami
aglit vm ssh demo --device HOST --command 'aglit browser status --json'
```

`demo` selects the host's configured Android demo guest. For a VM ID, the
host runs the matching environment's CLI. Check guest availability on that
host if the connection fails. If the guest network is reachable only from a
standard SSH session, explicitly select an already trusted SSH account with
`--device ssh://USER@HOST`. This uses your system SSH client in batch mode
with strict host key checking. Aglit never switches routes automatically.

Run `aglit vm init` or `aglit vm create --name NAME` on the physical computer.
On Apple silicon, choose **macOS VM** or **Linux VM**. Windows 11 x64
hosts offer **Windows VM**. Use `--os macos`, `--os windows` or `--os linux`
to skip the prompt. Without an OS selection, noninteractive setup and
`--json` keep the host's native VM default. An existing VM ID selects its OS.

**Linux preview on Apple silicon**

Install Python 3.9+ and QEMU (`brew install qemu`). The first launch downloads
a verified Debian 13 cloud image and installs XFCE and Chromium. Allow several
minutes with internet access. Later VMs reuse this local image. Each VM
gets 2 CPUs, 2 GiB RAM, a private SSH key and a sparse 12 GiB disk.

```sh
aglit vm create --os linux --name "Workspace"
aglit vm list --os linux
aglit vm ssh VM_ID --command "cat /etc/os-release"
aglit vm view VM_ID
aglit vm stop VM_ID
aglit vm start VM_ID
```

Setup opens a local window and waits for SSH and the desktop. Use `vm stop`
before closing the window. Retry the same name to resume its disk. Linux
guests are local to the CLI profile and appear in `aglit vm list`. Use an ID
or `--os` when managing multiple guest types. Keep the files under
`~/.aglit-ai/linux-preview` while you use these guests. The preview doesn't
install Aglit Desktop inside Linux or support account enrollment, Anywhere
Access, the browser extension or custom disk sizes.

**Native macOS and Windows guests**

Use the Aglit CLI on the physical computer with Aglit Desktop installed.
VM commands use the local Desktop profile selected by your CLI environment.
`aglit vm list` is not a team device list and does not include VMs still
managed by Aglit Host. Do not run `init` to recover a missing Host VM: it may
create another VM instead of using the original disk and identity.
Apple silicon uses macOS Virtualization. Windows 11 x64 uses Windows Hypervisor
Platform and OpenVMM. Windows may ask you to confirm its license terms,
approve automatic sign-in in the VM, or select the verified Windows ISO.

```sh
aglit vm list
aglit vm status VM_ID --json
aglit vm create --name "Design"
aglit vm init
aglit vm init --new --name "Design"
aglit vm init --new --name "Design" --disk-gb 64
aglit vm init --new --name "Design" --account OWNER_EMAIL --anywhere-access
aglit vm VM_ID init
aglit vm VM_ID init --account OWNER_EMAIL --anywhere-access
aglit vm start VM_ID
aglit vm view VM_ID
aglit vm ssh VM_ID
aglit vm ssh VM_ID --command whoami
aglit vm stop VM_ID
```

- `aglit vm status [VM_ID]` reports the local VM state and queries the running guest for its Remote Control status when supported. Run it with the owning Desktop open. Confirm remote video separately in Console.
- Windows setup shows the current step in the terminal. Check Desktop on
  the host for the license and guest sign-in prompt. Run `aglit vm list` or
  `aglit vm status VM_ID` to check progress. Desktop rejects overlapping
  VM changes. If the confirmation times out after two minutes, resume the
  same guest with `aglit vm VM_ID init`. A running guest can report its own
  enrolled device ID, which is separate from the VM ID.
- `aglit vm create --name NAME` uses the existing named creation workflow. Retry the same name to resume setup on the same disk.
- `aglit vm init` creates and initializes a VM when the profile is empty. It
  reuses the VM when the profile contains exactly one. Use `--name` to name the
  first VM or `--new --name NAME` to add another. Repeating the same new name
  resumes that VM. With several VMs, use `aglit vm VM_ID init`.
- On macOS, pass `--disk-gb 64` when creating a VM to use a 64 GB virtual
  disk. The default is 100 GB. Choose a whole number from 64 to 1024. Use
  the same size when retrying a named creation. Desktop streams a fresh macOS
  image into the VM disk, so it does not need room for a second copy of the
  download. Provisioning still checks free space before importing and growing
  the disk.
- To grow an existing Desktop-managed Mac VM, save your work and wait for
  guest jobs to finish. Leave the VM running and run
  `aglit vm resize VM_ID --disk-gb 100 --restart` on its physical host.
  The size is the new total in GB (64–1024). Shrinking is unsupported.
  Close active viewers first. Desktop checks guest activity, then restarts
  macOS twice to expand APFS and verify Recovery. Keep the
  host awake and Desktop open until the command finishes. The virtual disk
  is sparse, so monitor free space on the physical host as the VM fills up.
  Check the result with `aglit vm status VM_ID`.
- `aglit vm VM_ID init` starts the specified VM if necessary and runs its
  guest setup from the host: it installs the guest's Aglit runtime, grants
  Screen Recording and Accessibility, and installs and connects the Aglit
  Chrome extension. On macOS it then finishes the guest's account from the
  host, so nobody has to work inside the VM:
  - `--account OWNER_EMAIL` signs the VM in to that Aglit account. A code is
    sent to the address; type it in the host terminal. A VM that is already
    signed in to another account is left unchanged and init stops.
  - Remote Control is turned on for a signed-in VM. The host decides this
    through its VM custody: it signs a short-lived grant with the SSH key the
    VM enrolled, and only that VM's host-installed runtime accepts it, so no
    "Enable Remote Control" dialog appears in the guest. Physical computers
    still ask in their own local dialog.
  - `--anywhere-access` makes init fail unless the VM ends signed in, with
    Remote Control connected, permissions granted and the Chrome extension
    connected. Without it, init reports what is still missing and the command
    to finish it.
  The app the host installs is the VM's only Aglit owner. If another Aglit
  Desktop is running inside the VM, init stops at once and asks you to quit it.
  If setup needs attention, open the VM console and retry using the same ID.
  If the Mac host cannot reach a booted VM over SSH, check Aglit under
  System Settings > Privacy & Security > Local Network on the host, then
  retry setup with the same VM ID. A successful `init` does not enroll the VM
  in a team. Windows VMs still sign in and enable Remote Control inside the
  guest, as described below.
- `aglit vm view [VM_ID]` opens the running VM's virtual monitor on the
  physical host. You can open it during first boot, before guest enrollment
  or Aglit setup. Wait for the hypervisor to start the display if the VM is
  still being created. The console is live and interactive on macOS and
  Windows. Windows opens its console after the automated initial boot handoff.
  Use the Windows console button to send Ctrl+Alt+Delete to the guest.
- `aglit vm ssh [VM_ID]` opens an SSH session to the original running VM using
  its enrolled host key. It also accepts `--command COMMAND`.
- `aglit vm start [VM_ID]` boots or resumes the selected VM. `aglit vm stop
  [VM_ID]` stops it and keeps its files. On macOS, stop saves the VM state.
  You can omit the ID for these commands, view or SSH when your profile
  contains exactly one VM. Run `aglit vm list` to find the exact ID.

To set up the account from inside a Windows guest, or to manage a guest's
account later, run the commands below inside it. Use
`aglit` for a standard Desktop installation. A guest initialized by `aglit vm
VM_ID init` already has a private CLI. Use its existing launcher from the
guest's terminal or after connecting with `aglit vm ssh VM_ID`.

On macOS:
```sh
guest="$HOME/Library/Application Support/Aglit Customer Guest"
aglit() { "$guest/host-transport-v1/node" "$guest/cli-installation/cli-launcher.cjs" "$@"; }
```

In Windows PowerShell:
```powershell
$guest = Join-Path $env:LOCALAPPDATA 'Aglit Customer Guest'
function aglit { & "$guest\host-transport-v1\node.exe" "$guest\cli-installation\cli-launcher.cjs" @args }
```

```sh
aglit init --auth-provider email --account OWNER_EMAIL --anywhere-access
aglit access status --json
aglit teams list
```

Enter the emailed code in the terminal. Approve Remote Control in the guest's
system dialog when it appears. The Desktop runtime stays in the background.
Sign in to Aglit on your own device and open Teams to create a team, move the
computer, or invite a member. If device verification is required, follow the
existing one-time code flow in [Teams](#teams).

These commands manage VMs in the direct Desktop catalog. Store-created Mini
Computers still use their existing app while their migration is qualified.

### SSH

```sh
aglit ssh status
aglit ssh list
aglit ssh DEVICE_ID
aglit ssh DEVICE_ID --command "hostname"
aglit ssh DEVICE_ID --smb-port 1445 --smb-share SHARE --smb-user USER
aglit repos mount PROJECT_ID
```

Use SSH only for computers you’re authorized to access. On macOS, the SMB command
mounts an existing share on the enrolled computer through its private tunnel.
macOS prompts for the share password and requires session encryption. The
command prints the new mount directory. Keep it running while using the share
and eject the volume to close the tunnel. For an enrolled project, use
`aglit repos mount PROJECT_ID` on the receiving Mac. The app resolves its
original computer, checks project membership, and starts a private share for
that session. Complete Remote Access verification when prompted.

### Devices

```sh
aglit devices list
aglit devices list --employee EMPLOYEE_ID --json
aglit devices health --json
aglit devices verify DEVICE_ID
aglit devices verify DEVICE_ID --challenge CHALLENGE_ID --code CODE
aglit devices discover
aglit devices attached
aglit devices interfaces
aglit devices register DEVICE_ID
aglit devices register --app APP_ID --window WINDOW_ID --key DEVICE_KEY --name NAME
aglit devices register --file device.json
aglit devices attach DEVICE_ID
aglit devices detach DEVICE_ID
```

`devices list` shows enrolled computers. Add `--employee` to list devices
assigned to one employee, including peripherals. Add `--json` for structured
output. `devices health` reads fleet health through the installed runtime's
signed device connections and reports unavailable devices without dropping them.
`devices verify` re-verifies this computer's connection to one enrolled computer.
Use it when that computer revoked this computer's earlier access: the first run
shows the code on the target computer, and the second run with `--challenge`
and `--code` pairs a fresh connection key that later sessions reuse.
`devices discover` lists available phones and simulators on the owning
computer. `devices register DEVICE_ID` and `devices attach DEVICE_ID` attach
the exact Aglit ID from discovery to that computer's employee.
`devices attached` lists saved assignments. `devices detach DEVICE_ID`
removes the assignment. `devices interfaces` lists live app windows for
[Device SPI registration](#device-spi). For team and viewer setup, see
[Register a device in production](#register-a-device-in-production).

### Teams

```sh
aglit teams list
aglit teams check
aglit teams check --team TEAM_ID --expect-device DEVICE_ID --json
aglit teams enroll --team TEAM_ID
aglit teams enroll --team TEAM_ID --codes-file team-codes.json
```

`aglit teams list` shows the account's memberships. At initial registration,
a new computer joins Personal Team. To create a team, move a computer, or
invite someone, sign in on your own device and open Teams in the web or mobile
app. Sign out of Google and any other accounts you want to keep private on
shared computers.

Run `aglit teams check` on the connected computer to compare its assignment,
local registration and trusted roster. Use the exact team ID from
`aglit teams list` and enrolled device ID from `aglit access status` to
check a specific move. A mismatch or unavailable roster returns a nonzero
exit code. A successful check does not grant permission to transfer.

Use enrollment to verify this computer's access to its assigned team. Request a
security code, then save the selected computer ID and its code in a private
JSON file: one object that maps the computer ID to its code. The file must be
readable only by your OS account (`chmod 600` on a Mac).

```json
{ "COMPUTER_ID": "123456" }
```

#### Team Autopilot

In **Teams → Settings**, a signed-in Admin can turn Team Autopilot on or off
for the selected team, including a Personal Team.
An enrolled computer applies the change. It covers eligible tool requests
in existing and new chats on the team's updated Mac and Windows computers,
including computers enrolled later. It starts off. Turning it off restores
each chat's and computer's own settings.

Stricter chat settings, protected actions, credentials and operating system
permissions still apply. An unavailable team policy leaves the usual approval
prompt in place. Pending requests still need a decision.

#### Team roles and permissions

In **Teams → Members**, an Admin can change another member's role from the
dropdown on their row. Email invitations and invite links both default to
**Operator**, which grants control of every computer on the team. Review
the role before sending an invitation or copying a link. Invite links can
grant Operator, Delegator, or Viewer. Use an individual invitation for Admin.

A named invitation takes precedence over the link role. Resending keeps the
saved role. An Admin can change it in Members before acceptance. Changing
the link role affects future joins through any copy of that link. Existing
members keep their roles.

When you lower a member's role, they remain on the team. Each computer ends
their previous sessions when it syncs the change. They may need to pair
again. Check active sessions on the computer to confirm disconnection.

- **Admin** can control team computers, use chats, and manage the team,
  including invitations and member roles.
- **Operator** can control team computers and use chats.
- **Delegator** can read chats, watch live desktops, and start chats with one
  opening message per chat.
- **Viewer** can read chats and watch live desktops.

Desktop streams are watch-only for Delegators and Viewers. Sending follow-up
messages and using desktop input or terminal controls require Operator or
Admin access.

### Move a computer to another team

1. Leave Remote Control on. Run `aglit teams check` on the computer and
   record its device ID. If it manages the source team, choose another computer.
2. On your own device, open the destination in **Teams → Members → Transfer**.
   Use **Find computer** to check the enrolling account and the exact device ID.
   Each team keeps its membership and history.
3. On the same computer, run `aglit teams check --team TEAM_ID --expect-device DEVICE_ID`.
   If the assignment is correct but the trusted roster differs, leave access
   enabled. Repeating the move will not grant trust.
4. If this is the new team's only computer and its manager, run `aglit init`
   interactively as the enrolling owner. Confirm the team and computer IDs
   in the local Desktop prompt. This starts a roster containing only this
   computer. For a team with other computers, use Security on an approved
   computer in the destination to admit the new one. Recheck the IDs after
   approval.

### Repos

```sh
aglit repos list --json
aglit repos init ./website --name "Website"
aglit repos register ./website --team TEAM_ID
aglit repos rename ./website --name "Company website"
aglit repos remove ./website
```

**Aglit Drive** uses `~/aglit-ai/` in Production, `~/aglit-ai-dev/` in Dev, and
`~/aglit-ai-staging/` in Staging. `aglit repos init` can create a directory,
and `aglit repos register` registers an existing one. Both use the current
directory if you omit the path. Removing a registration preserves the
source files. See [Shared project folders](#shared-project-folders) for
access and configuration.

### Pipelines

Commit a `.aglit/pipelines.yaml` file at the repository root, or at each
package root in a monorepo. Aglit reads those files from the registered Git
branch and runs the version at the selected commit. The device controller’s
default state and run history live under `~/.aglit-ai/pipelines/device/`.
Keep that directory on the controller. Supply credentials through the
authorized runner’s environment and keep them out of the repository.

**A minimal pipeline** prints the Node version, then waits for approval
before running the final command. Replace the commands with your own build
and release steps.

```yaml
version: 1
name: Website
stages:
  - id: verify
    name: Verify Node
    command: node --version
  - id: approval-check
    name: Approval check
    manualApproval: true
    command: echo "Release approved"
```

**Pipeline YAML v1**

- Top-level fields are `version: 1`, `name`, and `stages`. Optional fields
  are `description` and `watch`. Use literal package-relative paths in
  `watch` to limit which subsequent changes start a run.
- Every stage has an `id` and one execution field. Use a shell `command`,
  or a `task` with `employeeId` and `message`. Tasks can also specify
  `model` with `provider`, `model`, and `reasoningEffort`, and
  `timeoutMinutes` (1–1440, default 5). A task that has not reported an
  outcome by then is cancelled and its step fails.
- Commands run from the package directory by default. Set `workingDirectory`
  to a path relative to the repository root and `employeeId` to target a
  registered employee for a command. Use `retry: automatic` to opt into
  automatic retries.
- Stages run in order. A `parallel` item maps branch names to stage lists.
  The following stage waits for all branches. A stage’s `workflows`
  start after that stage and all finish before the next stage starts.
- Use `manualApproval: true` for a per-run approval gate and
  `enabledByDefault: false` to start a stage disabled. A disabled terminal
  stage can use `needs` to depend on earlier stages in its branch.
- Display fields include `name`, `text`, `url`, and `metadata`. A
  metadata item has a `label` and `text` or an HTTPS `url`. Task stages
  can use an `acceptance` policy for CLI or native-runtime qualification.

Register the repository after pushing its definition. Run each init
example independently.

```sh
aglit pipelines init --branch main
aglit pipelines init --repo https://github.com/example/project.git --branch main
aglit pipelines list
aglit pipelines devices
aglit pipelines promote PIPELINE_ID --to approval-check --run RUN_ID --source FULL_COMMIT
aglit pipelines candidates PIPELINE_ID --to production
aglit pipelines promote PIPELINE_ID --to production --source FULL_COMMIT
aglit pipelines deploy PIPELINE_ID --to staging --source FULL_COMMIT
aglit pipelines cancel PIPELINE_ID --to windows/build --source FULL_COMMIT
aglit pipelines retry PIPELINE_ID --to windows/build --run RUN_ID
aglit pipelines hotfix PIPELINE_ID --source FULL_COMMIT --to mac
```

`pipelines init` uses the current Git repository’s `origin` when you omit
`--repo`, and defaults to the `master` branch when you omit `--branch`.
Promote a specific run using its stage ID or `branch/stage` path. If the
outcome is uncertain, retry with the same printed request ID via
`--request-id UUID`. An authenticated CLI command confirms that promotion and preserves the saved progression gates. The device records the receipt on the run.

A stage waiting for approval never blocks newer commits: they keep building and
become new candidates. Each stage keeps a list of candidates (commit ID and
message). `pipelines candidates` lists them, and `pipelines promote --source`
deploys or redeploys one to that stage; for a manual-approval stage this is
the approval. Add `--rebuild` to rerun the stages before it first. To deploy a
commit the workflow never reached, add `--bypass --reason TEXT`; the device
records who did it and why.

Every stage can also be deployed, cancelled or retried by candidate.
`pipelines deploy` deploys a stage's candidate (the newest one when you
omit `--source`). `pipelines cancel` stops a stage's running or waiting
step, and `pipelines retry` reruns its last attempt. Select the run with
`--source FULL_COMMIT` or `--run RUN_ID`; without either, the active run
is used. When a stage ID exists in more than one branch, use
`branch/stage`. Omit `--to` on `cancel` to cancel the whole run.

`pipelines hotfix` ships a commit you already verified straight to the
manual-approval stages (Production). The commit must already be on the
branch the pipeline tracks. Each branch runs its first build step, then the
approval stage and the steps after it, and skips the stages in between.
Running it approves those stages; only a person can start it. The commit's
normal run still goes through every stage. Use `--to BRANCH` for one branch
only, and `--reason TEXT` to record why.

### Models

```sh
aglit models setup
aglit models list --json
aglit models accounts
aglit models prefer CONNECTION_ID
aglit models test --model MODEL_ID --connection CONNECTION_ID
```

Use `models setup` to choose the provider account and model for this
computer’s assistant. To add an account or API key, follow the setup
prompt to Desktop’s AI Models settings. `models list` shows model
connections, including those available through enrolled devices, and the local
employee’s configured `default_chat_model`. A `null` value means no model is
explicitly configured.
`models prefer` saves the connection this computer uses; `models prefer auto`
clears the saved choice. `models test` checks one model on a connection.
`models accounts` shows the connected local accounts. On the original computer, use the account’s local connection ID and the enrolled recipient’s device ID and SHA-256 key fingerprint to grant or revoke use on that computer. The local connection ID starts with `local:`. For a row whose `id` starts with `account:`, use its `routing_connection_id` from `aglit models accounts --json`.

```sh
aglit models grant LOCAL_CONNECTION_ID --device DEVICE_ID --fingerprint SHA256
aglit models revoke LOCAL_CONNECTION_ID --device DEVICE_ID --fingerprint SHA256
```

A connected recipient picks up changes on its next folder sync. Offline access lasts up to ten minutes and expires sooner if the provider token expires. The original computer owns OAuth refresh. After replacing an API key, grant the replacement explicitly.

Aglit discovers a signed-in Codex account from the usual local Codex home.

**Account pools**

To reserve some model usage for individual chats, run this on each computer
hosting pooled logins. The setting applies to that Desktop profile.
It defaults to off. Use the matching Desktop and CLI versions.

```sh
aglit models pool-reserve 15
aglit models pool-reserve status --json
aglit models pool-reserve off
```

The reserve applies to every provider on this host. **Providers without
percentage readings are excluded while the reserve is on.** Currently Codex
supplies these readings. An early or unscheduled reset takes effect on the
next fresh reading, subject to provider availability and retry delays.

Choose a whole percentage from 1 to 99. With 15, a login becomes ineligible
for new team pool work when **any** reported usage window has 15% or less
left. It can return when all reported windows are above 15% and the provider
allows it. While enabled, a login without valid usage data waits for a
fresh reading. Desktop checks on pool lookups and periodic catalog renewals
(about every five minutes while syncing). Existing streams can finish and
previously issued offline grants can last up to ten minutes, so actual usage
may cross the threshold. This leaves saved membership, individual account
selection and provider credentials unchanged.

Choose **Model Account Pool** in the employee’s AI Model settings and select a
model that at least two authorized accounts can serve. A chat pinned to an
individual account keeps that choice. To check which models your computer can
reach, run `aglit models list --json`.

If a provider rejects a request because of a rate limit or expired sign-in,
the team pool can try another eligible account for the same model before
streaming starts. Claude Code logins and API credentials use different request
formats and cannot substitute for each other. A stateful request tied to a
previous response stays with its original account. If no eligible account
remains, check the account sign-in or wait for quota to reset.

**Custom chat endpoints**

In Desktop, open **Model proxying → Custom models → Add endpoint**. Enter
the base URL of a service running on that computer, such as
`http://127.0.0.1:8000`. Desktop accepts HTTP or HTTPS with
`localhost`, `127.0.0.1`, or `[::1]`. You can include a path prefix and
an optional trailing `/v1`. Keep credentials, query strings, and
fragments out of the URL. The local service handles upstream credentials.

- **Discovery (optional)** · `GET /v1/models` returns JSON with unique,
  nonempty model IDs of up to 128 characters. Return an OpenAI-style
  catalog such as `{"object":"list","data":[{"id":"example"}]}` or an Aglit
  catalog such as `{"models":{"chat":[{"id":"example","displayName":"Example"}]}}`.
  Select a returned ID or type one manually. Discovery has a 15-second
  deadline and a 256 KiB response limit.
- **Inference** · `POST /v1/responses` accepts an OpenAI Responses JSON
  request with the saved `model` ID. Return a Responses object for
  non-streaming requests and typed server-sent events with content type
  `text/event-stream` when `stream: true`. For text streaming, implement
  `response.created`, `response.output_text.delta`, and `response.completed`.
  Agent tool use also needs Responses function-call items and matching
  `function_call_output` inputs. Serve both routes directly. A Chat
  Completions server needs a Responses-compatible adapter.
  [Responses streaming events](https://developers.openai.com/api/reference/resources/responses/streaming-events).
  [Responses function calling](https://developers.openai.com/api/docs/guides/function-calling).

Check the service from the original computer before saving the endpoint.
Replace `example` with your server’s model ID.

```sh
curl -fsS http://127.0.0.1:8000/v1/models
curl -fsSN http://127.0.0.1:8000/v1/responses \
  -H 'Content-Type: application/json' \
  -d '{"model":"example","input":"Say hello.","stream":true,"store":false}'
```

**Optional Codex terminal** · `aglit codex` launches standalone Codex
with shared memories. It requires a signed-in Aglit profile with its
native Codex memory harness installed. Model setup and Aglit chats use
their configured harness automatically.

### Employees

```sh
aglit employees list
aglit employees list --capacity --json
```

Use the employee ID in the result with Console, device, task, and chat
commands.

### Tasks

#### Assign a task to the team

Omit `--employee` or pass `--employee any` to let Aglit choose one eligible
employee on the enrolled team, including this computer. Use an exact employee
ID to pin work that depends on a particular computer, account or local file.
Older CLIs that lack `tasks create --dry-run` default to this computer.

```sh
# Inspect the team and preview the choice without saving a task.
aglit employees list --capacity --json
aglit tasks create --name "Review the release" --file task.md --dry-run --json

# Submit once. The employee is chosen again using current capacity.
aglit tasks create --name "Review the release" --file task.md --status active --json
```

The JSON result includes `selected` (employee ID) and `assignment` (`any` or
`pinned`). A preview reserves no capacity. Automatic selection checks recent
load and queue measurements, prefers employees with room in the requested
employee group, and skips unavailable or pressured computers. If nobody
qualifies, no task is created. If submission times out, check
`aglit tasks list --employee EMPLOYEE_ID --json` before submitting again.

The selected employee owns the task, including drafts. It can wait for a
concurrency slot there. For project-specific eligibility and output
reservations, use `tasks place`. To defer selection until a batch dispatches,
use `tasks queue` and omit each row's `owner`. Ordinary creation does not
verify that a particular project is mounted.

#### Pin and manage tasks

```sh
aglit tasks create --employee EMPLOYEE_ID --name "Review the release" --file task.md
aglit tasks list --employee EMPLOYEE_ID --status active --limit 20 --json
aglit tasks get TASK_ID --employee EMPLOYEE_ID --capacity --json
aglit tasks swarm --team-concurrency-id world-artists --json
aglit tasks swarm --help
aglit tasks pause TASK_ID --employee EMPLOYEE_ID
aglit tasks park TASK_ID --employee EMPLOYEE_ID --team-concurrency-id world-artists --dry-run
aglit tasks cancel TASK_ID --employee EMPLOYEE_ID --reason "Superseded by reviewed work" --dry-run
aglit tasks groups --team-concurrency-id world-artists
aglit tasks groups --team-concurrency-id world-artists --team-max-concurrency 120
aglit tasks groups --employee EMPLOYEE_ID --employee-concurrency-id buildings --employee-max-concurrency 12
aglit tasks groups --employee EMPLOYEE_ID --employee-concurrency-id buildings --employee-max-concurrency unlimited
aglit tasks assign TASK_ID --employee EMPLOYEE_ID --team-concurrency-id world-artists --employee-concurrency-id buildings
aglit tasks assign TASK_ID --employee EMPLOYEE_ID --clear-team-concurrency --clear-employee-concurrency
```

Create a draft with `--name` and one of
`--message` or `--file`. Pass `--status active` to create an active
task. Creating an employee task uses the enrolled device and the app’s
delegation checks. Use `--search` to filter and pass the returned `--cursor`
with the same filters for the next page.

`--team-concurrency-id` shares a limit across the enrolled team. `--employee-concurrency-id` shares a separate limit among tasks assigned to one employee. Either ID is optional. If both are set the scheduler needs space in both groups before starting. Tasks without IDs skip group admission.

### Swarm

Use a single source computer to assign independent outputs, one writer per file. Verify a small sample on the source before scaling. The durable queue refills available slots. Use the following report to decide where a person needs to step in.

```sh
aglit tasks swarm
aglit tasks swarm --team-concurrency-id world-artists --minutes 1440 --limit 50 --json
aglit tasks swarm --employee EMPLOYEE_ID --employee-concurrency-id buildings
aglit tasks swarm --minutes 30 --until 2026-12-28T12:00:00Z --json
aglit tasks queue --name district --search blocked --json
aglit tasks get TASK_ID --employee EMPLOYEE_ID --capacity --json
```

The report reads authorized owners in parallel. It shows trailing 1, 10 and 60 minute counts plus a custom window of 1–10080 minutes. `--until` sets the UTC end of all windows. Events exactly at the end are included. Current status always reflects the latest read. Filters use current ownership and group membership. Omit both groups to include ungrouped tasks.

- **Completed** counts the first observed transition of an execution task to successful completion. Reopening and completing it again adds nothing. Mirrors, cancelled tasks, review submissions and successful runs are separate. The TO REVIEW column counts first submissions for review in the window. No completion dates are guessed from edits. Check the actual output before signing off.
- **Interventions** count explicit task follow-ups, including queued messages and answers. These may come from a person or an agent. Clarification requests and generic reply pauses are separate signals. Automatic wakeups, recovery and completion reports are excluded from follow-ups. No message text is returned.
- **Events** show the newest requests, reply pauses and follow-ups for the selected window. `--limit` sets the displayed event count from 1 to 100, default 20. Counts cover the full window. Use `--until` or narrow the owner if `events_truncated` is true.
- **Open input** lists outstanding questions linked to the latest task run and current chat turn. Counts separate active tasks from paused tasks. Respect holds. The list has its own `--limit` and does not include unlinked chats.
- **Active** includes live leases, waiting runs, parked runs and unconfirmed execution. A parked run can be an intentional wait. Check the original ticket before intervening. A growing review count calls for acceptance checks before adding workers.
- **Coverage** starts when each owner installs tracking. Older runtime events may still appear. JSON reports per-owner counts, unavailable owners, coverage, completions per minute and interventions per completion. Rates are null for incomplete windows. Partial owner reads exit with code 2. Keep the original work when an owner is unavailable.

To move an idle task waiting for concurrency back to Backlog, preview `aglit tasks park TASK_ID --employee EMPLOYEE_ID --dry-run`. A draft stays out of automatic scheduling when capacity returns. Use `aglit tasks cancel TASK_ID --employee EMPLOYEE_ID --reason "Reason" --dry-run` only for confirmed obsolete work. Cancellation can terminate execution. Both commands require an exact ticket or UUID. Remove `--dry-run` to apply. The CLI checks the owner again before changing state and reads back the result. An unconfirmed stop requires inspection on the original owner. Never retry blindly.

To deliberately pause one active task, run `aglit tasks pause TASK_ID --employee EMPLOYEE_ID`. This can stop its current run. A group cap of zero instead prevents new starts and preserves running work. After a timeout read the original ticket before retrying.

### Create a follow-up only on task completion

```sh
aglit tasks create --name "Inspect the hall" --file inspection.md --status active \
  --on-complete '{"name":"Review the inspection","message":"Check the saved inspection against the floor plan.","status":"draft"}'
```

Use `--on-complete-file next.json` for a file containing the same object.
The `tasks place` plan and `p1_task` and `p1_employee` create actions accept
`onComplete`. Omit the field for no follow-up. Supply a name and a literal
message. The optional status defaults to `active`, which queues the new task
under the same employee and concurrency groups. Choose `draft` to defer execution.

A successful transition to task status `completed` creates at most one follow-up.
A run finishing, a reply, a pause, waiting for approval or review, and cancellation
do not count. Only a successful resolution qualifies. Reopening and completing
the original again cannot create a second follow-up. The original reserves
`onCompleteTaskId` at creation. This ID alone does not indicate delivery.
Use `aglit tasks get TASK_ID --json` to inspect the follow-up and its
`completionOf` link. Temporary delivery failures are retried by the scheduler.
The hook creates a task and cannot execute a shell command or call a URL directly.

### Schedule checks for a new chat or task

Give each reminder its own interval in completed Aglit tool calls. For example, ask
for a door check every three calls and an exit check every seven. Both appear
on call 21. These are reminders, not verification gates or timers.

```sh
aglit chats send --message "Walk through the hall" --hints '[{"text":"Check each door opens","everyToolCalls":3},{"text":"Verify the exit","everyToolCalls":7}]'
aglit tasks create --name "Inspect the hall" --file task.md --hints-file checks.json
```

Use the same JSON array in `checks.json` or the `hints` field of a `tasks place` plan.
Use one source of hints. The `p1_chat` text send and `p1_task` and `p1_employee`
create inputs also accept `hints`. Supply 1–10 entries with 1–1000 characters of
text and an integer interval from 1 to 10000. The schedule stays with that chat
and leaves employee defaults in place. Existing chats cannot be reconfigured
by a follow-up. The counter starts over after runtime restart or cache eviction.
Idle time and native shell commands outside Aglit tools do not advance it.

```sh
aglit tasks create --name "Build block 123" --file block-123.md --status active \
  --team-concurrency-id world-artists --team-max-concurrency 20 \
  --employee-concurrency-id buildings --employee-max-concurrency 4
aglit tasks groups --json
aglit tasks list --team-concurrency-id world-artists --limit 50 --json
aglit tasks list --employee EMPLOYEE_ID --employee-concurrency-id buildings --json
aglit tasks list --team-concurrency-id world-artists --employee-concurrency-id buildings --json
```

#### Place one project task

Run `aglit employees list --capacity --json` and inspect `workers` for the combined local and teammate inventory. On the registered project source computer, preview a single new assignment with `aglit tasks place --file plan.json --json`. Use real IDs and existing groups in the plan.

```json
{
  "project": "PROJECT_ID", "owners": ["EMPLOYEE_ID_1", "EMPLOYEE_ID_2"],
  "site": "block-123", "phase": "model", "output": "src/block123.js",
  "teamGroup": "world-artists", "employeeGroup": "buildings",
  "name": "Model block 123", "message": "Check the source references before editing."
}
```

Preview ranks visible project owners with nominal load and complete capacity readings at most 90 seconds old. It considers CPU, memory, provider slots, active runs, queue depth, group usage and recent placements. Partial inventories exclude unverified owners. Project visibility does not prove the mount is writable. Account selection stays with the provider. For work requiring a browser, add `"browserSlots": 1` to reserve one browser assignment per device in this project. Use the same ceiling for all browser work.

Add `--status active` to recalculate and submit once. Use a single source profile for every placement. Its local ledger treats site and phase together as a permanent case-insensitive key and protects one relative output path at a time. Direct creates, other profiles and file aliases are outside this protection. Later placements release file and browser claims after confirming an inactive finished run in review or completed. An uncertain response retains the claim. Reconcile it against the task inventory before proceeding. Never change the key to retry.

#### Durable task queues

Open **Tasks → Task queues** on the registered project source. Enter a batch ID and import a UTF-8 NDJSON file. The first line sets the project, eligible employees and existing concurrency groups. Each later line describes one independent task. Omit `owner` for automatic placement or set it to an employee in `owners`.

```jsonl
{"project":"PROJECT_ID","owners":["OWNER_A","OWNER_B"],"teamGroup":"world-artists","employeeGroup":"buildings"}
{"site":"block-123","scope":"model","key":"block-123-model-v1","output":"src/block123.js","name":"Model block 123","message":"Use the reviewed references."}
{"site":"block-124","scope":"model","key":"block-124-model-v1","output":"src/block124.js","name":"Model block 124","message":"Use the reviewed references.","owner":"OWNER_B"}
```

```sh
aglit tasks queue --name district --status import --file district.ndjson --json
aglit tasks queue --name district --json
aglit tasks queue --name district --status start --source-session PROJECT_CHAT_UUID --json
aglit tasks queue --name district --search blocked --json
aglit tasks queue --name district --cursor LAST_ROW_NUMBER --json
aglit tasks queue --name district --status pause --json
aglit chats receipt --employee EMPLOYEE_ID --request-id REQUEST_UUID --json
```

For device-local multi-stage coordination, see [Workflow reservations](docs/task-workflow.md). A workflow reserves work locally. Importing those reservations is a separate operation, and launching a queue still requires the original project source.

For a first assignment, choose **Run one** in Task queues or use `aglit tasks queue --name district --status once --source-session PROJECT_CHAT_UUID --json` on a fresh paused batch with no blocked rows. This requires a source runtime supporting `once`. An older runtime may reject it. Never substitute `start` to run one task.

The queue waits in `once` for eligible capacity. Zero team or employee slots prevent admission. The first eligible claim moves the batch to `draining` before sending. It observes that task without refilling and returns to `paused` for review. If the command times out, inspect the batch and original task. A repeated request cannot issue a second claim. **Start queue** enables continuous refill after review.

#### Reserve a first start on the project source

When a local task is waiting for its first slot, use the exact task UUID, durable run UUID, generated chat ID and millisecond `updated_at` from the complete task list. Verify the project, output ownership and task instructions independently. The project ID below checks the original coordination chat's scope. It does not change or assign the task's project.

```sh
aglit tasks queue --status reserve-first --name PROJECT_UUID --source-session SOURCE_CHAT_UUID \
  --team-concurrency-id TEAM_GROUP --employee-concurrency-id EMPLOYEE_GROUP \
  --task TASK_UUID --run RUN_UUID --chat GENERATED_CHAT_ID --expected-updated-at MILLISECONDS --json
```

The team must already be idle at zero. Keep it there unless the exact reservation receipt and group both confirm isolation. Only then may an authorized operator set the team limit to one. The scheduler admits only the selected run when its other requirements pass. Do not send a separate start. After completion or to withdraw the reservation, restore zero, verify zero occupancy and repeat the same command with `--status release-first` and the original timestamp. A closed reservation cannot be reused. If confirmation is lost, keep zero and reconcile using the same identifiers.

#### Temporarily reserve a construction task while QA waits

A team administrator can temporarily switch an existing first-admission reservation
to one other never-started task on the same employee and groups. The original
run must be paused for a reply. Keep the group idle at zero. Verify the target
already specifies an exclusive patch output, defers rendering to independent
QA and has no overlapping assignment. This command does not change its brief.

Use the original coordination session and project. Put only the **original**
first-admission receipt values in `original.json` as
`{"task":"ORIGINAL_TASK_UUID","run":"ORIGINAL_RUN_UUID","revision":1790000000000}`.
Use the original admission timestamp, not the later pause timestamp. Supply the
**target** identifiers and exact current revision separately.

```sh
aglit tasks queue --status lend-first --file original.json --name PROJECT_UUID \
  --source-session SOURCE_CHAT_UUID --team-concurrency-id TEAM_GROUP \
  --employee-concurrency-id EMPLOYEE_GROUP --task TARGET_UUID --run TARGET_RUN_UUID \
  --chat TARGET_CHAT_ID --expected-updated-at TARGET_MILLISECONDS --json
```

Before lending, use the same identifiers with `--status amend-first` and a
separate JSON file adding a `brief` string to the original receipt fields.
This replaces the entire objective of an untouched, generated single-message
task waiting for its first slot. It saves the previous definition and changes
neither the reservation nor the run. Verify `amended`, reread the task and
use the new `updated_at` for the subsequent lend with the original receipt file.
After an uncertain response inspect the original task before proceeding.

Require `lent`, the exact target and original run, and isolated zero capacity.
Recheck both tasks before separately authorizing one slot. A transition alone
starts nothing. When the target finishes or is withdrawn, return to zero,
verify no holders, and repeat with `--status restore-first` and the identical
file and identifiers. Require `restored`. The original wait remains intact and
the temporary binding is retired. Never clear isolation to recover a timeout.
Retry only the identical operation at idle zero. Older services reject the
transition. Keep the hold if a receipt is uncertain.

#### Isolate a paused Run one assignment

Use the updated team API, source and employee runtimes together. On the registered project source, a team administrator can restrict an idle team group already held at zero to the single paused assignment from **Run one**. Verify the original task UUID, run UUID, chat ID and employee with `tasks get`. The source session is the original queue coordination chat.

```sh
aglit tasks queue --name district --status isolate --source-session SOURCE_CHAT_UUID --task TASK_UUID --run RUN_UUID --chat ORIGINAL_CHAT_ID --json
aglit tasks groups --team-concurrency-id TEAM_GROUP --json
```

Confirm the matching task, run, owner and chat in the receipt, and `isolated: true` on the team group. The batch stays locked against refill. Isolation leaves capacity at zero and preserves pauses and permissions. An authorized operator may separately open one team slot and explicitly resume the original task with its run ID (employee tool action `resume`, fields `employee_id`, `task_id`, `run_id`). Respect manual holds and answer any pending clarification through the original chat. The employee limit still applies. While the task waits, its slot can show zero in use and remains restricted to this run.

After completion and output verification, return the team limit to zero and wait for zero occupied slots. Repeat the isolation command with `--status unisolate` and the same identifiers to remove the restriction and reconcile the original receipt. This does not start the queue. If confirmation is lost, keep zero and retry only the identical operation. A local lock can persist after a network failure. Verify both the queue and team group before changing capacity.

Use the original local chat already scoped to the project when starting. Imports are paused until you start them. To resume an interrupted import, use the same file and batch ID. Each checkpoint verifies up to 100 records or 48,000 characters. A changed prefix is rejected. Review the first 50 rows or filter by state. Use the last row's `n` as the next cursor. Counts cover the entire batch. Rejected rows are included in blocked.

Queued rows have no live task. Dispatched rows await a receipt or execution. Running means the last confirmed execution is active. Blocked rows identify malformed input, holds or failed submissions. Terminal rows no longer own their file. Pausing stops new claims and leaves existing tasks alone. Refresh to see the last observed state. Approvals, explicit pauses and provider restrictions still apply.

Within the same owner, team and source profile, project plus site and scope identify work across batches. The key must also be unique per project. Exact retries are deduplicated. Correct rejected rows in a new batch and retain existing identities. Use one canonical relative output path per writer. File exclusion is local to this queue service and does not cover manual tasks, aliases, or separate placement ledgers. Never enqueue existing work again under another identity.

The source scheduler pulls up to three new assignments per pass from each selected batch, one per eligible employee. It rotates through owners using fresh capacity readings. Group limits constrain live execution independently of manifest depth. Account selection stays with the configured provider and pool. Incomplete observations retain the last known state. For an unconfirmed create, stop and check the original destination before resuming the remaining rows. A missing receipt never automatically creates another task.

For a CLI chat timeout, look up the same request ID on the original employee. A receipt confirms acceptance or resumption, not completion. An unknown or unconfirmed result requires checking the original chat. Older sends predate the receipt ledger.

Before resizing a group, use `tasks groups --json` to verify its exact ID, scope and employee. A new ID creates a new group. For a team ceiling of 120 across ten employees, a limit of 12 on each employee's existing group allows all 120 slots to be used if each employee has enough eligible work. Repeat the employee command for each intended owner. The `unlimited` example is an alternative to a numeric limit.

A limit of 0 stops new starts. An unset limit is unlimited and the group JSON omits the limit field. Omitting the limit when assigning a task preserves any existing group setting. Team administrators can pause a group or remove its limit in Tasks → Concurrency or with these commands.

~~~sh
aglit tasks groups --team-concurrency-id world-building-artists --team-max-concurrency 0
aglit tasks groups --team-concurrency-id world-building-artists --team-max-concurrency unlimited
aglit tasks groups --employee EMPLOYEE_ID --employee-concurrency-id buildings --employee-max-concurrency 0
~~~

Use Set limit with 0 to pause new starts and Clear limit to allow unlimited starts. Lowering a limit preserves running work. Raising or clearing it lets eligible work resume on scheduler checks. Independent holds and provider restrictions still apply.

Open **Tasks → Concurrency** to choose a group, inspect tasks and change limits. Use **Save assignment** to update a task. Clearing an assignment removes only that task from the group for future admissions. Existing runs retain their reservations. To inspect the effective limit and both sources from the CLI, use `tasks get TASK_ID --capacity`. Select one group with `tasks groups` to count queued tasks across authorized pages. Incomplete results are marked partial. Update older employees that reject group filters.

Subsequent creates can omit the limit or repeat it. A conflicting limit is rejected. IDs are case-sensitive. Use `tasks groups` to see configured limits and occupied slots, including groups that are currently idle. Pass `--cursor` for the next page. Filtered task lists search authorized employees unless `--employee` is supplied. Both filters together return the intersection. Check `partial` and `unavailable_owners` in JSON when employees are offline.

A task can show `status: active` while its run shows `run_state: paused` with a capacity reason. The scheduler resumes it automatically. Avoid submitting a second copy. Group IDs control parallelism and do not deduplicate tasks or choose an assignee.

Tasks queued for their first start do not consume slots. Once started, a run keeps its team and employee slots while waiting for approval or a requested user reply. Finishing the run frees those slots even if a notification remains unread. A disconnected computer keeps its reservations until its scheduler reconnects and reconciles the run.

### Chats

```sh
aglit chats list --employee EMPLOYEE_ID --limit 20
aglit chats get CHAT_ID --employee EMPLOYEE_ID --last 3 --json
aglit chats get CHAT_ID --employee EMPLOYEE_ID --check --last 3 --json
aglit chats view --chat CHAT_ID
aglit chats stop CHAT_ID --employee EMPLOYEE_ID
aglit chats wait CHAT_ID --employee EMPLOYEE_ID --timeout 120 --json
aglit chats wait --any --timeout 120 --json
aglit chats wait --any --employee EMPLOYEE_ID --employee OTHER_EMPLOYEE_ID
aglit chats wait --any --all-employees
aglit chats send --employee EMPLOYEE_ID --model MODEL_ID --message "Summarize this week’s activity."
aglit chats send --employee EMPLOYEE_ID --message "Summarize this week’s activity."
aglit chats send --employee EMPLOYEE_ID --chat CHAT_ID --file follow-up.md
```

For a new, dedicated QA chat on an available device, use
`aglit chats send --employee EMPLOYEE_ID --qa-window https://example.com/guest --message "Check the guest landing page"`.
The flag adds instructions to the chat. It grants no permissions or reservations.
Use a public guest URL without tokens. The unfocused Chrome window shares the
connected profile's cookies. For signed-out QA use an isolated guest page.
A queued receipt only confirms delivery to the employee.

The browser tool's `execute` action requires a title. In an empty session use
`const qa = await (await cua.getBrowser()).openQAWindow(url)`. One window is
allowed per connected Chrome profile. After loading, check `await qa.check()`
or `await qa.check("iframe")` for a same-origin guest. Require `ready` before
and after actions on `qa.tab`. Advancing animation timestamps establish browser
rendering only. Verify application progress separately. Stop on hidden, stalled
or unsupported surfaces. Always call `await qa.close()` in cleanup and confirm
`closed` before releasing the slot. Never activate an existing tab as a fallback.

`chats list` includes the saved chat model and, when available, the latest tool
error as a short one-line summary. For a new chat, `--model`
selects a model from the target employee's active connection. Use `aglit models list`
on the target to see available models. Follow-ups use the existing chat's model.

Select a saved login or API-key connection for a new or existing chat with
`--model MODEL_ID --connection CONNECTION_ID` or `--model MODEL_ID --account NAME`.
For example, `aglit chats send --account artist --model grok-4.7 --message "Check the route"`.
The receiving employee resolves an exact name, email or unique email local part
(case insensitive). Use the connection ID for ambiguous names. Never pass raw keys.
The selection updates this chat's settings and leaves the device default unchanged.
Changing settings can interrupt an active turn. The JSON receipt includes the
selected connection ID and `exactConnectionConfirmed`. When false, an older
runtime saved the requested endpoint but may still rotate accounts after a
failure. Check the chat for progress after submission.

`chats get` shows the newest visible assistant replies (one by default), execution
status, and todo summary. Use `--last N` for up to 100 replies and `--json` for
structured output. Omit `--employee` to read a chat on the local employee.

For a delegated task, pass its `chat_session_id` and `employee_id` to
`chats get --check`. It reads without sending a message. The JSON `check`
contains a reason, last activity, checklist with completion notes and proof
references, and session asset links from the requested replies. A null checklist
means unavailable. Check `check.checklist.truncated` before relying on the list
(256 KiB limit). Links are references, not downloaded or verified evidence.
A running or resuming chat with 15 minutes of silence is flagged as quiet.
Check it again before intervening. Queued work is reported separately.
Use `chats wait --any --all-employees` for questions, approvals and stopped work.

`chats view --chat CHAT_ID` shows a chat's status, provider, model and its
recent messages from both sides.

`chats stop CHAT_ID` stops a running or queued chat and pauses its task, then
prints the chat's status. The chat and its history stay, and a new message
starts it again. Omit `--employee` to stop a chat on this computer.

`chats wait CHAT_ID [--employee EMPLOYEE_ID] [--timeout SECONDS] [--json]`
listens for execution status changes without sending a message. The timeout
defaults to 300 seconds. Exit codes: `0` completed, `2` blocked, interrupted, or
failed, `124` timed out, and `1` for a CLI or connection error.

`chats wait --any [--employee EMPLOYEE_ID ... | --all-employees]`
returns when a scoped chat is waiting on a question or tool approval, or has
stopped with open todos. It also returns attention already present when invoked.
The output includes `sessionId` (chat ID), `title`, `employeeId`, `kind`
(`question`, `approval`, or `stopped`), and `text`. Without a scope it watches
this computer's employee. Repeat `--employee` to watch selected employees;
`--all-employees` discovers the current authorized roster. Other computers use
the existing private SSH connection and need a CLI supporting `--any`.
Execution-status events and the todo-attention change feed wake the command;
it does not poll chat lists. `--timeout` defaults to 300 seconds, and `--json`
prints one structured result. Exit codes are `0` for attention, `124` for a
timeout, and `1` for an unavailable employee, connection, or CLI error. A failure
in any selected employee's watcher fails the command instead of silently
watching a smaller scope.

Omit `--chat` to create a chat and send its first message. Use an exact chat
ID to send a follow-up. Chat sends return a queued acknowledgement. Keep the
printed request ID and use `--request-id UUID` to retry the same message after
an uncertain response. A chat on another computer requires the latest CLI
there and an existing authorized private SSH connection. Omit `--employee`
to use the employee installed on this computer.

### Approvals

```sh
aglit approvals list --chat CHAT_ID
aglit approvals approve APPROVAL_ID --chat CHAT_ID
aglit approvals approve APPROVAL_ID --chat CHAT_ID --choice CHOICE_ID
aglit approvals reject APPROVAL_ID --chat CHAT_ID --reason "Use the staging branch instead."
```

`approvals list` shows a chat's pending tool approvals and questions with their
IDs. `approvals approve` and `approvals reject` answer them for a chat on this
computer; a rejection needs `--reason`, which the agent receives. A chat cannot
approve its own request: answer it from another chat, a terminal or the Console.

### Passwords

```sh
aglit passwords list
aglit passwords list --query google
aglit passwords fill --tab TAB_ID --selector 'input[type=password]' --origin https://accounts.google.com
aglit passwords fill --app APP_ID --window WINDOW_ID --website SITE --account NAME
aglit passwords fill --prompt
```

`aglit passwords fill` asks this computer to enter a saved password into one
exact target: a browser tab's password field, a Mac app window, or a waiting
macOS password prompt. The command names the account and the target. Desktop
reads the saved value and enters it. The command prints only success or a
reason; it never prints, receives or stores the password. `passwords list`
shows saved account names, never values.

Without `--account`, the one saved account for the site is used; if several
are saved, the command lists their names and stops. A browser fill works only
on the site the credential was saved for. Pass `--chat CHAT_ID` for the chat
that owns the browser tab; an agent's terminal supplies it automatically.

A caller that is not a person may be held for approval. The approval appears
in the Aglit app on this computer and is answered there. The command waits up
to `--timeout` seconds (120 by default), then reports that it is still
waiting. Sign-ins that have no password, such as an emailed code, are not
covered.

### Soul

```sh
aglit soul get > soul.md
aglit soul set --file soul.md
```

An employee’s soul is its saved system prompt. `soul get` writes the exact
text. `soul set` accepts a regular UTF-8 file up to 16,000 characters.

### Messages

```sh
aglit messages send --employee EMPLOYEE_ID --task TASK_ID --message "Please review the saved result."
```

`messages send` queues a follow-up on an existing task.
Use `--file` in place of `--message` for multiline follow-ups. Agents can
pass their original `--source-session UUID` for audit context.

## Self hosting

### Existing single-server setup

Aglit-hosted accounts use the default account server. For self-hosting,
choose **local** storage, the wizard default, to run the API and its storage
on one computer. Choose **shared** storage to connect multiple API hosts
to an existing storage service.

```sh
aglit server init local
aglit server validate local
aglit server start local
```

Use `aglit server init ENV` to create or edit an environment. The CLI keeps its
settings in a private `~/.config/aglit/server/ENV/.env` file. Fill in the OAuth
secrets it prompts for in that file. The CLI prints the callback URLs to use when
registering OAuth applications. For one local environment you can run
`aglit server start` directly. On a Unix host with Node 24, install
`aglit-server` and its runtime dependencies. Aglit generates the runtime
configuration from the server profile.

The wizard configures one OIDC provider per run with experimental tsidp,
Google or custom OIDC presets. Google fills its issuer automatically but requires
your own registered Web OAuth client and secret.

For local Tailscale login, the default **managed** option downloads a pinned,
checksum-verified tsidp release, creates a dedicated private identity, and prints
its first-time Tailscale enrollment link. Your tailnet administrator must permit
client registration from the setup computer to that identity. The CLI never
edits tailnet policy. It registers the OIDC client automatically and stores its
credentials and persistent node state in the owner-only environment directory.
`server start` supervises that identity alongside the server, reusing its state
on restart. Choose **existing** to supply your own tsidp issuer and client.
Neither option enables Funnel or creates a public endpoint. tsidp is an
experimental BSD-licensed community project; Tailscale account plan limits apply.
Users must sign in from a user-owned Tailscale device: tagged server/controller
nodes have no user identity and tsidp rejects their account login. tsidp 0.0.20
also omits `email_verified`. Aglit requires that signed claim; keep this check
enabled. A tailnet administrator must explicitly map `extraClaims.email_verified`
to `true` only for identities whose email the trusted upstream provider verifies,
scoped to the dedicated tsidp node. Do not assert it for arbitrary tailnet members
or email-like GitHub/passkey identities. First-time setup therefore includes a
small admin policy step; it is not an unattended zero-touch login service.

With local storage, setup typically selects Tailscale first and fills its HTTPS hostname when the
local client is connected. Existing HTTPS/VPN proxies and development-only
loopback are also available. Login selects the experimental `tsidp` preset first
for a new provider; Google and custom OIDC remain available. Existing ingress choices are retained when editing the same target.
Tailscale ingress and OIDC login are separate.
The setup wizard preserves existing Serve routes and tailnet access policy.

```dotenv
AGLIT_INGRESS=tailscale
AGLIT_APP_ORIGIN=https://aglit-api.tail-example.ts.net
AGLIT_PORT=59090
AGLIT_SERVER_OPTIONS='{"deviceTransport":"tailscale","tailscaleDomain":"tail-example.ts.net"}'
AUTH_PROVIDERS='[{"id":"work","type":"oidc","displayName":"Work","issuer":"https://login.example.com","clientId":"aglit","clientSecret":""}]'
```

Replace the example API hostname and tailnet DNS domain with your own.
The API host connects directly to the enrolled devices' HTTPS listeners.

The origin is the exact URL clients use, including the scheme. The server
listens on loopback. For Tailscale, use the HTTPS hostname shown by Tailscale
Serve and forward it to the loopback listener.

With a custom HTTPS domain, set `AGLIT_INGRESS=existing-https` and point your
existing reverse proxy or load balancer at the listener. The proxy must support
WebSocket upgrades and streaming responses. Use `loopback` for HTTP development
on the same computer.

### One deployment configuration (preview)

A deployment describes the API host pool, its public address and its storage
owner. It does not initialize a company or change this computer's account server.
Keep the topology in one file, for example `aglit.deploy.json`:

```json
{
  "version": 1,
  "origin": "https://aglit.example.com",
  "hosts": ["api-a.tail-example.ts.net", "api-b.tail-example.ts.net"],
  "storage": "api-a.tail-example.ts.net"
}
```

The host list is the desired API capacity. The storage host is explicit so
reordering the list cannot silently move the database. Keep engine credentials in private operator configuration.
Tailscale DNS names identify local-network hosts. HTTPS origins can describe
existing cloud hosts using the same topology format.

```sh
aglit server validate --config ./aglit.deploy.json
aglit server deploy --config ./aglit.deploy.json
```

**These commands currently validate and preview the topology only.** Their output
reports `applySupported: false`; `deploy --apply` refuses to change any hosts.
Automatic trusted-host provisioning, credential management, cloud adapters and
live blue-green execution are unfinished. You can preview a topology before
initializing a server profile.

### Shared storage across multiple computers

This example uses the same layout as Aglit Staging. One HTTPS origin
serves users, API hosts reach enrolled devices over Tailscale, and both API
hosts use a single storage service. Replace the example domains and paths with
your own. In the [topology above](#one-deployment-configuration-preview),
`api-a` hosts storage and also runs an API instance.

On each API host, save the following as
`~/.config/aglit/server/company/.env` and fill in the OIDC client settings.
On each API host, use a local reverse proxy to expose the loopback listener
to your HTTPS ingress. Register
`https://aglit.example.com/auth/providers/work/callback` with your identity provider.

```dotenv
AGLIT_INGRESS=existing-https
AGLIT_APP_ORIGIN=https://aglit.example.com
AGLIT_PORT=59090
AGLIT_SERVER_OPTIONS='{"deviceTransport":"tailscale","tailscaleDomain":"tail-example.ts.net"}'
AGLIT_SHARED_STORAGE='{"endpoint":"https://api-a.tail-example.ts.net:8443","namespace":"company","tokenFile":"/etc/aglit/company/storage-token"}'
AUTH_PROVIDERS='[{"id":"work","type":"oidc","displayName":"Work","issuer":"https://login.example.com","clientId":"REPLACE_WITH_CLIENT_ID","clientSecretEnv":"AUTH_OIDC_WORK_CLIENT_SECRET"}]'
AUTH_OIDC_WORK_CLIENT_SECRET=
```

Provision the private storage service on the storage host and use its
authenticated HTTPS listener as the endpoint. Set `tokenFile` to the absolute path of a
file containing only the storage credential. Use mode `0600` for the profile
and token file and keep them outside source checkouts. Provision the same installation identity
(`state/installation-keys.json` beside the profile's `.env`) on both API hosts,
with a private state directory on each host. Use the same server version,
OIDC configuration, and storage namespace on each. Storage provisioning and
credential distribution are manual.

```sh
aglit server validate company --probe-auth --runtime-bin /absolute/path/to/aglit-server
aglit server start company --runtime-bin /absolute/path/to/aglit-server
```

### Check or connect to your server

```sh
aglit server check local --probe-auth
aglit server validate --config /path/to/server.json
aglit init --server https://aglit.example.com --auth-provider work
```

`check --probe-auth` checks the local configuration and probes OIDC discovery.
Use `--config /path/to/env.config` for an explicit dotenv profile or pass an
existing `server.json` with its adjacent `auth.env`. Local validation, checks, and starts accept `--state-dir`,
`--secrets-file`, `--license`, and `--runtime-bin`. Choose this server’s
HTTPS origin and sign-in provider in guided setup. To reset a saved company
server, choose the CLI environment default during `aglit init`.

[Aglit AI Terms of Service](https://aglit.ai/terms/)
