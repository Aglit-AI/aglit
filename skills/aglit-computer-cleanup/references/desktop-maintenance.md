# Tabs, dialogs, updates and login jobs

- Tabs and PTYs: use native browser/terminal close with the exact owning task target.
  A quiet shell or old tab is not ownership proof. Preserve user and unknown tabs,
  profiles, credentials, unsaved work, active commands and pending input. Stop exact
  owned idle captures/dev tools through their supported lifecycle; never broad pkill.


Browser session housekeeping: during long browser tasks, periodically and at phase transitions, inspect the documented native tab inventory and review the count of tabs this session created. Reuse existing tabs and close exact temporary tab handles after their work is finished; verify their absence in a fresh inventory. Close only tabs proven created by this session, preserving user/pre-existing and other-session tabs, unsaved work, pending approvals/sign-ins, transfers and handoffs/deliverables. Being visible, grouped or claimed does not prove creation ownership. Use the Aglit native browser harness inventory/close APIs where available; never use shell/CDP or kill Chrome for cleanup. This is opportunistic housekeeping, not a fixed tab budget, timer or interruption of active work.


- Dialogs: inspect the scoped desktop window. Dismiss only obsolete task-owned
  informational dialogs through an observed safe dismissal control. Preserve security,
  credential, permission, unsaved-work, reboot and pending approval dialogs. Do not
  foreground an app to perform cleanup or blindly approve a system dialog.


- Updates: check OS availability through the supported managed update path. Install
  only explicitly authorized routine/security updates with a fresh complete idle check,
  sufficient free space and native approvals. Recheck idle immediately before install.
  Defer major OS upgrades, restart-required updates while work is active and unsafe
  forced reboot. An Aglit app updater is not an OS updater. Report missing supported
  capability without claiming installation; never use an install-all shortcut.

Keep LaunchAgent backups outside `~/Library/LaunchAgents`: a backup ending in
`.plist` remains eligible for login discovery, even when its label duplicates a
serving listener. Retain original bytes, selector identity and private receipts.
Completed emergency bootstrap jobs with `RunAtLoad` can replay on a later login;
retire only an exact proven stopped occurrence, preserving its source, outputs and
canonical outcome. Never boot out a duplicate backup by its shared serving label.
For Agle's four identified legacy selectors, use
`scripts/deploy/retire-legacy-pipeline-launchagents.py --evidence-dir <private-state-directory>`
for a frozen native preview, then the same command with `--apply`. It preserves
all five serving listener occurrences and configuration, unloads only the three
stopped original bootstrap labels, and archives the selectors outside auto-load.
Any changed source, selector, process or configuration defers the migration.
