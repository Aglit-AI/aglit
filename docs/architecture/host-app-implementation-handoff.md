# Host app handoff to Mike

Allen requested Mike and his team take over completion on October 15, 2026. PR #1142 is a source checkpoint, not installation acceptance or deployment approval.

## Product contract

One shared host installer for customer and managed devices. packages/host-app owns virtualization, setup, restore, backup and cleanup; packages/host-setup-shared owns shared setup UI/contracts. Guest desktop installs independently. Public Console is primary, with anonymous bundled setup/recovery. No login before VM setup. Reuse shared chat/tasks/controllable stream UI. VM-only execution, supported private account reuse and Claude Code CLI harness retained. Public Git-pull approach abandoned. Public repo/download publication remains prohibited. Customer installer must not enable Screen Sharing.

Preserve every employee VM, identity, accounts and active work on its original registered physical host. Registry is authoritative; never substitute another named host.

## Remaining implementation and acceptance

1. Mac: corrected Swift helper checks actual Tart fcntl PIDLock owned by exact child. It compiled and signed, but live corrected startup is not yet verified. Last run failed before startup because macOS Node/libuv does not implement COPYFILE_FICLONE_FORCE. Source restores portable bounded streaming copy and full archive + disk + 16 GiB reserve. Build a fresh private candidate and prove first desktop plus cold restart. Preserve failed namespaces and existing VMs.
2. Windows: installer/enrollment scripts parsed and native broker C# compiled. Shared EXE install, fresh VM setup and managed adoption are unverified. Full owner facts measured 5.8 seconds: do not execute PowerShell/CIM per HTTP/audio frame.
3. Separate unmerged branch codex/windows-guest-voice-auth-20261016: commits 6682a054d, be0b1c4fc, a21814249. Dedicated /native-console/voice/ws ingress, packaged guest admission and resident custody source exist. Needs generated metadata, native PowerShell/C# qualification, independent broker PID/executable/SID/creation checks, held SDK-generation custody and E2E. Update host voice factory exact-path assertion on integration. Preserve encrypted remote ingress.
4. Native Console dynamic media, non-camera multipart and broader task/chat actions remain fail-closed. Prove stream/input, chat/tasks/approvals and voice. All 86 existing runtime security contracts were preserved; native SDK alternatives must not replace remote auth.
5. Actually click Download/install and record setup, private account reuse and AI controlling Chrome inside VM. No acceptance video exists yet.
6. Admit the same installer through Pipeline, prove preserved enrollment/guest updates, then migrate all eight team devices in place. No team migration completed at checkpoint.

## Operator evidence

Original Agle builder admin@agle.<tailnet>.ts.net is VirtualMac2,1. Original physical Agle is allen@allens-macbook-pro.<tailnet>.ts.net, MacBookPro18,3, dev-base. Original Miki is aglit@miki.<tailnet>.ts.net, MacBookAir10,1, tahoe-base. Windows builder/original Eglit is shiki@allens-windows.<tailnet>.ts.net, Aglit-Windows-VM. Verify registry assignments before mutation.

Builder checkout: /Users/admin/Projects/aglit-task-worktrees/customer-factory-offline-20261015-1c4031f7.
Signed PIDLock helper: /Users/admin/.aglit-ai/purgeable-artifacts/lifetime-pid-lock-c60db308-07e9-4322-97a9-4c4adfaf99d1; SHA256 a6915233b8af3f41ea13e205266f6da47ed424ac67ca1ecfd04b399d39e4f265.
Latest failed physical Agle candidate: /Users/allen/.aglit-ai/purgeable-artifacts/customer-factory-qualification-e2037bab-c7a7-49ff-b28b-07663b3cb32f. Earlier failed VM namespace 2b4d128e-14a8-45c8-85aa-ef29f73b047e preserved; only its verified redundant generic download was retired. APFS reclamation was delayed. No employee VM deleted.

Use existing authorized access/signing custody. Credentials are intentionally absent. Never put credentials in source, argv, environment, logs or artifacts. Targeted syntax/native compilation and product checks only; no automated tests, runners or formatters.
