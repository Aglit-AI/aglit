---
name: aglit
description: Control many remote Mac and Windows computers at once with the Aglit CLI (`aglit`). Use when the user wants to run a task, command, browser action or app workflow on other computers, on several computers in parallel, or on a team's fleet; check which computers are online; read results from remote AI employees; or watch for remote work that needs a human answer. Also use to install or set up Aglit Computer Use.
---

<!-- Installed by Aglit setup (`aglit`). Running setup again replaces this file with the current version. -->

# Aglit: control many computers from one terminal

Aglit runs on each computer you control. Every enrolled computer has an
**employee**: an AI agent on that computer that drives its desktop apps and
Chrome. From one terminal you send work to many employees, wait for them, and
read what they did. You can also run shell commands on any enrolled computer
over Aglit's private SSH.

Pick the lightest tool that does the job:

| The work | Use |
| --- | --- |
| Shell commands, files, builds | `aglit ssh DEVICE_ID --command "..."` |
| Anything in a browser or desktop app (sign in, click, fill, read a screen) | `aglit chats send` to that computer's employee |
| Long or tracked work | `aglit tasks create` |
| A person needs to watch or take over | `aglit console --employee EMPLOYEE_ID` |

Add `--json` to any command whose output you parse.

## Check this computer first

```sh
aglit status --json
```

If `aglit` is missing, install it (the user signs in, picks a model provider and
grants permissions themselves; do not do those steps for them):

```sh
curl -fsSL https://aglit.ai/install.sh | sh                 # Mac
irm -UseBasicParsing https://aglit.ai/install.ps1 | iex     # Windows PowerShell
aglit init
```

Remote control needs **Anywhere Access** on both ends (`connected: true` in
`aglit status --json`). Turning it on opens an approval on that computer; the
user approves it there.

## Find the computers

```sh
aglit employees list --capacity --json   # employee IDs, with spare capacity
aglit devices list --json                # enrolled computers and their device IDs
aglit devices health --json              # which computers are reachable now
aglit ssh list                           # computers this one can reach over SSH
```

Use exact IDs from these results. Skip computers that `devices health` reports
unavailable and say which ones you skipped.

## Send the same work to many computers

Each send is queued and returns at once, so start them all, then wait.

```sh
for employee in EMPLOYEE_A EMPLOYEE_B EMPLOYEE_C; do
  aglit chats send --employee "$employee" --json \
    --message "Open Chrome, go to the company status page and report the version shown in the footer."
done
```

Each send prints its request ID and chat ID. Keep each employee + chat ID pair.
If a send's outcome is uncertain, resend with `--request-id REQUEST_ID` instead
of sending a duplicate. A chat on another computer needs a current `aglit` on
that computer and an authorized private SSH connection to it (`aglit ssh list`). Use `--file task.md`
for long or multi-line instructions. `--model MODEL_ID` picks a model for a new
chat (`aglit models list` on that computer shows them).

Wait for one chat to finish, or for anything that needs attention:

```sh
aglit chats wait CHAT_ID --employee EMPLOYEE_ID --timeout 600 --json
aglit chats wait --any --all-employees --timeout 600 --json
```

`chats wait CHAT_ID` exits `0` completed, `2` blocked or failed, `124` timed
out, `1` CLI or connection error. `chats wait --any` returns when any watched
chat asks a question, needs a tool approval, or stopped with open todos
(`kind`: `question`, `approval`, `stopped`). Repeat `--employee` to watch a
chosen set instead of everyone.

Read results:

```sh
aglit chats get CHAT_ID --employee EMPLOYEE_ID --last 3 --json
aglit chats list --employee EMPLOYEE_ID --limit 20 --json
```

Follow up in the same chat with `aglit chats send --employee EMPLOYEE_ID --chat CHAT_ID --message "..."`.

## Run shell commands on many computers

```sh
for device in DEVICE_A DEVICE_B; do
  aglit ssh "$device" --command "sw_vers -productVersion || ver"
done
```

## Tracked tasks

```sh
aglit tasks create --employee EMPLOYEE_ID --name "Update the release notes" --file task.md --status active --json
aglit tasks list --employee EMPLOYEE_ID --status active --json
aglit tasks get TASK_ID --employee EMPLOYEE_ID --json
aglit messages send --employee EMPLOYEE_ID --task TASK_ID --message "Also attach a screenshot."
```

Without `--status active` a task is saved as a draft.

## Screens and live desktops

- `aglit desktop capture > screen.jpg` saves a screenshot of **this** computer.
  For another computer, ask its employee to describe or screenshot the screen.
- `aglit console --employee EMPLOYEE_ID` opens the live desktop in the browser
  for a person to watch or take over.

## Rules

- Act only on computers the user is authorized to control.
- Approvals and questions from remote employees belong to a person.
  `aglit approvals list --chat CHAT_ID` shows them; the user answers in the
  Console. Do not approve on the user's behalf.
- Never type or print passwords. `aglit passwords fill` has the computer enter
  a saved password itself; the value never reaches you.
- A failed or partial fleet run is a result: report which computers succeeded,
  which failed and why, from the `--json` output.

Full command guide: `aglit help all` or https://aglit.ai/docs/
