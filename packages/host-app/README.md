# Aglit host app

`@aglit-ai/host-app` owns the native controller entry points and VM maintenance tooling. The controller sets up and displays the local mini computer; AI and browser execution run inside the VM. Its setup implementation currently shares the reviewed `customer-*` modules in `packages/desktop-app/electron`.

Build with `pnpm --filter @aglit-ai/host-app run build` and package Mac releases with `package:mac` through the required release queues and signing gates. The packaged application contains only the explicit compiled host closure.

[VM maintenance](VM-MAINTENANCE.md) documents operator backup, restore, download and clearing commands. Fleet-specific metadata stays in Pipeline and is never included in the customer host application. These commands require explicit device-operation authorization; installing the app never triggers a backup, restore or clearing operation.
